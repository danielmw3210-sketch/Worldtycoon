import { CONFIG } from '../config.js';
import { gameStore } from '../data/store.js';
import { numistaRpc } from '../numista/rpc.js';
import { cryptoOnramp } from '../payment/onramp.js';
import { stripeOnramp } from '../payment/stripeOnramp.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { mintQueue } from '../numista/mintQueue.js';
import { NUM_ASSET_ID } from '../data/deedRegistry.js';

export function registerOnrampRoutes(app, { requireSessionUser }) {
app.post('/api/onramp/quote', (req, res) => {
  const { currency, fiatAmount, numAmount } = req.body;
  res.json(cryptoOnramp.calculateQuote({ currency, fiatAmount, numAmount }));
});

app.post('/api/onramp/order', async (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    if (!stripeOnramp.mode) {
      return res.status(503).json({ error: stripeOnramp.getUnavailableReason() });
    }
    if (stripeOnramp.mode === 'live') {
      const capabilities = await chainAdapter.capabilities();
      const daemonNetwork = String(capabilities.node?.nettype || numistaRpc.syncStatus.nettype || '');
      if (capabilities.mode !== 'live' || !capabilities.ready ||
          !/mainnet/i.test(daemonNetwork) || numistaRpc.syncStatus.synchronized === false) {
        return res.status(503).json({ error: 'Live checkout is blocked until a synchronized Numista mainnet daemon is verified' });
      }
    }
    const destination = String(req.body?.destination || '');
    const walletAddress = String(req.body?.walletAddress || '').trim();
    let gameTreasuryAvailable = 0;
    let nativeTreasuryAvailable = 0;
    if (destination === 'game_balance') {
      const units = Number(await chainAdapter.getAssetBalance(NUM_ASSET_ID, CONFIG.CHAIN.TREASURY_USERNAME));
      gameTreasuryAvailable = units / CONFIG.CHAIN.UNITS_PER_NUM;
    }
    if (destination === 'native_wallet') {
      if (CONFIG.NUMISTA.NETTYPE !== 'numista-mainnet' || CONFIG.CHAIN.MODE !== 'live') {
        return res.status(503).json({ error: 'Native wallet delivery is unavailable until mainnet is verified' });
      }
      const validation = await numistaRpc.validateAddress(walletAddress);
      if (!validation?.valid) return res.status(400).json({ error: 'Enter a valid mainnet NUM wallet address' });
      const walletBalance = await numistaRpc.getWalletBalance(0);
      if (walletBalance.source === 'unavailable') {
        return res.status(503).json({ error: 'Mainnet treasury wallet is unavailable' });
      }
      nativeTreasuryAvailable = Number(walletBalance.unlockedBalance) || 0;
    }
    const result = await stripeOnramp.createCheckout({
      username,
      amountGBP: req.body?.amount,
      destination,
      walletAddress: destination === 'native_wallet' ? walletAddress : null,
      gameTreasuryAvailable,
      nativeTreasuryAvailable
    });
    res.json(result);
  } catch (err) {
    const message = err.message || 'Could not create checkout';
    const status = /Stripe|checkout|secret|HTTPS|public base URL|temporarily unavailable/i.test(message) ? 503 : 400;
    res.status(status).json({ error: message });
  }
});

app.post('/api/onramp/complete', (req, res) => {
  res.status(410).json({ error: 'Payment completion is handled only by Stripe’s signed webhook' });
});

app.get('/api/onramp/orders/:sessionId', async (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const order = stripeOnramp.getOrderBySession(req.params.sessionId);
    if (!order || order.username !== username) return res.status(404).json({ error: 'Payment order not found' });
    await stripeOnramp.reconcile({ gameStore, numistaRpc, mintQueue });
    res.json({ order: stripeOnramp.publicOrder(order) });
  } catch (err) {
    res.status(503).json({ error: `Payment order status unavailable: ${err.message}` });
  }
});

const onrampReconcileTimer = setInterval(() => {
  stripeOnramp.reconcile({ gameStore, numistaRpc, mintQueue })
    .catch(err => console.error(`[onramp] Reconciliation failed: ${err.message}`));
}, 15000);
onrampReconcileTimer.unref?.();

// ----------------------------------------------------
// CHAIN CAPABILITIES & JOB TELEMETRY
// ----------------------------------------------------
}
