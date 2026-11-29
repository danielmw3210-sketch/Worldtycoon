import { CONFIG } from '../config.js';
import { numistaRpc } from '../numista/rpc.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { mintQueue } from '../numista/mintQueue.js';
import { chainLedger } from '../data/chainLedger.js';
import { NUM_ASSET_ID } from '../data/deedRegistry.js';

export function registerNetworkRoutes(app, { requireAdmin }) {
app.get('/api/network/capabilities', async (req, res) => {
  try {
    const capabilities = await chainAdapter.capabilities();
    res.json({
      capabilities,
      queue: mintQueue.summary(),
      ledger: chainLedger.summary(),
      currencyAssetId: NUM_ASSET_ID,
      confirmationsRequired: CONFIG.CHAIN.CONFIRMATIONS
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// EXTENDED NUMISTA RPC / NETWORK API (admin only)
// ----------------------------------------------------

app.get('/api/network/details', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    res.json(await numistaRpc.getNetworkDetails());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/network/fee-estimate', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    res.json(await numistaRpc.getFeeEstimate(Number(req.query.grace_blocks || 10)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/network/hard-fork', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getHardForkInfo()); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

app.get('/api/network/version', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getVersion()); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

app.get('/api/network/sync-info', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getSyncInfo()); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

app.get('/api/network/connections', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getConnections()); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

app.get('/api/network/peers', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getPeers()); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

app.get('/api/network/txpool', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const [pool, stats, backlog] = await Promise.allSettled([
      numistaRpc.getTransactionPool(),
      numistaRpc.getTxPoolStats(),
      numistaRpc.getTxPoolBacklog()
    ]);
    res.json({
      pool: pool.status === 'fulfilled' ? pool.value : null,
      stats: stats.status === 'fulfilled' ? stats.value : null,
      backlog: backlog.status === 'fulfilled' ? backlog.value : null
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/network/mining-status', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getMiningStatus()); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

app.get('/api/network/block/:heightOrHash', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const key = req.params.heightOrHash;
    const data = /^\d+$/.test(key)
      ? await numistaRpc.getBlock({ height: Number(key) })
      : await numistaRpc.getBlock({ hash: key });
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/network/block-header/:height', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getBlockHeaderByHeight(Number(req.params.height))); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

app.get('/api/network/last-block-header', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getLastBlockHeader()); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

app.get('/api/network/info-raw', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getDaemonInfoRaw()); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

// Raw daemon RPC proxy (admin only).
app.post('/api/network/rpc', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const { method, params = {}, jsonrpc = true } = req.body || {};
    if (!method || typeof method !== 'string') return res.status(400).json({ error: 'method is required' });
    const blocked = new Set(['stop_daemon', 'set_bans', 'banned', 'flush_txpool', 'start_mining', 'stop_mining', 'add_peer', 'set_bootstrap_daemon']);
    if (blocked.has(method)) return res.status(403).json({ error: 'method not allowed' });
    const result = await numistaRpc.callDaemon(method, params, jsonrpc !== false);
    res.json({ result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/wallet-rpc/accounts', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getWalletAccounts()); }
  catch (err) { res.status(400).json({ error: err.message, online: false }); }
});

app.post('/api/wallet-rpc/accounts', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const label = String(req.body?.label || '').trim();
    res.status(201).json(await numistaRpc.createAccount(label));
  } catch (err) {
    res.status(400).json({ error: err.message, online: false });
  }
});

app.get('/api/wallet-rpc/address', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getWalletAddress(Number(req.query.account_index || 0))); }
  catch (err) { res.status(400).json({ error: err.message, online: false }); }
});

app.get('/api/wallet-rpc/height', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try { res.json(await numistaRpc.getWalletHeight()); }
  catch (err) { res.status(400).json({ error: err.message, online: false }); }
});

app.post('/api/wallet-rpc/refresh', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const startHeight = req.body?.start_height;
    res.json(await numistaRpc.refreshWallet(typeof startHeight === 'number' ? startHeight : undefined));
  } catch (err) {
    res.status(400).json({ error: err.message, online: false });
  }
});

app.get('/api/wallet-rpc/validate-address', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const { address } = req.query;
    if (!address) return res.status(400).json({ error: 'address is required' });
    res.json(await numistaRpc.validateAddress(address));
  } catch (err) {
    res.status(400).json({ error: err.message, online: false });
  }
});

// Raw wallet RPC proxy (admin only).
app.post('/api/wallet-rpc/call', async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const { method, params = {} } = req.body || {};
    if (!method || typeof method !== 'string') return res.status(400).json({ error: 'method is required' });
    const blocked = new Set(['stop_wallet', 'close_wallet', 'change_wallet_password', 'delete_address_book']);
    if (blocked.has(method)) return res.status(403).json({ error: 'method not allowed' });
    res.json({ result: await numistaRpc.callWallet(method, params) });
  } catch (err) {
    res.status(400).json({ error: err.message, online: false });
  }
});

// ----------------------------------------------------
// WALLET API (username-based, chain-mirrored)
// ----------------------------------------------------
}
