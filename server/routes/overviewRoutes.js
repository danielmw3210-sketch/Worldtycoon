import { CONFIG } from '../config.js';
import { gameStore } from '../data/store.js';
import { chainLedger } from '../data/chainLedger.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { numistaRpc } from '../numista/rpc.js';
import { stripeOnramp } from '../payment/stripeOnramp.js';

export function registerOverviewRoutes(app, { requireAdmin, atomicUnitsToDecimal }) {
// Configure remote daemon (admin only)
app.post('/api/network/set-node', (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    res.json(numistaRpc.setDaemonUrl(req.body?.nodeUrl));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/admin/summary', async (req, res) => {
  if (!requireAdmin(req, res)) return;

  const ledger = chainLedger.adminSummary();
  const purchases = stripeOnramp.adminSummary();
  let capabilities;
  try {
    capabilities = await chainAdapter.capabilities();
  } catch (err) {
    return res.status(503).json({ error: `Chain status unavailable: ${err.message}` });
  }
  const launchRate = Math.max(0, Number(CONFIG.ECONOMY.LAUNCH_REFERENCE_GBP_PER_NUM) || 0.25);
  let nativeGeneratedNum = null;
  let nativeGeneratedAtomic = null;
  let nativeGeneratedError = 'Native supply is unavailable outside live mode';
  let nativeTreasury = {
    available: false,
    balanceNum: null,
    unlockedBalanceNum: null,
    balanceGbp: null,
    unlockedBalanceGbp: null,
    error: capabilities.mode === 'simulate'
      ? 'Native wallet balance is unavailable in simulation'
      : capabilities.reason || 'Live chain is not ready'
  };
  let height = Number(capabilities.chainHeight || 0);

  if (capabilities.mode === 'live') {
    try {
      const [minerData, daemonInfo] = await Promise.all([
        numistaRpc.getMinerData(),
        numistaRpc.getDaemonInfoRaw()
      ]);
      if (!minerData) throw new Error('The daemon does not expose get_miner_data');
      nativeGeneratedAtomic = String(
        minerData?.already_generated_coins ??
        minerData?.miner_data?.already_generated_coins ??
        '0'
      );
      nativeGeneratedNum = Number(atomicUnitsToDecimal(nativeGeneratedAtomic));
      height = Number(daemonInfo?.height ?? minerData?.height ?? (height || 0));
      nativeGeneratedError = null;
    } catch (err) {
      nativeGeneratedNum = null;
      nativeGeneratedAtomic = null;
      nativeGeneratedError = 'Could not read cumulative native supply from the daemon';
    }

    let walletBalance;
    try {
      walletBalance = await numistaRpc.getWalletBalance(0);
    } catch (err) {
      nativeTreasury.error = `Native treasury wallet balance is unavailable: ${err.message}`;
    }
    const balanceNum = Number(walletBalance?.balance);
    const unlockedBalanceNum = Number(walletBalance?.unlockedBalance);
    if (walletBalance?.source === 'wallet_rpc_live' &&
        Number.isFinite(balanceNum) && Number.isFinite(unlockedBalanceNum)) {
      nativeTreasury = {
        available: true,
        balanceNum,
        unlockedBalanceNum,
        balanceGbp: +(balanceNum * launchRate).toFixed(2),
        unlockedBalanceGbp: +(unlockedBalanceNum * launchRate).toFixed(2),
        error: null
      };
    } else {
      nativeTreasury.error = walletBalance?.error || nativeTreasury.error ||
        'Native treasury wallet balance is unavailable';
    }
  }

  const plots = gameStore.getAllPlots();
  let basePriceNum = 0;
  let askingOrBasePriceNum = 0;
  let listedPlotCount = 0;
  for (const plot of plots) {
    const configuredPrice = Number(plot.price);
    const basePrice = Number.isFinite(configuredPrice) && configuredPrice >= 0
      ? configuredPrice
      : CONFIG.ECONOMY.PLOT_CLAIM_PRICE_NUM;
    const askingPrice = Number(plot.marketListing?.priceNum);
    const hasAskingPrice = Number.isFinite(askingPrice) && askingPrice > 0;
    basePriceNum += basePrice;
    askingOrBasePriceNum += hasAskingPrice ? askingPrice : basePrice;
    if (hasAskingPrice) listedPlotCount += 1;
  }
  basePriceNum = Number(basePriceNum.toFixed(4));
  askingOrBasePriceNum = Number(askingOrBasePriceNum.toFixed(4));

  res.json({
    network: capabilities.mode === 'simulate'
      ? 'simulated'
      : capabilities.node?.nettype || CONFIG.NUMISTA.NETTYPE,
    chainMode: capabilities.mode,
    chainReady: capabilities.mode === 'live' && capabilities.ready,
    chainReason: capabilities.reason || null,
    height,
    asOf: new Date().toISOString(),
    launchReferenceGbpPerNum: launchRate.toFixed(2),
    inGameSupply: {
      totalNum: ledger.totalInGame,
      minedNum: ledger.minedInGame,
      launchReferenceGbp: +(ledger.totalInGame * launchRate).toFixed(2),
      accountCount: ledger.accountCount,
      transactionCount: ledger.transactionCount
    },
    nativeSupply: {
      generatedNum: nativeGeneratedNum,
      generatedAtomic: nativeGeneratedAtomic,
      kind: 'cumulative_generated',
      error: nativeGeneratedError,
      launchReferenceGbp: nativeGeneratedNum == null
        ? null
        : +(nativeGeneratedNum * launchRate).toFixed(2),
      available: nativeGeneratedNum != null
    },
    nativeTreasury,
    plotValuation: {
      plotCount: plots.length,
      listedPlotCount,
      basePriceNum,
      basePriceGbp: +(basePriceNum * launchRate).toFixed(2),
      askingOrBasePriceNum,
      askingOrBasePriceGbp: +(askingOrBasePriceNum * launchRate).toFixed(2)
    },
    purchases: {
      paidOrderCount: purchases.paidOrderCount,
      orderCount: purchases.orderCount,
      numPurchased: purchases.numPurchased,
      gbpPaid: +purchases.gbpPaid.toFixed(2)
    }
  });
});

app.get('/api/network', async (req, res) => {
  try {
    const capabilities = await chainAdapter.capabilities();
    const net = capabilities.mode === 'simulate'
      ? { height: capabilities.chainHeight, online: true, mode: 'simulated', nettype: 'simulated', syncStatus: null }
      : await numistaRpc.getNetworkInfo();
    const treasuryBal = CONFIG.CHAIN.TREASURY_USERNAME
      ? chainLedger.getBalance(CONFIG.CHAIN.TREASURY_USERNAME)
      : null;
    let crownEstateFund = treasuryBal ? {
      available: true,
      balance: treasuryBal.available,
      unlockedBalance: treasuryBal.available,
      pendingBalance: treasuryBal.pending,
      source: 'chain_ledger'
    } : { available: false, error: 'Treasury username is not configured' };
    if (treasuryBal) {
      try {
        const watchOnly = await numistaRpc.getCrownEstateFundBalance();
        crownEstateFund = {
          available: true,
          balance: +(Number(watchOnly.balance || 0) + treasuryBal.available).toFixed(6),
          unlockedBalance: +(Number(watchOnly.unlockedBalance || 0) + treasuryBal.available).toFixed(6),
          pendingBalance: +(Number(watchOnly.pendingBalance || 0) + treasuryBal.pending).toFixed(6),
          source: 'combined'
        };
      } catch { /* use configured treasury chainLedger balance */ }
    }
    if (capabilities.mode !== 'simulate' && !net.height && capabilities.chainHeight) {
      net.height = capabilities.chainHeight;
    }
    res.json({
      network: net,
      crownEstateFund,
      chain: capabilities,
      config: {
        ticker: CONFIG.NUMISTA.TICKER,
        name: CONFIG.NUMISTA.NAME,
        crownEstateBlockReward: CONFIG.ECONOMY.TREASURY_BLOCK_REWARD_NUM,
        claimPrice: CONFIG.ECONOMY.PLOT_CLAIM_PRICE_NUM,
        taxRate: CONFIG.ECONOMY.TAX_RATE_TOWN_HALL,
        confirmationsRequired: CONFIG.CHAIN.CONFIRMATIONS
      }
    });
  } catch (err) {
    res.status(503).json({ error: `Network status unavailable: ${err.message}` });
  }
});

}
