const { app, dialog, ipcMain } = require('electron');
const { LocalNodeController } = require('./allinone-node.cjs');
const { worldtycoonServerUrl } = require('../package.json');

const node = new LocalNodeController({
  userDataPath: app.getPath('userData'),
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
handle('numista:get-api-base-url', () => process.env.WORLD_TYCOON_SERVER_URL);
handle('numista:start-node', () => node.start());
handle('numista:stop-node', () => node.stop());
handle('numista:restart-node', () => node.restart());
handle('numista:start-mining', (address, threads) => node.startMining(address, threads));
handle('numista:stop-mining', () => node.stopMining());
handle('numista:list-wallets', () => node.listWallets());
handle('numista:open-wallet', (name, password) => node.openLocalWallet(name, password));
handle('numista:create-wallet', (name, password) => node.createLocalWallet(name, password));
handle('numista:get-wallet-status', (name, password) => node.getLocalWalletStatus(name, password));
handle('numista:get-wallet-seed', (name, password) => node.getWalletSeed(name, password));
handle('numista:send-coins', (name, password, address, amount) =>
  node.sendLocalCoins(name, password, address, amount));

let shutdownPromise;
let shutdownComplete = false;
app.on('before-quit', event => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (!shutdownPromise) {
    shutdownPromise = node.stop().catch(error => {
      console.error(`Could not stop the local Numista node cleanly: ${error.message}`);
    }).finally(() => {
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
  await node.start();
  require('./main.cjs');
}).catch(error => {
  dialog.showErrorBox('Worldtycoon All-in-One could not start', error.message);
  app.quit();
});

app.on('window-all-closed', () => app.quit());
