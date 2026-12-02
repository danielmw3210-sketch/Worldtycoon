import { gameStore } from '../data/store.js';
import { userManager } from '../data/users.js';
import { chainLedger } from '../data/chainLedger.js';
import { mintQueue } from '../numista/mintQueue.js';
import { RARITY_TIERS } from '../data/plotGrid.js';

export function registerAccountPlotRoutes(app, { requireSessionUser, toPublicPlot, walletView }) {
app.get('/api/account/mining-address', (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;
  res.json({ miningAddress: userManager.getUser(username)?.miningAddress || null });
});

app.post('/api/account/mining-address', (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;
  try {
    const miningAddress = userManager.setMiningAddress(username, req.body?.address);
    res.json({ miningAddress });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get('/api/account', async (req, res) => {
  const username = (req.query.username || req.headers['x-numista-user'] || '').toString().trim();
  if (!username) return res.status(400).json({ error: 'username is required' });

  // Deeds are on-chain assets. Rebuild claimed plots from the chain before
  // answering so a restart never hides a deed that was actually minted.
  await gameStore.reconcileChainDeeds().catch(err => {
    console.warn('[account] Deed reconcile failed:', err.message);
  });

  const user = userManager.getUser(username);
  const deeds = gameStore.getAllPlots()
    .filter(p => p.isClaimed && (p.owner || '').replace(/^@/, '').toLowerCase() === username.replace(/^@/, '').toLowerCase())
    .map(toPublicPlot);

  res.json({
    account: user ? {
      username: user.username,
      role: userManager.getRole(user.username),
      title: gameStore.playerTitles[user.username] || null,
      createdAt: user.createdAt,
      wallet: walletView(user.username)
    } : {
      username,
      role: 'user',
      createdAt: null,
      wallet: null
    },
    deeds,
    deedCount: deeds.length,
    onChainDeedCount: deeds.filter(d => d.nftState?.stage === 'onchain').length,
    pendingDeedCount: deeds.filter(d => d.nftState?.stage === 'pending').length
  });
});

app.get('/api/account/deeds', async (req, res) => {
  const username = (req.query.username || req.headers['x-numista-user'] || '').toString().trim();
  if (!username) return res.status(400).json({ error: 'username is required' });

  await gameStore.reconcileChainDeeds().catch(() => {});

  const deeds = gameStore.getAllPlots()
    .filter(p => p.isClaimed && (p.owner || '').toLowerCase() === username.toLowerCase())
    .map(toPublicPlot);

  res.json({ username, deeds, deedCount: deeds.length });
});

app.get('/api/plots', async (req, res) => {
  await gameStore.reconcileChainDeeds().catch(() => {});
  const all = gameStore.getAllPlots();
  const rarityCounts = {};
  all.forEach(p => {
    const key = p.rarityKey || 'common';
    rarityCounts[key] = (rarityCounts[key] || 0) + 1;
  });

  res.json({
    plots: all.map(toPublicPlot),
    totalPlots: all.length,
    claimedPlots: all.filter(p => p.isClaimed).length,
    pendingPlots: all.filter(p => p.nftState?.stage === 'pending').length,
    rarityCounts,
    rarityTiers: RARITY_TIERS
  });
});

app.get('/api/plots/:id', async (req, res) => {
  await gameStore.reconcileChainDeeds().catch(() => {});
  const plot = gameStore.getPlotById(req.params.id);
  if (!plot) return res.status(404).json({ error: 'Plot not found' });
  const job = gameStore.getJobForPlot(plot.id);
  const viewer = userManager.verifyToken(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const canViewJob = job && viewer &&
    (String(job.username || '').toLowerCase() === viewer.username || userManager.isAdmin(viewer.username));
  res.json({
    plot: toPublicPlot(plot),
    job: canViewJob ? mintQueue.publicJob(job) : null
  });
});

// Claim plot: registers the deed to a USERNAME and mints it on-chain.
app.post('/api/plots/:id/unfreeze', (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;
  if (userManager.getRole(username) !== 'admin') {
    return res.status(403).json({ error: 'Only an administrator can reset plots' });
  }
  const plot = gameStore.getPlotById(req.params.id);
  if (!plot) return res.status(404).json({ error: 'Plot not found' });
  const prevOwner = plot.owner;
  plot.isClaimed = false;
  plot.owner = null;
  plot.controller = null;
  plot.castleOwner = plot.isCastle ? (plot.castleOwner || 'crown_treasury') : null;
  plot.health = plot.maxHealth || (plot.isCastle ? 1000 : 100);
  plot.siege = null;
  plot.fortificationLevel = 0;
  plot.building = null;
  plot.pendingJobId = null;
  plot.nftState = { stage: 'unminted' };
  if (prevOwner) {
    const balance = chainLedger.getBalance(prevOwner);
    if (balance.locked > 0) chainLedger.unlock(prevOwner, balance.locked);
  }
  gameStore.save();
  res.json({ ok: true, plot: toPublicPlot(plot) });
});

app.post('/api/plots/:id/claim', (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const result = gameStore.claimPlot(req.params.id, username);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

}
