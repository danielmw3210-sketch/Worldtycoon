const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('numistaDesktop', Object.freeze({
  getNodeStatus: () => ipcRenderer.invoke('numista:get-node-status'),
  startMining: (address, threads) => ipcRenderer.invoke('numista:start-mining', address, threads),
  stopMining: () => ipcRenderer.invoke('numista:stop-mining'),
  createLocalWallet: (name, password) => ipcRenderer.invoke('numista:create-local-wallet', name, password)
}));
