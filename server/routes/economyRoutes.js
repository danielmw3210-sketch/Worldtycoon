import { CONFIG } from '../config.js';
import { gameStore } from '../data/store.js';
import { userManager } from '../data/users.js';

export function registerEconomyRoutes(app, { requireSessionUser, toPublicPlot, walletView }) {
app.post("/api/plots/:id/list", async (req, res) => { try { const u = requireSessionUser(req, res); if (!u) return; const plot = await gameStore.listPlotForSale(req.params.id, u, req.body?.priceNum); res.json({ success: true, plot: toPublicPlot(plot) }); } catch (e) { res.status(400).json({ error: e.message }); } }); app.post("/api/plots/:id/buy", async (req, res) => { try { const u = requireSessionUser(req, res); if (!u) return; const out = await gameStore.buyListedPlot(req.params.id, u); res.json({ success: true, ...out, plot: toPublicPlot(out.plot), wallet: walletView(u) }); } catch (e) { res.status(400).json({ error: e.message }); } }); app.post("/api/mint/predecimal", (req, res) => { try { const u = requireSessionUser(req, res); if (!u) return; const out = gameStore.mintPreDecimalAssortment({ amountNum: req.body?.amountNum, mintPlotId: req.body?.mintPlotId, username: u }); res.json({ success: true, ...out, wallet: walletView(u) }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/mint/issue', (req, res) => {
  try {
    const { metal, weightGrams, purity, mintPlotId } = req.body;
    const username = requireSessionUser(req, res);
    if (!username) return;
    if (!userManager.isAdmin(username)) {
      return res.status(403).json({ error: 'Only an administrator can strike coins' });
    }
    const coin = gameStore.mintCoin({
      metal,
      weightGrams,
      purity,
      mintPlotId,
      username
    });
    res.json({ success: true, coin, wallet: walletView(username) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get("/api/mints/my-coins", (req, res) => { const u = requireSessionUser(req, res); if (!u) return; const allCoins = gameStore.getMintLedger(500).flatMap(b => b.coins || []).filter(c => String(c.owner || "").replace(/^@/, "").toLowerCase() === u.replace(/^@/, "").toLowerCase()); const yieldBonus = typeof gameStore.getPlayerYieldBonus === 'function' ? gameStore.getPlayerYieldBonus(u) : 0; res.json({ coins: allCoins, yieldBonus, gameCoinBalance: Number(gameStore.playerCoinPurses[u] || 0) }); });
app.get('/api/mints', (req, res) => {
  res.json({ mints: gameStore.getMintLedger(Number(req.query.limit) || 100) });
});

// ----------------------------------------------------
// BANK API
// ----------------------------------------------------

app.get('/api/bank', (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;
  res.json({
    userBank: gameStore.getBankInfo(username),
    baseApy: CONFIG.ECONOMY.BANK_BASE_APY,
    wallet: walletView(username)
  });
});

app.post('/api/bank/deposit', (req, res) => {
  try {
    const { amount } = req.body;
    const username = requireSessionUser(req, res);
    if (!username) return;
    const bank = gameStore.bankDeposit(Number(amount), username);
    res.json({ success: true, bank, wallet: walletView(username) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/withdraw', (req, res) => {
  try {
    const { amount } = req.body;
    const username = requireSessionUser(req, res);
    if (!username) return;
    const bank = gameStore.bankWithdraw(Number(amount), username);
    res.json({ success: true, bank, wallet: walletView(username) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/bank/claim-interest', (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const result = gameStore.bankClaimInterest(username);
    res.json({ success: true, ...result, wallet: walletView(username) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ----------------------------------------------------
// AUCTION HOUSE API
// ----------------------------------------------------

app.get('/api/auctions', async (req, res) => {
  try {
    res.json({
      auctions: (await gameStore.sweepExpiredAuctions()).map(a => ({
        ...a,
        seller: a.seller.startsWith('@') ? a.seller : `@${a.seller}`,
        highestBidder: a.highestBidder ? (a.highestBidder.startsWith('@') ? a.highestBidder : `@${a.highestBidder}`) : null
      }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/auctions/create", async (req, res) => { try { const u = requireSessionUser(req, res); if (!u) return; const { category, assetRef, title, startingBid, buyoutPrice, durationHours } = req.body || {}; const auc = await gameStore.createUniversalAuction({ seller: u, category, assetRef, title, startingBid, buyoutPrice, durationHours }); res.json({ success: true, auction: auc }); } catch (e) { res.status(400).json({ error: e.message }); } }); app.post("/api/auctions/:id/buyout", async (req, res) => { try { const u = requireSessionUser(req, res); if (!u) return; const auc = await gameStore.buyoutAuction(req.params.id, u); res.json({ success: true, auction: auc, wallet: walletView(u) }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/auctions/:id/bid', async (req, res) => {
  try {
    const { amount } = req.body;
    const username = requireSessionUser(req, res);
    if (!username) return;
    const auction = await gameStore.placeBid(req.params.id, Number(amount), username);
    res.json({ success: true, auction, wallet: walletView(username) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ----------------------------------------------------
// STOCK BROKER API
// ----------------------------------------------------

app.get('/api/stocks', (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;
  res.json({
    stocks: gameStore.stocks,
    portfolio: gameStore.userStocks[username] || {},
    wallet: walletView(username)
  });
});

app.post('/api/stocks/trade', (req, res) => {
  try {
    const { ticker, action, shares } = req.body;
    const username = requireSessionUser(req, res);
    if (!username) return;
    const result = gameStore.tradeStock(ticker, action, Number(shares), username);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ----------------------------------------------------
// IN-BROWSER MINING POOL API
// ----------------------------------------------------
}
