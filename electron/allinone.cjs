const { app, dialog, ipcMain } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { LocalNodeController, assertAddress, assertWalletInput } = require('./allinone-node.cjs');
const { worldtycoonServerUrl } = require('../package.json');
const { getSidecarStatus, preflightStratumPorts } = require('./gpu-sidecar.cjs');

const WALLET_RPC_URL = 'http://127.0.0.1:48084/json_rpc';
const ATOMIC_UNITS_PER_NUM = 1e12;
const WALLET_NAME_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,48}$/;
const TRANSFER_ADDRESS_RE = /^[sSuU][1-9A-HJ-NP-Za-km-z]{94,105}$/;

function assertTransferAddress(address) {
  if (typeof address !== 'string' || !TRANSFER_ADDRESS_RE.test(address)) {
    throw new Error('Enter a valid Numista mainnet address starting with S or U.');
  }
}

function normalizeWalletName(walletName) {
  const filename = path.basename(String(walletName || '').trim().replace(/\\/g, '/'))
    .replace(/\.keys$/i, '')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .slice(0, 48);
  return WALLET_NAME_RE.test(filename) ? filename : 'default-wallet';
}

function atomicToNum(value, field) {
  if ((typeof value !== 'number' && typeof value !== 'string') ||
      !Number.isFinite(Number(value)) || Number(value) < 0 ||
      typeof value === 'string' && !/^\d+$/.test(value) ||
      typeof value === 'number' && !Number.isInteger(value)) {
    throw new Error(`Wallet RPC returned an invalid ${field}.`);
  }
  return Number(value) / ATOMIC_UNITS_PER_NUM;
}

function numToAtomic(amount) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 1e12 ||
      Number(amount.toFixed(12)) !== amount) {
    throw new Error('Enter a NUM amount greater than zero, no more than 1,000,000,000,000, and with at most 12 decimal places.');
  }
  const [whole, fraction = ''] = amount.toFixed(12).split('.');
  return BigInt(whole) * 1_000_000_000_000n + BigInt(fraction);
}

function recoveryPhraseFromResult(result) {
  const phrase = typeof result === 'string' ? result : result?.key;
  if (typeof phrase !== 'string' || phrase.trim().split(/\s+/).length !== 25) {
    throw new Error('Wallet RPC did not return a recognizable 25-word recovery phrase. Make sure the wallet is fully initialized and unlocked.');
  }
  return phrase.trim().split(/\s+/).join(' ');
}

class WalletRpcController {
  constructor({
    userDataPath,
    isPackaged = false,
    resourcesPath = process.resourcesPath,
    projectRoot = path.resolve(__dirname, '..'),
    spawnProcess = spawn,
    fetchImpl = globalThis.fetch,
    startupTimeoutMs = 15000
  }) {
    this.walletDir = path.join(userDataPath, 'numista-wallets');
    this.binaryPath = path.join(isPackaged ? resourcesPath : path.join(projectRoot, 'resources'),
      'bin', 'win', 'monero-wallet-rpc.exe');
    this.spawnProcess = spawnProcess;
    this.fetchImpl = fetchImpl;
    this.startupTimeoutMs = startupTimeoutMs;
    this.rpcProcess = null;
    this.rpcExit = null;
    this.rpcError = null;
    this.openWalletPath = null;
  }

  async _rpc(method, params = {}) {
    const requestBody = JSON.stringify({ jsonrpc: '2.0', id: 'worldtycoon', method, params }, (_key, value) =>
      typeof value === 'bigint' ? { __numistaJsonInteger: value.toString() } : value)
      .replace(/\{"__numistaJsonInteger":"(\d+)"\}/g, '$1');
    const response = await this.fetchImpl(WALLET_RPC_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: requestBody,
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error(`Local Numista wallet RPC returned HTTP ${response.status}.`);
    let body;
    try {
      body = JSON.parse(await response.text());
      if (typeof body === 'string') body = JSON.parse(body);
    } catch {
      throw new Error(`Wallet RPC ${method} returned invalid JSON.`);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error(`Wallet RPC ${method} returned an invalid JSON-RPC response.`);
    }
    if (body.error) {
      const message = typeof body.error.message === 'string' && body.error.message.trim()
        ? body.error.message.trim()
        : `Wallet RPC ${method} failed.`;
      throw new Error(`Wallet RPC ${method} failed: ${message}`);
    }
    if (body.result && typeof body.result === 'object') return body.result;
    if (method === 'query_key' && (typeof body.result === 'string' || typeof body.key === 'string')) {
      return body.result ?? body;
    }
    throw new Error(`Wallet RPC ${method} returned an invalid response.`);
  }

  async _ensureRunning() {
    if (this.rpcError) throw new Error(`Could not start wallet RPC: ${this.rpcError.message}`);
    if (this.rpcProcess && !this.rpcExit) return;
    if (!fs.existsSync(this.binaryPath)) {
      throw new Error('Bundled monero-wallet-rpc.exe is missing.');
    }
    fs.mkdirSync(this.walletDir, { recursive: true });
    this.rpcExit = null;
    this.rpcError = null;
    this.rpcProcess = this.spawnProcess(this.binaryPath, [
      '--rpc-bind-ip=127.0.0.1',
      '--rpc-bind-port=48084',
      '--disable-rpc-login',
      '--wallet-dir', this.walletDir,
      '--daemon-address', '127.0.0.1:48081',
      '--numista-mainnet'
    ], {
      cwd: this.walletDir,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore']
    });
    this.rpcProcess.once('error', error => { this.rpcError = error; });
    this.rpcProcess.once('exit', (code, signal) => {
      this.rpcExit = { code, signal };
      this.openWalletPath = null;
    });

    const deadline = Date.now() + this.startupTimeoutMs;
    let lastError;
    while (Date.now() < deadline) {
      if (this.rpcError) throw new Error(`Could not start wallet RPC: ${this.rpcError.message}`);
      if (this.rpcExit) throw new Error(`Wallet RPC exited before becoming ready (code ${this.rpcExit.code ?? 'unknown'}).`);
      try {
        await this._rpc('get_version');
        if (this.rpcError) throw new Error(`Could not start wallet RPC: ${this.rpcError.message}`);
        return;
      } catch (error) {
        lastError = error;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }

    throw new Error(`Wallet RPC did not become ready in time${lastError ? `: ${lastError.message}` : '.'}`);
  }

  _walletPath(name) {
    const walletName = normalizeWalletName(name);
    if (!WALLET_NAME_RE.test(walletName)) {
      throw new Error('Wallet name must use 1-48 letters, numbers, dots, underscores, or hyphens.');
    }
    return walletName;
  }

  listWallets() {
    if (!fs.existsSync(this.walletDir)) return [];
    return fs.readdirSync(this.walletDir)
      .filter(file => file.toLowerCase().endsWith('.keys') &&
        fs.statSync(path.join(this.walletDir, file)).isFile())
      .map(file => file.slice(0, -5))
      .filter(name => WALLET_NAME_RE.test(name))
      .sort((a, b) => a.localeCompare(b));
  }

  async _openWallet(name, password) {
    name = this._walletPath(name);
    assertWalletInput(name, password);
    await this._ensureRunning();
    const walletPath = path.join(this.walletDir, name);
    if (this.openWalletPath === walletPath) return name;
    if (this.openWalletPath) {
      await this._rpc('close_wallet');
      this.openWalletPath = null;
    }
    await this._rpc('open_wallet', { filename: name, password });
    this.openWalletPath = walletPath;
    return name;
  }

  async _walletStatus(name) {
    const [balance, address] = await Promise.all([
      this._rpc('get_balance', { account_index: 0 }),
      this._rpc('get_address', { account_index: 0 })
    ]);
    if (typeof address.address !== 'string') {
      throw new Error('Wallet RPC did not return a valid mainnet receive address.');
    }
    assertAddress(address.address);
    if (!Number.isInteger(balance.blocks_to_unlock) || balance.blocks_to_unlock < 0) {
      throw new Error('Wallet RPC returned an invalid blocks_to_unlock value.');
    }
    return {
      name,
      address: address.address,
      balance: atomicToNum(balance.balance, 'balance'),
      unlockedBalance: atomicToNum(balance.unlocked_balance, 'unlocked_balance'),
      blocks_to_unlock: balance.blocks_to_unlock
    };
  }

  async createWallet(name, password) {
    name = this._walletPath(name);
    assertWalletInput(name, password);
    const walletPath = path.join(this.walletDir, name);
    fs.mkdirSync(this.walletDir, { recursive: true });
    if ([walletPath, `${walletPath}.keys`].some(file => fs.existsSync(file))) {
      throw new Error('A wallet with that name already exists.');
    }
    await this._ensureRunning();
    if (this.openWalletPath) {
      await this._rpc('close_wallet');
      this.openWalletPath = null;
    }
    await this._rpc('create_wallet', { filename: name, password, language: 'English' });
    this.openWalletPath = walletPath;
    const status = await this._refreshWalletStatus(name);
    try {
      const key = await this._rpc('query_key', { key_type: 'mnemonic' });
      return { ...status, recoveryPhrase: recoveryPhraseFromResult(key) };
    } catch (error) {
      return {
        ...status,
        recoveryPhraseError: error.message || 'Could not retrieve the recovery phrase.'
      };
    }
  }

  async openWallet(name, password) {
    name = this._walletPath(name);
    await this._openWallet(name, password);
    return this._refreshWalletStatus(name);
  }

  async getWalletStatus(name, password) {
    name = this._walletPath(name);
    await this._openWallet(name, password);
    return this._refreshWalletStatus(name);
  }

  async getOpenWalletStatus() {
    if (!this.openWalletPath || !this.rpcProcess || this.rpcExit) return null;
    return this._refreshWalletStatus(path.basename(this.openWalletPath));
  }

  async _refreshWalletStatus(name) {
    await this._rpc('refresh');
    return this._walletStatus(name);
  }

  async getWalletSeed(name, password) {
    await this._openWallet(name, password);
    const result = await this._rpc('query_key', { key_type: 'mnemonic' });
    return { recoveryPhrase: recoveryPhraseFromResult(result) };
  }

  async sendNum(name, password, rawAddress, amount) {
    const address = typeof rawAddress === 'string' ? rawAddress.trim() : rawAddress;
    assertWalletInput(name, password);
    assertTransferAddress(address);
    const atomicAmount = numToAtomic(amount);
    await this._openWallet(name, password);
    const transfer = await this._rpc('transfer', {
      destinations: [{ address, amount: atomicAmount }],
      account_index: 0,
      priority: 0
    });
    const txHash = transfer.tx_hash || transfer.tx_hash_list?.[0];
    if (typeof txHash !== 'string' || !/^[a-f0-9]{64}$/i.test(txHash)) {
      throw new Error('Wallet RPC did not confirm a transaction hash. Check wallet history before attempting this transfer again.');
    }
    return { submitted: true, txHash };
  }

  async stop() {
    const child = this.rpcProcess;
    if (!child || this.rpcExit) return { stopped: true };
    try {
      if (this.openWalletPath) {
        await this._rpc('close_wallet');
        this.openWalletPath = null;
      }
    } catch (error) {
      console.warn(`Could not close the active wallet before shutdown: ${error.message}`);
    }
    child.kill('SIGTERM');
    const exited = await new Promise(resolve => {
      if (this.rpcExit || child.exitCode !== null && child.exitCode !== undefined) {
        resolve(true);
        return;
      }
      const timeout = setTimeout(() => {
        child.removeListener('exit', onExit);
        resolve(false);
      }, 5000);
      const onExit = () => {
        clearTimeout(timeout);
        resolve(true);
      };
      child.once('exit', onExit);
    });
    if (!exited) throw new Error('Numista wallet RPC did not stop after the shutdown request.');
    return { stopped: true };
  }
}

const SINGLE_INSTANCE_LOCK = app.requestSingleInstanceLock();

if (!SINGLE_INSTANCE_LOCK) {
  app.quit();
} else {
  const userDataPath = app.getPath('userData');
  const node = new LocalNodeController({
    userDataPath,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  });
  const walletRpc = new WalletRpcController({
    userDataPath,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  });

  function assertTrustedFrame(event) {
    if (event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Desktop node IPC is available only to the main game window.');
    }
    const url = new URL(event.senderFrame.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.port !== process.env.PORT) {
      throw new Error('Desktop node IPC is restricted to the local game window.');
    }
  }

  function handle(channel, method) {
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedFrame(event);
      return method(...args);
    });
  }

  handle('numista:get-node-status', () => node.getStatus());
  handle('numista:get-gpu-sidecar-status', () => getSidecarStatus(stratumReport));
  handle('numista:get-api-base-url', () => process.env.WORLD_TYCOON_SERVER_URL);
  handle('numista:start-node', () => node.start());
  handle('numista:stop-node', () => node.stop());
  handle('numista:restart-node', () => node.restart());
  handle('numista:start-mining', (address, threads) => node.startMining(address, threads));
  handle('numista:stop-mining', () => node.stopMining());
  handle('numista:list-wallets', () => walletRpc.listWallets());
  handle('numista:open-wallet', (name, password) => walletRpc.openWallet(name, password));
  handle('numista:create-wallet', (name, password) => walletRpc.createWallet(name, password));
  handle('numista:get-wallet-status', (name, password) => walletRpc.getWalletStatus(name, password));
  handle('numista:get-open-wallet-status', () => walletRpc.getOpenWalletStatus());
  handle('numista:get-recovery-seed', (name, password) => walletRpc.getWalletSeed(name, password));
  handle('numista:get-wallet-seed', (name, password) => walletRpc.getWalletSeed(name, password));
  handle('numista:send-num', (name, password, address, amount) =>
    walletRpc.sendNum(name, password, address, amount));

  let stratumReport = null;
  let shutdownPromise;
  let shutdownComplete = false;
  app.on('before-quit', event => {
    if (shutdownComplete) return;
    event.preventDefault();
    if (!shutdownPromise) {
      shutdownPromise = Promise.all([
        walletRpc.stop().catch(error => {
          console.error(`Could not stop the local Numista wallet RPC cleanly: ${error.message}`);
        }),
        node.stop().catch(error => {
          console.error(`Could not stop the local Numista node cleanly: ${error.message}`);
        })
      ]).finally(() => {
        shutdownComplete = true;
        app.quit();
      });
    }
  });

  app.whenReady().then(async () => {
    process.env.WORLD_TYCOON_DESKTOP = '1';
    process.env.NUMISTA_ALL_IN_ONE = '1';
    process.env.WORLD_TYCOON_SERVER_URL = worldtycoonServerUrl || process.env.WORLD_TYCOON_SERVER_URL ||
      'https://me.tail6f9a35.ts.net:10000';
    process.env.NUMISTA_NETWORK = 'mainnet';
    process.env.NUMISTA_CHAIN_MODE = 'live';
    process.env.NUMISTA_DAEMON_RPC = 'http://127.0.0.1:48081';
    stratumReport = await preflightStratumPorts(process.env);
    for (const [name, entry] of Object.entries({ cpu: stratumReport.cpu, gpu: stratumReport.gpu })) {
      if (entry.reason) console.warn(`[desktop] ${name} Stratum listener disabled: ${entry.reason}`);
    }
    require('./main.cjs');
  }).catch(error => {
    dialog.showErrorBox('Worldtycoon All-in-One could not start', error.message);
    app.quit();
  });

  app.on('window-all-closed', () => app.quit());
}
