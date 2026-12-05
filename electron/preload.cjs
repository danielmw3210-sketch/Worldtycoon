const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('numistaDesktop', Object.freeze({
  getApiBaseUrl: () => ipcRenderer.invoke('allinone:get-api-base-url'),
  chooseNetwork: network => ipcRenderer.invoke('allinone:choose-network', network),
  onStartupError: callback => {
    if (typeof callback !== 'function') throw new TypeError('Startup error listener must be a function.');
    const listener = (_event, message) => callback(String(message));
    ipcRenderer.on('allinone:startup-error', listener);
    return () => ipcRenderer.removeListener('allinone:startup-error', listener);
  },
  openNetworkLoader: () => ipcRenderer.invoke('allinone:open-network-loader'),
  getNetworkMode: () => ipcRenderer.invoke('allinone:get-network-mode'),
  getGpuSidecarStatus: () => ipcRenderer.invoke('numista:get-gpu-sidecar-status'),
  getNodeStatus: () => ipcRenderer.invoke('numista:get-node-status'),
  startNode: () => ipcRenderer.invoke('numista:start-node'),
  stopNode: () => ipcRenderer.invoke('numista:stop-node'),
  restartNode: () => ipcRenderer.invoke('numista:restart-node'),
  startMining: (address, threads) => ipcRenderer.invoke('numista:start-mining', address, threads),
  stopMining: () => ipcRenderer.invoke('numista:stop-mining'),
  listWallets: () => ipcRenderer.invoke('numista:list-wallets'),
  openLocalWallet: (name, password) => ipcRenderer.invoke('numista:open-wallet', name, password),
  createLocalWallet: (name, password) => ipcRenderer.invoke('numista:create-wallet', name, password),
  getLocalWalletStatus: (name, password) => ipcRenderer.invoke('numista:get-wallet-status', name, password),
  getOpenLocalWalletStatus: () => ipcRenderer.invoke('numista:get-open-wallet-status'),
  getWalletSeed: (name, password) => ipcRenderer.invoke('numista:get-recovery-seed', name, password),
  sendLocalCoins: (name, password, address, amount) =>
    ipcRenderer.invoke('numista:send-num', name, password, address, amount)
}));
