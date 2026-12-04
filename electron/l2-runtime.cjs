const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

class L2RuntimeController {
  constructor({
    dataDir,
    isPackaged = false,
    projectRoot = path.resolve(__dirname, '..'),
    resourcesPath = process.resourcesPath,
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
    this.platform = platform;
    this.spawnProcess = spawnProcess;
    this.fetchImpl = fetchImpl;
    this.startupTimeoutMs = startupTimeoutMs;
    this.child = null;
    this.exit = null;
    this.error = null;
  }

  async start() {
    if (this.child && !this.exit) return;
    if (!fs.existsSync(this.scriptPath)) throw new Error(`Bundled L2 runtime is missing: ${this.scriptPath}`);
    const runtimeData = path.join(this.dataDir, 'runtime');
    fs.mkdirSync(runtimeData, { recursive: true, mode: 0o700 });
    this.exit = null;
    this.error = null;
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
    this.child.once('error', error => { this.error = error; });
    this.child.once('exit', (code, signal) => { this.exit = { code, signal }; });
    this.child.stdout?.on('data', chunk => console.log(`[l2-testnet] ${chunk.toString().trimEnd()}`));
    this.child.stderr?.on('data', chunk => console.error(`[l2-testnet] ${chunk.toString().trimEnd()}`));

    const deadline = Date.now() + this.startupTimeoutMs;
    let lastError;
    while (Date.now() < deadline) {
      if (this.error) throw new Error(`Could not start L2 runtime: ${this.error.message}`);
      if (this.exit) throw new Error(`L2 runtime exited during startup (code ${this.exit.code ?? 'unknown'}).`);
      try {
        const response = await this.fetchImpl('http://127.0.0.1:58899/api/l2/status', {
          signal: AbortSignal.timeout(1000)
        });
        if (response.ok) return;
        lastError = new Error(`L2 runtime returned HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error(`L2 runtime did not become ready in time${lastError ? `: ${lastError.message}` : '.'}`);
  }

  async stop() {
    if (!this.child || this.exit) return { stopped: true };
    const child = this.child;
    const exited = new Promise(resolve => child.once('exit', () => resolve(true)));
    child.kill('SIGTERM');
    let timeout;
    const graceful = await Promise.race([
      exited,
      new Promise(resolve => { timeout = setTimeout(() => resolve(false), 5000); })
    ]);
    clearTimeout(timeout);
    if (!graceful) {
      child.kill('SIGKILL');
      await exited;
    }
    return { stopped: true };
  }
}

module.exports = { L2RuntimeController };
