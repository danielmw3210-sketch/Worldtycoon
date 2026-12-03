import { numistaRpc } from '../numista/rpc.js';

export function registerExplorerRoutes(app, { chainActivity = null } = {}) {
app.get('/api/explorer/miners', (req, res) => {
  if (!chainActivity?.db) {
    return res.status(503).json({ error: 'Persistent chain activity storage is unavailable' });
  }
  try {
    const count = Math.max(1, Math.min(100, Math.trunc(Number(req.query.count) || 20)));
    res.json(chainActivity.getMinerActivity(count));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/explorer/status', async (req, res) => {
  try {
    const [info, lastHeader, txPool, peers] = await Promise.allSettled([
      numistaRpc.getDaemonInfoRaw(),
      numistaRpc.getLastBlockHeader(),
      numistaRpc.getTxPoolStats(),
      numistaRpc.getPeers()
    ]);

    const daemonInfo = info.status === 'fulfilled' ? info.value : {};
    const header = lastHeader.status === 'fulfilled' ? lastHeader.value?.block_header : {};
    const pool = txPool.status === 'fulfilled' ? txPool.value?.pool_stats : {};
    const peerList = peers.status === 'fulfilled' ? (peers.value?.peers || []) : [];

    res.json({
      online: numistaRpc.isDaemonOnline,
      height: daemonInfo.height || header?.height || numistaRpc.syncStatus.height || 0,
      difficulty: daemonInfo.difficulty || header?.difficulty || 0,
      hashrate: Math.round((daemonInfo.difficulty || header?.difficulty || 0) / 120),
      topBlockHash: header?.hash || daemonInfo.top_block_hash || '',
      lastBlockTimestamp: header?.timestamp ? header.timestamp * 1000 : null,
      txPoolCount: pool?.txs_total ?? daemonInfo.tx_pool_size ?? 0,
      peerCount: peerList.length || daemonInfo.incoming_connections_count || 0,
      nettype: daemonInfo.nettype || null
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/explorer/latest-blocks', async (req, res) => {
  try {
    const count = Math.min(25, Number(req.query.count) || 10);
    const height = numistaRpc.syncStatus.height || (await numistaRpc.getHeight().catch(() => ({})))?.height || 0;
    if (height <= 0) return res.json({ currentHeight: 0, blocks: [] });

    const blocks = [];
    const start = Math.max(1, height);
    const end = Math.max(1, height - count + 1);

    for (let h = start; h >= end; h--) {
      try {
        const headerRes = await numistaRpc.getBlockHeaderByHeight(h);
        if (headerRes?.block_header) {
          const bh = headerRes.block_header;
          blocks.push({
            height: bh.height,
            hash: bh.hash,
            timestamp: bh.timestamp * 1000,
            difficulty: bh.difficulty,
            numTxes: bh.num_txes || 0,
            reward: +(bh.reward / 1e12).toFixed(4),
            minerReward: +(bh.reward / 1e12).toFixed(4),
            size: bh.block_size
          });
        }
      } catch {
        // Skip missing header
      }
    }
    res.json({ currentHeight: height, blocks });
  } catch (err) {
    res.status(500).json({ error: err.message, blocks: [] });
  }
});

app.get('/api/explorer/block/:id', async (req, res) => {
  try {
    const { id } = req.params;
    let blockRes;
    if (/^\d+$/.test(id)) {
      blockRes = await numistaRpc.getBlock({ height: Number(id) });
    } else {
      blockRes = await numistaRpc.getBlock({ hash: id });
    }
    const bh = blockRes?.block_header || {};
    res.json({
      height: bh.height,
      hash: bh.hash,
      prevHash: bh.prev_hash,
      timestamp: bh.timestamp ? bh.timestamp * 1000 : null,
      difficulty: bh.difficulty,
      reward: +(bh.reward / 1e12).toFixed(4),
      minerTxHash: bh.miner_tx_hash,
      txHashes: blockRes?.tx_hashes || [],
      blockSize: bh.block_size,
      depth: (numistaRpc.syncStatus.height || 0) - bh.height
    });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.get('/api/explorer/tx/:hash', async (req, res) => {
  const { hash } = req.params;
  if (!/^[a-f0-9]{64}$/i.test(hash)) {
    return res.status(400).json({ error: 'Invalid transaction hash' });
  }
  try {
    const tx = await numistaRpc.getTransaction(hash);
    if (!tx) {
      return res.status(404).json({ error: 'Transaction not found in mempool or blockchain' });
    }
    res.json(tx);
  } catch (err) {
    console.warn('[explorer] Transaction lookup failed:', err.message);
    res.status(503).json({ error: `Transaction lookup unavailable: ${err.message}` });
  }
});

// ----------------------------------------------------
// BUY CRYPTO (NUMISTA ONRAMP) API
// ----------------------------------------------------
}
