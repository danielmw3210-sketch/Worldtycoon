const { app, dialog, ipcMain } = require('electron');
const { LocalNodeController } = require('./allinone-node.cjs');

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

ipcMain.handle('numista:get-node-status', event => {
  assertTrustedFrame(event);
  return node.getStatus();
});
ipcMain.handle('numista:start-mining', (event, address, threads) => {
  assertTrustedFrame(event);
  return node.startMining(address, threads);
});
ipcMain.handle('numista:stop-mining', event => {
  assertTrustedFrame(event);
  return node.stopMining();
});
ipcMain.handle('numista:create-local-wallet', (event, name, password) => {
  assertTrustedFrame(event);
  return node.createLocalWallet(name, password);
});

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
