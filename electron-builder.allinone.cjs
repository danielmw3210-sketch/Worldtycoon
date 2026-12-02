const fs = require('node:fs');
const path = require('node:path');

const binaryDir = path.join(__dirname, 'resources', 'bin', 'win');
for (const name of ['monerod.exe', 'monero-wallet-cli.exe']) {
  if (!fs.existsSync(path.join(binaryDir, name))) {
    throw new Error(`Missing ${name}; populate resources/bin/win before building the All-in-One installer.`);
  }
}

module.exports = {
  appId: 'com.worldtycoon.allinone',
  productName: 'Worldtycoon All-in-One',
  directories: { output: 'steam-build/allinone' },
  files: [
    'dist/**/*',
    'electron/**/*',
    '!electron/**/*.test.cjs',
    'server/**/*',
    'src/components/sprites.js',
    '!server/data/**/*.json',
    '!server/data/**/*.sqlite*',
    '!server/data/nftMetadata/**',
    'public/assets/**/*',
    'package.json'
  ],
  extraResources: [{
    from: 'resources/bin/win',
    to: 'bin/win',
    filter: ['monerod.exe', 'monero-wallet-cli.exe', '*.dll']
  }],
  extraMetadata: { main: 'electron/allinone.cjs' },
  win: { target: [{ target: 'nsis', arch: ['x64'] }] },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true
  }
};
