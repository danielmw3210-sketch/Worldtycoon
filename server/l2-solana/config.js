// Experimental ports. The live production daemon owns 48080-48083 and must never be touched.
export const PRODUCTION_PORT_RANGE = [48080, 48083];

export const DEFAULTS = {
  // L1 fork testnet (monerod --testnet --p2p-bind-port 58080 --rpc-bind-port 58081)
  l1P2pPort: 58080,
  l1RpcUrl: 'http://127.0.0.1:58081/json_rpc',
  l1WalletRpcUrl: 'http://127.0.0.1:58083/json_rpc', // monero-wallet-rpc of the bridge vault (experiment port)
  rpcPort: 58899, // Solana-style JSON-RPC + WebSocket + explorer REST
  stratumPort: 3335,
  host: '127.0.0.1',
  stratumHost: '0.0.0.0',
  dbPath: './data/l2-solana.sqlite',
  gameDbPath: './data/l2GameState.sqlite',

  slotMs: 1000, // 1 second blocks
  adminBlockReward: 10_000_000_000_000n, // 10 L2-NUM per block to the admin (genesis treasury)
  playerSlotReward: 100_000_000n, // 0.0001 L2-NUM per slot (12 decimals) for every registered player
  slotsPerEpoch: 32,
  maxTxPerSlot: 256,
  recentBlockhashWindow: 150,
  txFee: 1_000_000n, // 0.000001 L2-NUM (12 decimals, 1:1 with L1 atomic units)
  decimals: 12,

  // Hybrid consensus
  minValidatorStake: 1_000_000_000_000n, // 1 L2-NUM
  unstakeCooldownEpochs: 2,
  finalityThresholdBps: 6667,
  rewardSplitBps: { pos: 5000, pow: 5000 }, // 50% stakers / 50% GPU provers
  epochEmission: 0n, // unbacked L2-NUM emission per epoch (0 = fees only)
  powShareDifficulty: 64n, // expected hashes per share
  powSealDifficulty: 1024n, // expected hashes per checkpoint seal
  nftDropRoyaltyBps: 500,

  sealBonus: 5_000_000_000_000n, // L2-NUM minted to the checkpoint sealer (unbacked emission; never withdrawable beyond vault backing)
  bridgeConfirmations: 10,
  faucet: false,
};

export function assertSafePorts(cfg) {
  const [lo, hi] = PRODUCTION_PORT_RANGE;
  const urls = [cfg.l1RpcUrl, cfg.l1WalletRpcUrl].filter(Boolean);
  const ports = [cfg.l1P2pPort, cfg.rpcPort, cfg.stratumPort];
  for (const u of urls) {
    try { ports.push(Number(new URL(u).port)); } catch { /* ignore */ }
  }
  for (const p of ports) {
    if (p >= lo && p <= hi) {
      throw new Error(`Refusing to use port ${p}: ${lo}-${hi} belong to the live production daemon`);
    }
  }
}

export function loadConfig(overrides = {}) {
  const env = process.env;
  const cfg = { ...DEFAULTS, ...overrides };
  if (env.L2_RPC_PORT) cfg.rpcPort = Number(env.L2_RPC_PORT);
  if (env.L2_STRATUM_PORT) cfg.stratumPort = Number(env.L2_STRATUM_PORT);
  if (env.L1_RPC_URL) cfg.l1RpcUrl = env.L1_RPC_URL;
  if (env.L1_WALLET_RPC_URL) cfg.l1WalletRpcUrl = env.L1_WALLET_RPC_URL;
  if (env.L2_DB_PATH) cfg.dbPath = env.L2_DB_PATH;
  if (env.L2_GAME_DB_PATH) cfg.gameDbPath = env.L2_GAME_DB_PATH;
  if (env.L2_FAUCET === 'true') cfg.faucet = true;
  assertSafePorts(cfg);
  return cfg;
}
