const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { writeStartupLog } = require('./startup-log.cjs');

class L2RuntimeController {
  constructor({
    dataDir,
    isPackaged = false,
    projectRoot = path.resolve(__dirname, '..'),
    resourcesPath = process.resourcesPath,
    startupLogPath,
    executable = process.execPath,
    platform = process.platform,
    spawnProcess = spawn,
    fetchImpl = globalThis.fetch,
    startupTimeoutMs = 15000
  }) {
    if (!dataDir) throw new Error('Isolated L2 data directory is required.');
    this.dataDir = dataDir;
    this.scriptPath = isPackaged
      ? path.join(resourcesPath, 'app.asar.unpacked', 'server', 'l2-solana', 'server.js')
      : path.join(projectRoot, 'server', 'l2-solana', 'server.js');
    this.executable = executable;
    this.startupLogPath = startupLogPath;
    this.platform = platform;
    this.spawnProcess = spawnProcess;
    this.fetchImpl = fetchImpl;
    this.startupTimeoutMs = startupTimeoutMs;
    this.child = null;
    this.exit = null;
    this.error = null;
    this.ready = false;
  }

  async start() {
    if (this.ready && this.child && !this.exit) return;
    if (this.child && !this.exit && !this.error) throw new Error('L2 runtime startup is already in progress.');
    if (!fs.existsSync(this.scriptPath)) throw new Error(`Bundled L2 runtime is missing: ${this.scriptPath}`);
    const runtimeData = path.join(this.dataDir, 'runtime');
    fs.mkdirSync(runtimeData, { recursive: true, mode: 0o700 });
    this.exit = null;
    this.error = null;
    this.ready = false;
    const env = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      L1_MODE: 'mock',
      L2_RPC_PORT: '58899',
      L2_STRATUM_PORT: '3335',
      L2_DB_PATH: path.join(runtimeData, 'l2-solana.sqlite'),
      L2_GAME_DB_PATH: path.join(runtimeData, 'l2GameState.sqlite'),
      NUMISTACOIN_TESTNET_DIR: runtimeData,
      L2_KEYS_FILE: path.join(runtimeData, 'keys.json'),
      L1_RPC_URL: 'http://127.0.0.1:58081/json_rpc',
      L1_WALLET_RPC_URL: 'http://127.0.0.1:58083/json_rpc',
      L2_FAUCET: 'false'
    };
    this.child = this.spawnProcess(this.executable, [this.scriptPath], {
      cwd: runtimeData,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    this.child.once('error', error => {
      this.error = error;
      this.ready = false;
      writeStartupLog(this.startupLogPath, 'l2-testnet', 'error', error.stack || error.message);
    });
    this.child.once('exit', (code, signal) => {
      this.exit = { code, signal };
      this.ready = false;
      writeStartupLog(this.startupLogPath, 'l2-testnet', 'exit', `code=${code ?? 'unknown'} signal=${signal ?? 'none'}`);
    });
    this.child.once('close', (code, signal) => {
      if (!this.exit) {
        this.exit = { code, signal };
        this.ready = false;
        writeStartupLog(this.startupLogPath, 'l2-testnet', 'close', `code=${code ?? 'unknown'} signal=${signal ?? 'none'}`);
      }
    });
    this.child.stdout?.on('data', chunk => {
      console.log(`[l2-testnet] ${chunk.toString().trimEnd()}`);
      writeStartupLog(this.startupLogPath, 'l2-testnet', 'stdout', chunk);
    });
    this.child.stderr?.on('data', chunk => {
      console.error(`[l2-testnet] ${chunk.toString().trimEnd()}`);
      writeStartupLog(this.startupLogPath, 'l2-testnet', 'stderr', chunk);
    });

    const deadline = Date.now() + this.startupTimeoutMs;
    let lastError;
    while (Date.now() < deadline) {
      if (this.error) return this._failStartup(`Could not start L2 runtime: ${this.error.message}`);
      if (this.exit) return this._failStartup(`L2 runtime exited during startup (code ${this.exit.code ?? 'unknown'}, signal ${this.exit.signal ?? 'none'}).`);
      try {
        const response = await this.fetchImpl('http://127.0.0.1:58899/api/l2/status', {
          signal: AbortSignal.timeout(1000)
        });
        if (response.ok) {
          this.ready = true;
          writeStartupLog(this.startupLogPath, 'l2-testnet', 'status', 'L2 runtime is ready.');
          return;
        }
        lastError = new Error(`L2 runtime returned HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      if (this.error) return this._failStartup(`Could not start L2 runtime: ${this.error.message}`);
      if (this.exit) return this._failStartup(`L2 runtime exited during startup (code ${this.exit.code ?? 'unknown'}, signal ${this.exit.signal ?? 'none'}).`);
      await new Promise(resolve => setTimeout(resolve, Math.min(150, Math.max(0, deadline - Date.now()))));
    }
    if (this.error) return this._failStartup(`Could not start L2 runtime: ${this.error.message}`);
    if (this.exit) return this._failStartup(`L2 runtime exited during startup (code ${this.exit.code ?? 'unknown'}, signal ${this.exit.signal ?? 'none'}).`);
    return this._failStartup(`L2 runtime did not become ready within ${this.startupTimeoutMs}ms${lastError ? `: ${lastError.message}` : '.'}`);
  }

  async _failStartup(message) {
    writeStartupLog(this.startupLogPath, 'l2-testnet', 'startup-error', message);
    try {
      await this.stop();
    } catch (error) {
      writeStartupLog(this.startupLogPath, 'l2-testnet', 'shutdown-error', error.stack || error.message);
      message += ` Cleanup failed: ${error.message}.`;
    }
    throw new Error(`${message} See ${this.startupLogPath || 'the All-in-One startup log'} for details.`);
  }

  async stop() {
    if (!this.child) return { stopped: true };
    if (this.exit || this.error) {
      this.child = null;
      this.ready = false;
      return { stopped: true };
    }
    const child = this.child;
    const exited = new Promise(resolve => {
      child.once('exit', () => resolve(true));
      child.once('close', () => resolve(true));
    });
    child.kill('SIGTERM');
    let timeout;
    const graceful = await Promise.race([
      exited,
      new Promise(resolve => { timeout = setTimeout(() => resolve(false), 5000); })
    ]);
    clearTimeout(timeout);
    if (!graceful) {
      child.kill('SIGKILL');
      const forced = await Promise.race([
        exited,
        new Promise(resolve => setTimeout(() => resolve(false), 5000))
      ]);
      if (!forced) throw new Error('L2 runtime did not exit after forced shutdown.');
    }
    this.child = null;
    this.ready = false;
    return { stopped: true };
  }
}

module.exports = { L2RuntimeController };
