export const GPU_DEFAULT_PORT = 3334;

// Mirrors server/data/coinMethods.js mintGpuCrownCoin naming so the feed matches minted coins.
export function crownCoinName(block) {
  const tier = String(block?.rarity || '');
  return block?.metal === 'silver'
    ? (tier.includes('Rare') ? 'Victoria Gothic Crown' : 'Crown Silver Coin')
    : (tier.includes('Legendary') ? 'Imperial Sovereign' : 'Gold Sovereign');
}

export function peggedUnit(asset) {
  return asset === 'gNUM' ? 'gNUM' : 'sNUM';
}

export function formatPegged(value) {
  return (Math.round((Number(value) || 0) * 1000) / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 });
}

export function gpuLogin({ receiveAddress, username }) {
  return String(receiveAddress || username || '').trim();
}

export function gpuEndpoint({ host, port }) {
  return `stratum+tcp://${host || 'localhost'}:${Number(port) || GPU_DEFAULT_PORT}`;
}

export function gpuHostFromBaseUrl(baseUrl, fallback = 'localhost') {
  try { return new URL(baseUrl).hostname || fallback; } catch { return fallback; }
}

export const GPU_MINERS = [
  { id: 'lolminer', label: 'lolMiner', build: ({ url, user }) => `lolMiner --algo SHA256 --pool ${url.replace('stratum+tcp://', '')} --user ${user} --pass x` },
  { id: 'rigel', label: 'Rigel', build: ({ url, user }) => `rigel -a sha256 -o ${url} -u ${user} -p x` },
  { id: 'trex', label: 'T-Rex', build: ({ url, user }) => `t-rex -a sha256 -o ${url} -u ${user} -p x` },
  { id: 'bzminer', label: 'BzMiner', build: ({ url, user }) => `bzminer -a sha256 -p ${url} -w ${user} --pool_password x` }
];

export function buildMinerCommand(minerId, { host, port, login, worker = 'gpu' }) {
  const miner = GPU_MINERS.find(item => item.id === minerId) || GPU_MINERS[0];
  const user = `${login || 'YOUR_USERNAME'}.${worker}`;
  return miner.build({ url: gpuEndpoint({ host, port }), user });
}

// Crown Coin rarity => pegged unit conversion, taken from the coin itself.
export function conversionRate(coin) {
  return { asset: peggedUnit(coin?.peggedAsset), amount: Number(coin?.peggedValue) || 0 };
}
