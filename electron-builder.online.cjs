const serverUrl = process.env.WORLD_TYCOON_SERVER_URL;
let url;
try {
  url = new URL(serverUrl);
} catch {
  throw new Error('WORLD_TYCOON_SERVER_URL must be a public HTTPS origin, for example https://game.example.com');
}
if (url.protocol !== 'https:' || url.username || url.password ||
    url.pathname !== '/' || url.search || url.hash) {
  throw new Error('WORLD_TYCOON_SERVER_URL must be a public HTTPS origin without credentials, a path, query or fragment');
}

module.exports = {
  appId: 'com.worldtycoon.online',
  productName: 'Worldtycoon',
  directories: { output: 'steam-build/online' },
  files: ['electron/online.cjs', 'package.json', '!node_modules/**/*'],
  extraMetadata: {
    main: 'electron/online.cjs',
    worldtycoonServerUrl: url.origin
  },
  win: { target: [{ target: 'nsis', arch: ['x64'] }] }
};
