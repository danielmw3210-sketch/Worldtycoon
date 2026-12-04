import { CONFIG } from '../config.js';
import { gameStore } from '../data/store.js';
import { userManager } from '../data/users.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { mintQueue } from '../numista/mintQueue.js';
import { chainLedger } from '../data/chainLedger.js';
import { NUM_ASSET_ID, CURRENCY_ASSET_TYPE, toUnits } from '../data/deedRegistry.js';

export function registerDevRoutes(app, { requireAdmin }) {
const DEV_RPC_ENABLED = process.env.NUMISTA_ALLOW_DEV_RPC === '1' && CONFIG.CHAIN.MODE === 'simulate';

// Test-only controls for the simulated chain (disabled unless explicitly enabled).
app.post('/api/dev/sim/fail', async (req, res) => {
  if (!DEV_RPC_ENABLED) return res.status(404).json({ error: 'Not found' });
  if (!requireAdmin(req, res)) return;
  try {
    const count = Number(req.body?.count || 1);
    res.json({ injected: await chainAdapter.injectFailure(count) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/dev/sim/mine', async (req, res) => {
  if (!DEV_RPC_ENABLED) return res.status(404).json({ error: 'Not found' });
  if (!requireAdmin(req, res)) return;
  try {
    const blocks = Number(req.body?.blocks || 1);
    res.json({ height: await chainAdapter.mineSimBlocks(blocks) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/dev/sim/deposit-failure', async (req, res) => {
  if (!DEV_RPC_ENABLED) return res.status(404).json({ error: 'Not found' });
  const username = requireAdmin(req, res);
  if (!username) return;
  try {
    const amount = +Number(req.body?.amount || 1).toFixed(4);
    if (!(amount > 0)) return res.status(400).json({ error: 'Deposit amount must be positive' });
    const balanceBeforeUnits = Number(await chainAdapter.getAssetBalance(NUM_ASSET_ID, username));
    const asset = await chainAdapter.getAsset(NUM_ASSET_ID);
    if (!asset) return res.status(503).json({ error: 'Simulated currency asset is unavailable' });
    await chainAdapter.injectFailure(1);
    chainLedger.addPending(username, amount);
    const job = mintQueue.enqueue({
      type: 'deposit',
      username,
      assetId: NUM_ASSET_ID,
      snapshot: { amount, balanceBeforeUnits, nativeTxHash: 'simulated-native-deposit' },
      meta: { name: 'Simulated native deposit recovery test' },
      steps: [{
        key: 'mint',
        label: `Convert ${amount} native NUM to in-game NUM`,
        operation: {
          kind: 'mint',
          accountIndex: 0,
          assetId: NUM_ASSET_ID,
          assetType: CURRENCY_ASSET_TYPE,
          recipient: username,
          amountUnits: toUnits(amount)
        }
      }]
    });
    res.json({ job: mintQueue.publicJob(job) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/dev/sim/deposit', async (req, res) => {
  if (!DEV_RPC_ENABLED) return res.status(404).json({ error: 'Not found' });
  const admin = requireAdmin(req, res);
  if (!admin) return;
  try {
    const username = String(req.body?.recipientUsername || admin).trim().toLowerCase();
    const amount = Number(req.body?.amount);
    if (!userManager.getUser(username)) return res.status(404).json({ error: 'Deposit recipient not found' });
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
      return res.status(400).json({ error: 'Deposit amount must be between 0 and 1,000,000 NUM' });
    }
    const balanceBeforeUnits = Number(await chainAdapter.getAssetBalance(NUM_ASSET_ID, username));
    if (!await chainAdapter.getAsset(NUM_ASSET_ID)) {
      return res.status(503).json({ error: 'Simulated currency asset is unavailable' });
    }

    const job = mintQueue.enqueue({
      type: 'deposit',
      username,
      assetId: NUM_ASSET_ID,
      snapshot: { amount, balanceBeforeUnits, nativeTxHash: 'simulated-native-deposit' },
      meta: { name: 'Simulated native deposit' },
      steps: [{
        key: 'mint',
        label: `Convert ${amount} native NUM to in-game NUM`,
        operation: {
          kind: 'mint',
          accountIndex: 0,
          assetId: NUM_ASSET_ID,
          assetType: CURRENCY_ASSET_TYPE,
          recipient: username,
          amountUnits: toUnits(amount)
        }
      }]
    });
    chainLedger.addPending(username, amount);
    res.json({ job: mintQueue.publicJob(job), simulated: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/dev/sim/grant-stock/:id', (req, res) => {
  if (!DEV_RPC_ENABLED) return res.status(404).json({ error: 'Not found' });
  if (!requireAdmin(req, res)) return;
  const plot = gameStore.getPlotById(req.params.id);
  if (!plot?.isClaimed) return res.status(404).json({ error: 'Claimed plot not found' });
  const stockpile = plot.stockpile || (plot.stockpile = {});
  for (const [resource, amount] of Object.entries(req.body || {})) {
    if (resource in stockpile && Number.isFinite(Number(amount))) stockpile[resource] = +(Number(stockpile[resource]) + Number(amount)).toFixed(9);
  }
  res.json({ stockpile });
});

app.post('/api/dev/sim/tick', (req, res) => {
  if (!DEV_RPC_ENABLED) return res.status(404).json({ error: 'Not found' });
  if (!requireAdmin(req, res)) return;
  const ticks = Number(req.body?.ticks);
  if (!Number.isInteger(ticks) || ticks < 1 || ticks > 1000) {
    return res.status(400).json({ error: 'Ticks must be an integer from 1 to 1000' });
  }
  for (let i = 0; i < ticks; i++) gameStore.tickSimulation(15000);
  res.json({ ticks });
});

app.post('/api/dev/sim/expire-auction/:id', async (req, res) => {
  if (!DEV_RPC_ENABLED) return res.status(404).json({ error: 'Not found' });
  if (!requireAdmin(req, res)) return;
  const auction = gameStore.auctions.find(item => item.id === req.params.id);
  if (!auction) return res.status(404).json({ error: 'Auction not found' });
  auction.endsAt = new Date(Date.now() - 1000).toISOString();
  await gameStore.sweepExpiredAuctions();
  const job = auction.settlementJobId ? mintQueue.getJob(auction.settlementJobId) : null;
  res.json({ auction, job: job ? mintQueue.publicJob(job) : null });
});
}
