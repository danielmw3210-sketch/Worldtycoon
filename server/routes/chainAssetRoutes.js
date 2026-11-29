import { CONFIG } from '../config.js';
import { gameStore } from '../data/store.js';
import { userManager } from '../data/users.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { mintQueue } from '../numista/mintQueue.js';
import { readDeedMetadata, metadataHash } from '../data/deedRegistry.js';

export function registerChainAssetRoutes(app, { requireSessionUser }) {
function canReadJob(job, username) {
  return String(job?.username || '').toLowerCase() === username || userManager.isAdmin(username);
}

app.get('/api/jobs', (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;
  res.json({
    jobs: mintQueue.getJobsFor(username).map(j => mintQueue.publicJob(j)).filter(Boolean),
    summary: mintQueue.summary()
  });
});

app.get('/api/jobs/:id', (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;
  const job = mintQueue.getJob(req.params.id);
  if (!job || !canReadJob(job, username)) {
    return res.status(404).json({ error: 'Job not found' });
  }
  res.json({ job: mintQueue.publicJob(job) });
});

app.get('/api/plots/:id/job', (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;
  const job = gameStore.getJobForPlot(req.params.id);
  if (job && !canReadJob(job, username)) {
    return res.status(404).json({ error: 'Job not found' });
  }
  res.json({ job: job ? mintQueue.publicJob(job) : null });
});

app.get('/api/deeds/:assetId/metadata', (req, res) => {
  const payload = readDeedMetadata(req.params.assetId);
  if (!payload) return res.status(404).json({ error: 'Deed metadata not found' });
  res.json(payload);
});

// Read-only on-chain asset endpoints. Values always come from the daemon in live mode.
app.get('/api/assets/:assetId', async (req, res) => {
  try {
    const asset = await chainAdapter.getAsset(req.params.assetId);
    if (!asset) return res.status(404).json({ error: 'Asset not found' });
    res.json({ asset });
  } catch (err) {
    res.status(503).json({ error: err.message });
  }
});

app.get('/api/assets/:assetId/metadata', (req, res) => {
  const payload = readDeedMetadata(req.params.assetId);
  if (!payload) return res.status(404).json({ error: 'Asset metadata not found' });
  res.json(payload);
});

app.get('/api/assets/:assetId/balance/:username', async (req, res) => {
  const username = String(req.params.username || '').trim();
  if (!username) return res.status(400).json({ error: 'Username is required' });
  try {
    const units = await chainAdapter.getAssetBalance(req.params.assetId, username);
    res.json({
      assetId: req.params.assetId,
      username,
      balanceUnits: units,
      balance: units / CONFIG.CHAIN.UNITS_PER_NUM
    });
  } catch (err) {
    res.status(503).json({ error: err.message });
  }
});

app.get('/api/battles', (req, res) => {
  res.json({ battles: gameStore.battleLog.slice(0, Math.min(100, Math.max(1, Number(req.query.limit) || 25))) });
});

app.get('/api/battles/:assetId', async (req, res) => {
  try {
    const assetId = String(req.params.assetId || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(assetId)) return res.status(400).json({ error: 'Invalid battle asset ID' });
    const saved = readDeedMetadata(assetId);
    if (!saved || saved.metadata?.schema !== 'townforge.numista.battle/v1') return res.status(404).json({ error: 'Battle report not found' });
    const asset = await chainAdapter.getAsset(assetId).catch(() => null);
    const held = await chainAdapter.getAssetBalance(assetId, saved.metadata.attacker).catch(() => 0);
    res.json({ assetId, report: saved.metadata, metadataHash: saved.metadataHash, txHash: gameStore.battleLog.find(b => b.assetId === assetId)?.txHash || null, verified: !!(saved.verified && asset && asset.metadataHash === saved.metadataHash && Number(held) >= 1), onChainAsset: asset ? { assetId: asset.assetId, assetType: asset.assetType, metadataHash: asset.metadataHash, createdHeight: asset.createdHeight || null } : null, ownerUnits: Number(held) });
  } catch (err) { res.status(500).json({ error: err.message || 'Could not verify battle report' }); }
});

// ----------------------------------------------------
// COIN MINTS (admin only)
// ----------------------------------------------------
}
