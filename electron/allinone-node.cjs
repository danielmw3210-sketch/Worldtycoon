const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RPC_URL = 'http://127.0.0.1:48081';
const ADDRESS_RE = /^S[1-9A-HJ-NP-Za-km-z]{49,119}$/;
const WALLET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;

function assertAddress(address) {
  if (typeof address !== 'string' || !ADDRESS_RE.test(address)) {
    throw new Error('Enter a valid Numista mainnet address starting with S.');
  }
}

function assertThreads(threads, maxThreads) {
  if (!Number.isInteger(threads) || threads < 1 || threads > maxThreads) {
    throw new Error(`Thread count must be between 1 and ${maxThreads}.`);
  }
}

function assertWalletInput(name, password) {
  if (typeof name !== 'string' || !WALLET_NAME_RE.test(name)) {
    throw new Error('Wallet name must use 1-48 letters, numbers, underscores, or hyphens.');
  }
  if (typeof password !== 'string' || password.length === 0 || password.length > 256 ||
      /[\0\r\n]/.test(password)) {
    throw new Error('Wallet password must be 1-256 characters without line breaks.');
  }
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

class LocalNodeController {
  constructor({
    userDataPath,
    isPackaged = false,
    resourcesPath = process.resourcesPath,
    projectRoot = path.resolve(__dirname, '..'),
    platform = process.platform,
    spawnProcess = spawn,
    fetchImpl = globalThis.fetch,
    cpuCount = os.cpus().length,
    startupTimeoutMs = 30000
  }) {
    if (!userDataPath) throw new Error('Electron user data path is required.');
    this.userDataPath = userDataPath;
    this.chainDir = path.join(userDataPath, 'numista-chain');
    this.walletDir = path.join(this.chainDir, 'wallets');
    this.binaryDir = isPackaged
      ? path.join(resourcesPath, 'bin', 'win')
      : path.join(projectRoot, 'resources', 'bin', 'win');
    this.platform = platform;
    this.spawnProcess = spawnProcess;
    this.fetchImpl = fetchImpl;
    this.maxThreads = Math.min(64, Math.max(1, cpuCount));
    this.startupTimeoutMs = startupTimeoutMs;
    this.nodeProcess = null;
    this.nodeError = null;
    this.nodeExit = null;
  }

  _binary(name) {
    return path.join(this.binaryDir, name);
  }

  async _rpc(method, params = {}, timeoutMs = 8000) {
    const response = await this.fetchImpl(`${RPC_URL}/json_rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'worldtycoon', method, params }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error(`Local Numista RPC returned HTTP ${response.status}.`);
    const body = await response.json();
    if (body.error) throw new Error(body.error.message || `Local Numista RPC ${method} failed.`);
    return body.result;
  }

  async start() {
    if (this.platform !== 'win32') {
      throw new Error('The All-in-One node build is currently supported on Windows only.');
    }
    if (this.nodeProcess && !this.nodeExit) return this.waitUntilReady();

    const daemonPath = this._binary('monerod.exe');
    const walletPath = this._binary('monero-wallet-cli.exe');
    if (!fs.existsSync(daemonPath)) throw new Error('Bundled monerod.exe is missing.');
    if (!fs.existsSync(walletPath)) throw new Error('Bundled monero-wallet-cli.exe is missing.');

    fs.mkdirSync(this.chainDir, { recursive: true });
    fs.mkdirSync(this.walletDir, { recursive: true });
    this.nodeError = null;
    this.nodeExit = null;
    this.nodeProcess = this.spawnProcess(daemonPath, [
      '--non-interactive',
      '--data-dir', this.chainDir,
      '--rpc-bind-ip=127.0.0.1',
      '--rpc-bind-port=48081'
    ], {
      cwd: this.chainDir,
      windowsHide: true,
      stdio: 'ignore'
    });
    this.nodeProcess.once('error', error => { this.nodeError = error; });
    this.nodeProcess.once('exit', (code, signal) => {
      this.nodeExit = { code, signal };
    });

    return this.waitUntilReady();
  }

  async waitUntilReady() {
    const deadline = Date.now() + this.startupTimeoutMs;
    let lastError;
    while (Date.now() < deadline) {
      if (this.nodeError) throw new Error(`Could not start Numista node: ${this.nodeError.message}`);
      if (this.nodeExit) {
        throw new Error(`Numista node exited before RPC became available (code ${this.nodeExit.code ?? 'unknown'}).`);
      }
      try {
        const info = await this._rpc('get_info', {}, 1500);
        if (this.nodeExit) {
          throw new Error(`Numista node exited before RPC became available (code ${this.nodeExit.code ?? 'unknown'}).`);
        }
        return info;
      } catch (error) {
        lastError = error;
        if (this.nodeError || this.nodeExit) continue;
        await wait(400);
      }
    }
    throw new Error(`Numista node RPC did not become ready: ${lastError?.message || 'startup timed out'}`);
  }

  async getStatus() {
    const info = await this._rpc('get_info');
    let miningStatus = null;
    let miningError = null;
    try {
      miningStatus = await this._rpc('mining_status');
    } catch (error) {
      miningError = error.message;
    }
    return {
      online: true,
      height: Number(info.height) || 0,
      targetHeight: Number(info.target_height) || Number(info.height) || 0,
      peers: (Number(info.incoming_connections_count) || 0) +
        (Number(info.outgoing_connections_count) || 0),
      isMining: Boolean(miningStatus?.active),
      miningError
    };
  }

  async startMining(address, threads) {
    assertAddress(address);
    assertThreads(threads, this.maxThreads);
    const result = await this._rpc('start_mining', {
      miner_address: address,
      threads_count: threads,
      do_background_mining: false,
      ignore_battery: false
    });
    if (result?.status !== 'OK') {
      throw new Error(result?.status || 'Local daemon did not confirm mining startup.');
    }
    return { started: true };
  }

  async stopMining() {
    const result = await this._rpc('stop_mining');
    if (result?.status !== 'OK' && result?.status !== 'Mining never started') {
      throw new Error(result?.status || 'Local daemon did not confirm mining shutdown.');
    }
    return { stopped: true };
  }

  async createLocalWallet(name, password) {
    assertWalletInput(name, password);
    await this._rpc('get_info');
    fs.mkdirSync(this.walletDir, { recursive: true });
    const walletPath = path.join(this.walletDir, name);
    if ([walletPath, `${walletPath}.keys`, `${walletPath}.address.txt`].some(file => fs.existsSync(file))) {
      throw new Error('A wallet with that name already exists.');
    }

    const passwordFile = path.join(this.walletDir, `.password-${crypto.randomUUID()}`);
    fs.writeFileSync(passwordFile, `${password}\n`, { flag: 'wx', mode: 0o600 });
    try {
      await this._runWalletCli([
        '--generate-new-wallet', walletPath,
        '--password-file', passwordFile,
        '--daemon-address', RPC_URL,
        '--numista-mainnet',
        '--create-address-file',
        '--command', 'address'
      ]);
    } finally {
      fs.rmSync(passwordFile, { force: true });
    }

    if (!fs.existsSync(`${walletPath}.keys`)) {
      throw new Error('Wallet CLI exited without creating the wallet key file.');
    }
    const address = this._readWalletAddress(walletPath);
    if (!address) throw new Error('Wallet CLI did not create a valid mainnet address file.');
    return { name, address };
  }

  _runWalletCli(args) {
    const walletCliPath = this._binary('monero-wallet-cli.exe');
    if (!fs.existsSync(walletCliPath)) throw new Error('Bundled monero-wallet-cli.exe is missing.');
    return new Promise((resolve, reject) => {
      const child = this.spawnProcess(walletCliPath, args, {
        cwd: this.walletDir,
        windowsHide: true,
        stdio: 'ignore'
      });
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(new Error('Wallet creation timed out.'));
      }, 120000);
      child.once('error', error => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(new Error(`Could not start wallet CLI: ${error.message}`));
      });
      child.once('close', code => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (code !== 0) {
          reject(new Error(`Wallet CLI failed with exit code ${code}.`));
          return;
        }
        resolve();
      });
    });
  }

  _readWalletAddress(walletPath) {
    const addressFile = `${walletPath}.address.txt`;
    if (!fs.existsSync(addressFile)) return null;
    const address = fs.readFileSync(addressFile, 'utf8').trim();
    return ADDRESS_RE.test(address) ? address : null;
  }

  async stop() {
    const child = this.nodeProcess;
    if (!child || this.nodeExit) return;

    try {
      await this._rpc('stop_daemon', {}, 3000);
    } catch (error) {
      console.warn(`Numista stop_daemon request failed; sending SIGTERM: ${error.message}`);
    }

    if (await this._waitForExit(child, 5000)) return;
    child.kill('SIGTERM');
    await this._waitForExit(child, 3000);
  }

  _waitForExit(child, timeoutMs) {
    if (this.nodeExit || child.exitCode !== null) return Promise.resolve(true);
    return new Promise(resolve => {
      const onExit = () => {
        clearTimeout(timeout);
        resolve(true);
      };
      const timeout = setTimeout(() => {
        child.removeListener('exit', onExit);
        resolve(false);
      }, timeoutMs);
      child.once('exit', onExit);
    });
  }
}

module.exports = {
  LocalNodeController,
  assertAddress,
  assertThreads,
  assertWalletInput
};
