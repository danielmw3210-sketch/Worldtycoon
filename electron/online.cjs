const { app, BrowserWindow, dialog, shell, session } = require('electron');
const { worldtycoonServerUrl } = require('../package.json');

async function openGame() {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));

  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: 'Worldtycoon',
    autoHideMenuBar: true,
    backgroundColor: '#0b0e14',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  function openExternal(url) {
    if (url.startsWith('https://')) {
      shell.openExternal(url).catch(error => {
        dialog.showErrorBox('Could not open link', error.message);
      });
    }
  }

  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  const restrictNavigation = (event, url) => {
    if (new URL(url).origin === worldtycoonServerUrl) return;
    event.preventDefault();
    openExternal(url);
  };
  window.webContents.on('will-navigate', restrictNavigation);
  window.webContents.on('will-redirect', restrictNavigation);

  await window.loadURL(worldtycoonServerUrl);
}

app.whenReady().then(openGame).catch(error => {
  dialog.showErrorBox('Worldtycoon could not connect', `Check your internet connection and try again.\n\n${error.message}`);
  app.quit();
});

app.on('window-all-closed', () => app.quit());
