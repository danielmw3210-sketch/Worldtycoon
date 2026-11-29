import { pplnsPool } from '../mining/stratumServer.js';
import { stratumBridge } from '../mining/stratumBridge.js';

export function registerMiningRoutes(app, { getOrCreateReceiveAddress, requireUser }) {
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

// ----------------------------------------------------
// ON-CHAIN BLOCK EXPLORER API
// ----------------------------------------------------
}
