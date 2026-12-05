const { app, BrowserWindow, dialog, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { writeStartupLog } = require('./startup-log.cjs');

function reservePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForApi(origin) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`${origin}/api/plots`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('The local game server did not start in time.');
}

async function startGame() {
  const startupLogPath = process.env.NUMISTA_STARTUP_LOG || path.join(app.getPath('userData'), 'allinone-startup.log');
  const dataDir = process.env.NUMISTA_DATA_DIR || path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  process.env.WORLD_TYCOON_DESKTOP = '1';
  process.env.NUMISTA_DATA_DIR = dataDir;
  process.env.NUMISTA_NETWORK ||= 'testnet';
  process.env.NUMISTA_CHAIN_MODE ||= 'simulate';
  process.env.NUMISTA_SESSION_SECRET ||= crypto.randomBytes(32).toString('hex');
  process.env.PORT = String(await reservePort());

  const origin = `http://127.0.0.1:${process.env.PORT}`;
  writeStartupLog(startupLogPath, 'game-server', 'status', `Starting Express server at ${origin}.`);
  try {
    await import('../server/index.js');
    await waitForApi(origin);
    writeStartupLog(startupLogPath, 'game-server', 'status', 'Express server is ready.');
  } catch (error) {
    writeStartupLog(startupLogPath, 'game-server', 'error', error.stack || error.message);
    throw new Error(`Game server failed to start: ${error.message}. See ${startupLogPath} for details.`);
  }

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
      sandbox: true,
      ...(process.env.NUMISTA_ALL_IN_ONE === '1'
        ? { preload: path.join(__dirname, 'preload.cjs') }
        : {})
    }
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${origin}/`)) return;
    event.preventDefault();
    if (url.startsWith('https://')) shell.openExternal(url);
  });

  await window.loadURL(process.env.WORLD_TYCOON_NETWORK_MODE === 'testnet'
    ? `${origin}/?network=testnet`
    : origin);
}

app.whenReady().then(startGame).catch(error => {
  writeStartupLog(
    process.env.NUMISTA_STARTUP_LOG || path.join(app.getPath('userData'), 'allinone-startup.log'),
    'game-server', 'error', error.stack || error.message
  );
  dialog.showErrorBox('Worldtycoon could not start', error.message);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});