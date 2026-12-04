import { pplnsPool } from '../mining/stratumServer.js';
import { stratumBridge } from '../mining/stratumBridge.js';
import { chainLedger } from '../data/chainLedger.js';
import { gameStore } from '../data/store.js';
import { resolvePlayerRecipient } from '../data/transferRecipients.js';
import { userManager } from '../data/users.js';

export function registerMiningRoutes(app, { getOrCreateReceiveAddress, requireUser, gpuPool }) {
app.get('/api/mining/job', (req, res) => {
  res.status(503).json({ error: 'Local mining jobs are disabled; use a trusted external Stratum pool.' });
});

app.post('/api/mining/submit', async (req, res) => {
  try {
    const username = requireUser(req, res);
    if (!username) return;

    res.status(503).json({ accepted: false, error: 'Local share verification and rewards are disabled; use a trusted external Stratum pool.' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/mining/stratum/status', (req, res) => {
  const username = req.session?.user?.username || req.query.username || '';
  res.json(stratumBridge.getStatus(username));
});

app.post('/api/mining/stratum/connect', async (req, res) => {
  try {
    const username = requireUser(req, res);
    if (!username) return;
    const recv = await getOrCreateReceiveAddress(username);
    const status = await stratumBridge.connect({
      username,
      poolEndpoint: req.body?.poolEndpoint,
      loginAddress: req.body?.customAddress || recv.address,
      workerName: req.body?.workerName || username,
      mode: req.body?.mode || 'pplns'
    });
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/mining/stratum/submit', async (req, res) => {
  try {
    const username = requireUser(req, res);
    if (!username) return;
    const result = await stratumBridge.submitShare({
      username,
      jobId: req.body?.jobId,
      nonceHex: req.body?.nonceHex,
      resultHex: req.body?.resultHex
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/mining/stratum/disconnect', (req, res) => {
  const username = requireUser(req, res);
  if (!username) return;
  res.json(stratumBridge.disconnect(username));
});

app.get('/api/mining/stats', (req, res) => {
  const address = String(req.query.address || '').trim();
  res.json(pplnsPool.getMinerStats(address));
});

app.get('/api/mining/gpu-stats', (req, res) => {
  res.json(gpuPool?.getStats({ treasuryStats: gameStore.getCrownTreasuryStats() }) || {
    algorithm: 'sha256', network: 'game-sidecar', enabled: false
  });
});

app.get('/api/coins/pegged-balances', (req, res) => {
  const username = requireUser(req, res);
  if (!username) return;
  res.json({ balances: chainLedger.getPeggedBalance(username) });
});

app.post('/api/coins/melt-to-pegged', async (req, res) => {
  try {
    const username = requireUser(req, res);
    if (!username) return;
    res.json(await gameStore.meltCrownCoin({ username, serial: req.body?.serial }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/coins/mint-from-pegged', async (req, res) => {
  try {
    const username = requireUser(req, res);
    if (!username) return;
    res.json(await gameStore.mintCrownCoinFromPegged({ username, serial: req.body?.serial }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/coins/transfer-pegged', (req, res) => {
  try {
    const username = requireUser(req, res);
    if (!username) return;
    const recipient = resolvePlayerRecipient(req.body?.recipient);
    if (!recipient || recipient.role === 'institution') return res.status(400).json({ error: 'Choose a valid player recipient' });
    const result = chainLedger.transferPegged(username, recipient.username, req.body?.asset, req.body?.amount);
    res.json({ ...result, balances: chainLedger.getPeggedBalance(username) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/coins/pegged-market', (req, res) => {
  res.json({ listings: gameStore.listPeggedListings() });
});

app.post('/api/coins/pegged-market', (req, res) => {
  try {
    const username = requireUser(req, res);
    if (!username) return;
    res.json({ listing: gameStore.createPeggedListing({
      seller: username, asset: req.body?.asset, amount: req.body?.amount, priceNum: req.body?.priceNum
    }) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/coins/pegged-market/:listingId/buy', (req, res) => {
  try {
    const username = requireUser(req, res);
    if (!username) return;
    res.json(gameStore.buyPeggedListing({ buyer: username, listingId: req.params.listingId }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/coins/pegged-market/:listingId/cancel', (req, res) => {
  try {
    const username = requireUser(req, res);
    if (!username) return;
    res.json({ listing: gameStore.cancelPeggedListing({ username, listingId: req.params.listingId }) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ----------------------------------------------------
// ON-CHAIN BLOCK EXPLORER API
// ----------------------------------------------------
}
