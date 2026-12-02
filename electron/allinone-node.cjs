const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RPC_URL = 'http://127.0.0.1:48081';
const ADDRESS_RE = /^S[1-9A-HJ-NP-Za-km-z]{49,119}$/;
const WALLET_NAME_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,48}$/;
const MAX_WALLET_CLI_OUTPUT = 128 * 1024;
const DEFAULT_SEED_PEER = '79.72.95.24:48080';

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
    throw new Error('Wallet name must use 1-48 letters, numbers, dots, underscores, or hyphens.');
  }
  if (typeof password !== 'string' || password.length === 0 || password.length > 256 ||
      /[\0\r\n]/.test(password)) {
    throw new Error('Wallet password must be 1-256 characters without line breaks.');
  }
}

function assertCoinTransfer(address, amount) {
  assertAddress(address);
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 1e12) {
    throw new Error('Enter a NUM amount greater than zero and no more than 1,000,000,000,000.');
  }
  if (Number(amount.toFixed(12)) !== amount) {
    throw new Error('NUM amounts can have no more than 12 decimal places.');
  }
}

function parseWalletBalance(output) {
  const cleanOutput = output.replace(/\x1b\[[0-9;]*m/g, '');
  const match = cleanOutput.match(/Balance:\s*([\d,]+(?:\.\d+)?)[\s,;]+unlocked balance:\s*([\d,]+(?:\.\d+)?)/i);
  if (!match) throw new Error('Wallet CLI returned an unreadable balance response.');
  return {
    balance: Number(match[1].replace(/,/g, '')),
    unlockedBalance: Number(match[2].replace(/,/g, ''))
  };
}

function extractSeedPhrase(output) {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map(line => line.trim());
  for (let index = 0; index < lines.length; index += 1) {
    if (!/mnemonic|seed/i.test(lines[index])) continue;
    const candidates = [lines[index].replace(/^.*?(?:mnemonic(?: seed)?|seed)(?: phrase)?\s*[:=]\s*/i, ''),
      lines[index + 1] || ''];
    for (const candidate of candidates) {
      const words = candidate.trim().split(/\s+/);
      if (words.length === 25 && words.every(word => /^[a-z]+$/i.test(word))) return words.join(' ');
    }
  }
  return null;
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
    this.externalDaemon = false;
    this.nodeStartedAt = null;
    this.nodeStopping = false;
    this.logs = [];
    this.logBuffers = { stdout: '', stderr: '' };
    this.blocksFound = 0;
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

  async _daemonPost(endpoint, body = {}, timeoutMs = 8000) {
    const response = await this.fetchImpl(`${RPC_URL}/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) {
      throw new Error(`Local Numista ${endpoint} endpoint returned HTTP ${response.status}.`);
    }

    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error(`Local Numista ${endpoint} endpoint returned invalid JSON.`);
    }
    if (result?.error) {
      throw new Error(result.error.message || `Local Numista ${endpoint} request failed.`);
    }
    return result;
  }

  async start() {
    if (this.platform !== 'win32') {
      throw new Error('The All-in-One node build is currently supported on Windows only.');
    }
    if (this.nodeProcess && !this.nodeExit) return { started: true };

    if (await this._hasExistingDaemon()) {
      this.externalDaemon = true;
      this.nodeStartedAt = Date.now();
      this.nodeStopping = false;
      return { started: true, external: true };
    }

    const daemonPath = this._binary('monerod.exe');
    if (!fs.existsSync(daemonPath)) throw new Error('Bundled monerod.exe is missing.');

    fs.mkdirSync(this.chainDir, { recursive: true });
    fs.mkdirSync(this.walletDir, { recursive: true });
    this.nodeError = null;
    this.nodeExit = null;
    this.externalDaemon = false;
    this.nodeStartedAt = Date.now();
    this.nodeStopping = false;
    this.logBuffers = { stdout: '', stderr: '' };
    this.nodeProcess = this.spawnProcess(daemonPath, [
      '--non-interactive',
      '--numista-mainnet',
      '--data-dir', this.chainDir,
      '--rpc-bind-ip=127.0.0.1',
      '--rpc-bind-port=48081',
      `--add-priority-node=${DEFAULT_SEED_PEER}`
    ], {
      cwd: this.chainDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    this.nodeProcess.once('error', error => { this.nodeError = error; });
    this.nodeProcess.once('exit', (code, signal) => {
      this.nodeExit = { code, signal };
      this._flushLogBuffers();
    });
    this._attachLogStream(this.nodeProcess.stdout, 'stdout');
    this._attachLogStream(this.nodeProcess.stderr, 'stderr');
    this._appendLog('Node process starting.');

    return { started: true };
  }

  async _hasExistingDaemon() {
    try {
      const response = await this.fetchImpl(`${RPC_URL}/get_info`, {
        signal: AbortSignal.timeout(1500)
      });
      if (!response.ok) return false;
      const info = await response.json();
      return info.status === 'OK';
    } catch (error) {
      if (error.code === 'ECONNREFUSED' || error.code === 'ECONNRESET' ||
          error.name === 'AbortError' || error.name === 'TimeoutError' ||
          error.cause?.code === 'ECONNREFUSED' || error.cause?.code === 'ECONNRESET') {
        return false;
      }
      throw new Error(`Could not check for an existing Numista daemon: ${error.message}`);
    }
  }

  _attachLogStream(stream, source) {
    if (!stream?.on) return;
    stream.on('data', chunk => {
      const combined = this.logBuffers[source] + chunk.toString('utf8');
      const lines = combined.split(/\r?\n/);
      this.logBuffers[source] = lines.pop() || '';
      for (const line of lines) this._appendLog(line, source);
    });
  }

  _flushLogBuffers() {
    for (const source of ['stdout', 'stderr']) {
      if (this.logBuffers[source]) this._appendLog(this.logBuffers[source], source);
      this.logBuffers[source] = '';
    }
  }

  _appendLog(message, source = 'node') {
    const line = String(message).replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!line) return;
    if (/found block|block found|successfully mined/i.test(line)) this.blocksFound += 1;
    this.logs.push(`${new Date().toISOString()} [${source}] ${line}`);
    if (this.logs.length > 300) this.logs.splice(0, this.logs.length - 300);
  }

  async getStatus() {
    const exited = !this.externalDaemon && (!this.nodeProcess || Boolean(this.nodeExit));
    if (exited) {
      return {
        online: false,
        state: 'stopped',
        error: this.nodeError?.message || (this.nodeExit && this.nodeExit.code !== 0
          ? `Node exited (code ${this.nodeExit.code ?? 'unknown'}).`
          : null),
        height: 0,
        targetHeight: 0,
        incomingPeers: 0,
        outgoingPeers: 0,
        peers: 0,
        networkHashrate: 0,
        hashrate: 0,
        miningThreads: 0,
        blocksFound: this.blocksFound,
        isMining: false,
        logs: this.logs.slice(-200)
      };
    }

    if (this.nodeError) {
      return {
        online: false,
        state: 'error',
        error: `Could not start Numista node: ${this.nodeError.message}`,
        height: 0,
        targetHeight: 0,
        incomingPeers: 0,
        outgoingPeers: 0,
        peers: 0,
        networkHashrate: 0,
        hashrate: 0,
        miningThreads: 0,
        blocksFound: this.blocksFound,
        isMining: false,
        logs: this.logs.slice(-200)
      };
    }

    let info;
    try {
      info = await this._rpc('get_info');
    } catch (error) {
      const starting = !this.nodeStopping &&
        Date.now() - this.nodeStartedAt < this.startupTimeoutMs;
      return {
        online: false,
        state: this.nodeStopping ? 'stopping' : starting ? 'starting' : 'error',
        error: starting || this.nodeStopping ? null : error.message,
        height: 0,
        targetHeight: 0,
        incomingPeers: 0,
        outgoingPeers: 0,
        peers: 0,
        networkHashrate: 0,
        hashrate: 0,
        miningThreads: 0,
        blocksFound: this.blocksFound,
        isMining: false,
        logs: this.logs.slice(-200)
      };
    }
    let miningStatus = null;
    let miningError = null;
    try {
      miningStatus = await this._daemonPost('mining_status');
    } catch (error) {
      miningError = error.message;
    }
    const miningResult = miningStatus?.result || miningStatus;
    const incomingPeers = Number(info.incoming_connections_count) || 0;
    const outgoingPeers = Number(info.outgoing_connections_count) || 0;
    const targetSeconds = Number(info.target) || 120;
    return {
      online: true,
      state: this.nodeStopping ? 'stopping' : 'running',
      height: Number(info.height) || 0,
      targetHeight: Number(info.target_height) || Number(info.height) || 0,
      incomingPeers,
      outgoingPeers,
      peers: incomingPeers + outgoingPeers,
      networkHashrate: Math.round((Number(info.difficulty) || 0) / targetSeconds),
      hashrate: Number(miningResult?.speed) || 0,
      blocksFound: this.blocksFound,
      miningThreads: Number(miningResult?.threads_count) || 0,
      isMining: Boolean(miningResult?.active),
      miningError,
      logs: this.logs.slice(-200)
    };
  }

  async restart() {
    await this.stop();
    return this.start();
  }

  async startMining(address, threads) {
    assertAddress(address);
    assertThreads(threads, this.maxThreads);
    if ((!this.nodeProcess || this.nodeExit) && !this.externalDaemon || this.nodeStopping) {
      throw new Error('Start the local node before starting mining.');
    }
    const info = await this._rpc('get_info');
    const height = Number(info.height) || 0;
    const targetHeight = Number(info.target_height) || height;
    if (height < targetHeight) {
      throw new Error(`Sync the local node before mining (height ${height} of ${targetHeight}).`);
    }
    const result = await this._daemonPost('start_mining', {
      miner_address: address,
      threads_count: Number(threads),
      do_background_mining: false,
      ignore_battery: true
    });
    if (result?.status !== 'OK') {
      throw new Error(result?.status || 'Local daemon did not confirm mining startup.');
    }
    return { started: true };
  }

  async stopMining() {
    const result = await this._daemonPost('stop_mining', {});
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
    let generationOutput = '';
    try {
      generationOutput = await this._runWalletCli([
        '--generate-new-wallet', walletPath,
        '--password-file', passwordFile,
        '--daemon-address', RPC_URL,
        '--numista-mainnet',
        '--mnemonic-language', 'English',
        '--create-address-file',
        '--command', 'exit'
      ], '', { ignoreStdin: true });
    } finally {
      fs.rmSync(passwordFile, { force: true });
    }

    if (!fs.existsSync(`${walletPath}.keys`)) {
      throw new Error('Wallet CLI exited without creating the wallet key file.');
    }
    const address = this._readWalletAddress(walletPath) ||
      (generationOutput.match(ADDRESS_RE) || [])[0];
    if (!address) throw new Error('Wallet CLI did not create a valid mainnet address file.');
    if (!this._readWalletAddress(walletPath)) {
      fs.writeFileSync(`${walletPath}.address.txt`, address, 'utf8');
    }
    let recoveryPhrase = extractSeedPhrase(generationOutput);
    let recoveryPhraseError = null;
    if (!recoveryPhrase) {
      try {
        recoveryPhrase = extractSeedPhrase(await this._walletCommand(walletPath, password, 'seed'));
      } catch (error) {
        recoveryPhraseError = error.message;
      }
    }
    return { name, address, recoveryPhrase, recoveryPhraseError };
  }

  _walletPath(name) {
    if (typeof name !== 'string' || !WALLET_NAME_RE.test(name)) {
      throw new Error('Wallet name must use 1-48 letters, numbers, dots, underscores, or hyphens.');
    }
    return path.join(this.walletDir, name);
  }

  listWallets() {
    if (!fs.existsSync(this.walletDir)) return [];
    return fs.readdirSync(this.walletDir)
      .filter(file => file.endsWith('.keys') && fs.statSync(path.join(this.walletDir, file)).isFile())
      .map(file => file.slice(0, -5))
      .filter(name => WALLET_NAME_RE.test(name))
      .sort((a, b) => a.localeCompare(b));
  }

  async openLocalWallet(name, password) {
    assertWalletInput(name, password);
    const walletPath = this._walletPath(name);
    if (!fs.existsSync(`${walletPath}.keys`)) throw new Error('That wallet does not exist in the local wallet folder.');
    return this.getLocalWalletStatus(name, password);
  }

  async getLocalWalletStatus(name, password) {
    assertWalletInput(name, password);
    const walletPath = this._walletPath(name);
    if (!fs.existsSync(`${walletPath}.keys`)) throw new Error('That wallet does not exist in the local wallet folder.');
    const output = await this._walletCommand(walletPath, password, 'get_balance');
    const balance = parseWalletBalance(output);
    let address = this._readWalletAddress(walletPath);
    if (!address) {
      const addressOutput = await this._walletCommand(walletPath, password, 'address');
      address = (addressOutput.match(ADDRESS_RE) || [])[0] || null;
      if (address) fs.writeFileSync(`${walletPath}.address.txt`, address, 'utf8');
    }
    if (!address) throw new Error('Wallet CLI did not return a valid mainnet receive address.');
    return { name, address, ...balance };
  }

  async getWalletSeed(name, password) {
    assertWalletInput(name, password);
    const walletPath = this._walletPath(name);
    if (!fs.existsSync(`${walletPath}.keys`)) throw new Error('That wallet does not exist in the local wallet folder.');
    const output = await this._walletCommand(walletPath, password, 'seed');
    const recoveryPhrase = extractSeedPhrase(output);
    if (!recoveryPhrase) throw new Error('Wallet CLI did not return a recognizable recovery phrase.');
    return { recoveryPhrase };
  }

  async sendLocalCoins(name, password, address, amount) {
    assertWalletInput(name, password);
    assertCoinTransfer(address, amount);
    const walletPath = this._walletPath(name);
    if (!fs.existsSync(`${walletPath}.keys`)) throw new Error('That wallet does not exist in the local wallet folder.');
    const amountText = Number(amount).toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
    const output = await this._walletCommand(
      walletPath,
      password,
      `transfer ${address} ${amountText}`,
      'y\n'
    );
    const txHash = output.match(/\b[a-f0-9]{64}\b/i)?.[0] || null;
    if (/^\s*(?:Error|Failed):/im.test(output)) {
      throw new Error(output.trim().slice(-1000));
    }
    if (!txHash) {
      throw new Error('Wallet CLI did not confirm a transaction hash. Check wallet history before attempting this transfer again.');
    }
    return { submitted: true, txHash };
  }

  async _walletCommand(walletPath, password, command, input = '') {
    const passwordFile = path.join(this.walletDir, `.password-${crypto.randomUUID()}`);
    fs.mkdirSync(this.walletDir, { recursive: true });
    fs.writeFileSync(passwordFile, `${password}\n`, { flag: 'wx', mode: 0o600 });
    try {
      return await this._runWalletCli([
        '--wallet-file', walletPath,
        '--password-file', passwordFile,
        '--daemon-address', RPC_URL,
        '--numista-mainnet',
        '--command', command
      ], input);
    } finally {
      fs.rmSync(passwordFile, { force: true });
    }
  }

  _runWalletCli(args, input = '', { ignoreStdin = false } = {}) {
    const walletCliPath = this._binary('monero-wallet-cli.exe');
    if (!fs.existsSync(walletCliPath)) throw new Error('Bundled monero-wallet-cli.exe is missing.');
    return new Promise((resolve, reject) => {
      const child = this.spawnProcess(walletCliPath, args, {
        cwd: this.walletDir,
        windowsHide: true,
        stdio: [ignoreStdin ? 'ignore' : 'pipe', 'pipe', 'pipe']
      });
      let settled = false;
      let output = '';
      const appendOutput = chunk => {
        output = `${output}${chunk.toString('utf8')}`.slice(-MAX_WALLET_CLI_OUTPUT);
      };
      child.stdout?.on('data', appendOutput);
      child.stderr?.on('data', appendOutput);
      if (!ignoreStdin) {
        if (input) child.stdin?.write(input);
        child.stdin?.end();
      }
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(new Error('Wallet CLI timed out.'));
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
          reject(new Error(`Wallet CLI failed with exit code ${code}${output.trim() ? `: ${output.trim().slice(-1000)}` : '.'}`));
          return;
        }
        resolve(output);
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
    if (this.externalDaemon) {
      this.externalDaemon = false;
      return { stopped: true, external: true };
    }
    const child = this.nodeProcess;
    if (!child || this.nodeExit) return { stopped: true };

    this.nodeStopping = true;
    let gracefulRequestSent = true;
    try {
      await this._daemonPost('stop_daemon', {}, 3000);
    } catch (error) {
      gracefulRequestSent = false;
      console.warn(`Numista stop_daemon request failed; sending SIGTERM: ${error.message}`);
    }

    try {
      if (await this._waitForExit(child, gracefulRequestSent ? 5000 : 500)) {
        return { stopped: true };
      }
      child.kill('SIGTERM');
      if (!await this._waitForExit(child, 3000)) {
        throw new Error('Numista node did not stop after the shutdown request.');
      }
      return { stopped: true };
    } finally {
      this.nodeStopping = false;
    }
  }

  _waitForExit(child, timeoutMs) {
    if (this.nodeExit || (child.exitCode !== null && child.exitCode !== undefined)) {
      return Promise.resolve(true);
    }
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
