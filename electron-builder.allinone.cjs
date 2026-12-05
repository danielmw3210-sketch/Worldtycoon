const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SERVER_URL = 'https://me.tail6f9a35.ts.net:10000';
const configuredServerUrl = process.env.WORLD_TYCOON_SERVER_URL || DEFAULT_SERVER_URL;
let serverUrl;
try {
  serverUrl = new URL(configuredServerUrl);
} catch {
  throw new Error('WORLD_TYCOON_SERVER_URL must be a public HTTPS origin.');
}
if (serverUrl.protocol !== 'https:' || serverUrl.username || serverUrl.password ||
    serverUrl.pathname !== '/' || serverUrl.search || serverUrl.hash) {
  throw new Error('WORLD_TYCOON_SERVER_URL must be a public HTTPS origin without credentials, a path, query or fragment.');
}

const binaryDir = path.join(__dirname, 'resources', 'bin', 'win');
const bundledBinaries = ['monerod.exe', 'monero-wallet-cli.exe', 'monero-wallet-rpc.exe']
  .every(name => fs.existsSync(path.join(binaryDir, name)));
if (!bundledBinaries) {
  console.warn('Numista Windows binaries are not all staged; packaging the self-contained game and experimental L2 runtime without local Mainnet node tools.');
}

module.exports = {
  appId: 'com.worldtycoon.allinone',
  productName: 'Worldtycoon All-in-One',
  artifactName: 'Worldtycoon-Setup-${version}.${ext}',
  directories: { output: 'steam-build/allinone' },
  asarUnpack: ['server/l2-solana/**/*'],
  files: [
    'dist/**/*',
    'electron/**/*',
    '!electron/**/*.test.cjs',
    '!electron/**/*.test.js',
    'server/l2-solana/**/*',
    'server/**/*',
    'src/components/sprites.js',
    'src/utils/numistaAddress.js',
    '!server/data/**/*.json',
    '!server/data/**/*.sqlite*',
    '!server/data/nftMetadata/**',
    'public/assets/**/*',
    'package.json'
  ],
  extraResources: bundledBinaries ? [{
    from: 'resources/bin/win',
    to: 'bin/win',
    filter: ['monerod.exe', 'monero-wallet-cli.exe', 'monero-wallet-rpc.exe', '*.dll']
  }] : [],
  extraMetadata: {
    main: 'electron/allinone.cjs',
    worldtycoonServerUrl: serverUrl.origin
  },
  win: { target: [{ target: 'nsis', arch: ['x64'] }] },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true
  }
};
