import crypto from 'crypto';
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { CONFIG } from './config.js';
import { gameStore } from './data/store.js';
import { numistaRpc } from './numista/rpc.js';
import { userManager } from './data/users.js';
import { startBuiltInStratumServer } from './mining/stratumServer.js';
import { GpuStratumPool } from './mining/gpuStratum.js';
import { stripeOnramp } from './payment/stripeOnramp.js';
import { chainAdapter } from './numista/chainAdapter.js';
import { mintQueue } from './numista/mintQueue.js';
import { chainLedger } from './data/chainLedger.js';
import { ChainActivityScanner } from './numista/chainActivityScanner.js';
import { NUM_ASSET_ID, CURRENCY_ASSET_TYPE, toUnits } from './data/deedRegistry.js';
import { installAsyncRouteErrorHandling } from './asyncRouteErrors.js';
import { tryAcquireNativeCreditLock } from './payment/nativeCreditLock.js';
import {
  claimNativeCreditTransactions,
  releaseNativeCreditTransactions
} from './payment/nativeCreditIdempotency.js';

import { registerAuthRoutes } from './routes/authRoutes.js';
import { registerAccountPlotRoutes } from './routes/accountPlotRoutes.js';
import { registerWalletRoutes } from './routes/walletRoutes.js';
import { registerOverviewRoutes } from './routes/overviewRoutes.js';
import { registerPlotArmyRoutes } from './routes/plotArmyRoutes.js';
import { registerChainAssetRoutes } from './routes/chainAssetRoutes.js';
import { registerEconomyRoutes } from './routes/economyRoutes.js';
import { registerMiningRoutes } from './routes/miningRoutes.js';
import { registerExplorerRoutes } from './routes/explorerRoutes.js';
import { registerOnrampRoutes } from './routes/onrampRoutes.js';
import { registerDevRoutes } from './routes/devRoutes.js';
import { registerNetworkRoutes } from './routes/networkRoutes.js';
import { registerDiplomacyRoutes } from './routes/diplomacyRoutes.js';
import { registerL2LayerGuard, registerL2ProxyRoutes } from './l2-adapter/routes.js';
import { L2Client } from './l2-adapter/client.js';
import { L2GameplayAdapter } from './l2-adapter/gameplay.js';
import { scanAndCreditNativeDeposits } from './routes/walletRoutes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const l2Client = new L2Client();
const l2Gameplay = new L2GameplayAdapter({ client: l2Client, isAdmin: username => userManager.isAdmin(username) });
installAsyncRouteErrorHandling(app);

app.use(cors());

app.post('/api/onramp/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  let event;
  try {
    event = stripeOnramp.verifyWebhook(req.body, req.headers['stripe-signature']);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  try {
    const result = await stripeOnramp.handleEvent(event, { gameStore, numistaRpc, mintQueue });
    res.json(result);
  } catch (err) {
    console.error(`[onramp] Webhook ${event.id} failed: ${err.message}`);
    res.status(500).json({ error: 'Payment event could not be processed; Stripe may retry it' });
  }
});

app.use(express.json());
registerL2LayerGuard(app, { requireSessionUser, client: l2Client, gameplay: l2Gameplay });

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function requestUser(req) {
  return String(
    req.body?.username || req.query?.username || req.headers['x-numista-user'] || ''
  ).trim().toLowerCase();
}

function requireUser(req, res) {
  return requireSessionUser(req, res);
}

function requireSessionUser(req, res) {
  const token = String(req.headers.authorization || '')
    .replace(/^Bearer\s+/i, '');

  const user = userManager.verifyToken(token);

  if (!user) {
    res.status(401).json({ error: 'Valid sign-in required' });
    return null;
  }

  const requestedUsername = requestUser(req);
  if (requestedUsername && requestedUsername !== user.username) {
    res.status(403).json({ error: "Cannot access another account's receive address" });
    return null;
  }

  return user.username;
}

/** Admin gate for raw node/wallet proxies and sensitive telemetry. */
function requireAdmin(req, res) {
  const username = requireSessionUser(req, res);
  if (!username) return null;
  if (!userManager.isAdmin(username)) {
    res.status(403).json({ error: 'Administrator access required' });
    return null;
  }
  return username;
}

function walletView(username) {
  if (!username) {
    return { balance: 0, unlockedBalance: 0, pendingBalance: 0, lockedBalance: 0 };
  }
  const balance = chainLedger.getBalance(username);
  return {
    balance: balance.available,
    unlockedBalance: balance.available,
    pendingBalance: balance.pending,
    lockedBalance: balance.locked,
    totalBalance: balance.total
  };
}

function atomicUnitsToDecimal(value, decimals = 12) {
  const raw = String(value == null ? '0' : value);
  const negative = raw.startsWith('-');
  const digits = (negative ? raw.slice(1) : raw).replace(/[^0-9]/g, '') || '0';
  const padded = digits.padStart(decimals + 1, '0');
  const whole = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/, '');
  return (negative ? '-' : '') + whole + (fraction ? '.' + fraction : '');
}

function assetUnitsToNum(value) {
  const digits = String(value == null ? '0' : value).replace(/[^0-9]/g, '') || '0';
  const unitsPerNum = CONFIG.CHAIN.UNITS_PER_NUM;
  if (!unitsPerNum) return '0';
  const scaled = BigInt(digits);
  const base = BigInt(unitsPerNum);
  const whole = scaled / base;
  const remainder = scaled % base;
  if (remainder === 0n) return String(whole);
  const fraction = (remainder * 1000000n / base).toString().padStart(6, '0').replace(/0+$/, '');
  return `${whole}.${fraction}`;
}

const receiveAddressJobs = new Map();
const gpuPool = new GpuStratumPool({
  resolveWorker: identifier => userManager.getUser(identifier) || userManager.findByAddress(identifier),
  onBlockFound: ({ username, receiveAddress, ...block }) =>
    gameStore.mintGpuCrownCoin({ username, receiveAddress, block })
});

async function getOrCreateReceiveAddress(username) {
  const user = userManager.getUser(username);

  if (!user) {
    throw new Error(`User not found: ${username}`);
  }

  if (user.receiveAddress) {
    return user.receiveAddress;
  }

  if (!receiveAddressJobs.has(username)) {
    const job = numistaRpc
      .createAccount(`Worldtycoon @${username}`, userManager.getUser(username)?.password || '')
      .then(result => {
        return userManager.setReceiveAddress(username, { accountIndex: result.accountIndex, addressIndex: 0, address: result.address });
      })
      .catch(err => {
        console.error('Address creation failed:', err);
        throw err;
      })
      .finally(() => {
        receiveAddressJobs.delete(username);
      });

    receiveAddressJobs.set(username, job);
  }

  return receiveAddressJobs.get(username);
}


// ----------------------------------------------------
// AUTHENTICATION API
// ----------------------------------------------------

registerAuthRoutes(app, { requireSessionUser, getOrCreateReceiveAddress, walletView });

// ----------------------------------------------------
// PLOTS & BUILDINGS API (Worldtycoon UK Registry)
// ----------------------------------------------------

// Compact public representation: owner is always a username, never a wallet address.
const toPublicPlot = (plot) => ({
  id: plot.id,
  name: plot.name,
  label: plot.label,
  region: plot.region,
  coords: plot.coords,
  bounds: plot.bounds,
  row: plot.row,
  col: plot.col,
  isLandmark: !!plot.isLandmark,
  isCastle: !!plot.isCastle,
  garrison: Number(plot.garrison) || 0,
  health: Number(plot.health ?? (plot.isCastle ? 1000 : 100)),
  maxHealth: Number(plot.maxHealth ?? (plot.isCastle ? 1000 : 100)),
  fortificationLevel: Number(plot.fortificationLevel || 0),
  siege: plot.siege || null,
  castleOwner: plot.castleOwner || null,
  controller: plot.controller || plot.castleOwner || null,
  isClaimed: !!plot.isClaimed,
  owner: plot.owner ? (plot.owner.startsWith('@') ? plot.owner : `@${plot.owner}`) : null,
  ownerGuild: plot.owner ? gameStore.getGuildBadge(plot.owner) : null,
  rarity: plot.rarity,
  rarityKey: plot.rarityKey,
  rarityName: plot.rarityName,
  price: plot.price,
  building: plot.building ? { ...plot.building } : null,
  stockpile: { ...(plot.stockpile || {}) },
  marketListing: plot.marketListing ? { ...plot.marketListing } : null,
  marketSalePending: !!plot.marketSaleJobId,
  resourceDeposits: { ...(plot.resourceDeposits || {}) },
  structures: (plot.structures || []).map(structure => ({ ...structure })),
  pendingJobId: plot.pendingJobId || null,
  assetId: plot.assetId || null,
  nftState: plot.nftState ? {
    stage: plot.nftState.stage,
    assetId: plot.nftState.assetId || plot.assetId || null,
    metadataHash: plot.nftState.metadataHash || null,
    txHash: plot.nftState.txHash || null,
    blockHeight: plot.nftState.blockHeight || null,
    confirmations: plot.nftState.confirmations || 0,
    jobId: plot.nftState.jobId || null
  } : null
});

registerAccountPlotRoutes(app, { requireSessionUser, toPublicPlot, walletView });

registerPlotArmyRoutes(app, { requireSessionUser, toPublicPlot });
registerDiplomacyRoutes(app, { requireSessionUser });
registerChainAssetRoutes(app, { requireSessionUser });
registerEconomyRoutes(app, { requireSessionUser, toPublicPlot, walletView });
registerMiningRoutes(app, { getOrCreateReceiveAddress, requireUser, gpuPool });
registerExplorerRoutes(app, { chainActivity: gameStore.chainActivity });
registerOnrampRoutes(app, { requireSessionUser });
registerDevRoutes(app, { requireAdmin });
registerNetworkRoutes(app, { requireAdmin });
registerWalletRoutes(app, { requireSessionUser, requireUser, getOrCreateReceiveAddress, walletView, atomicUnitsToDecimal, assetUnitsToNum });

registerOverviewRoutes(app, { requireAdmin, atomicUnitsToDecimal });
registerL2ProxyRoutes(app, { requireSessionUser, client: l2Client, gameplay: l2Gameplay });

app.use('/api', (err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number(err.status || err.statusCode);
  const isClientError = Number.isInteger(status) && status >= 400 && status < 500;
  const message = err.type === 'entity.parse.failed'
    ? 'Request body must be valid JSON'
    : isClientError
      ? err.message
      : 'Internal API error';
  if (!isClientError) console.error('[api] Unhandled request error:', err);
  res.status(isClientError ? status : 500).json({ error: message });
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API route not found' });
});

// Serve frontend static files from dist
const distPath = path.resolve(__dirname, '../dist');
const publicPath = path.resolve(__dirname, '../public');
app.use('/assets', express.static(path.join(publicPath, 'assets'), {
  etag: true,
  maxAge: '1h'
}));
app.use(express.static(distPath));

app.use('/assets', (req, res) => {
  res.status(404).send('Asset not found');
});

app.get('*', (req, res) => {
  res.sendFile(path.join(distPath, 'index.html'));
});

/* ------------------------------------------------------------------ */
/* Boot                                                               */
/* ------------------------------------------------------------------ */

async function boot() {
  const capabilities = await chainAdapter.init();
  mintQueue.configure({ adapter: chainAdapter });
  chainLedger.configure({ adapter: chainAdapter });
  await chainLedger.bootstrap();
  mintQueue.start();
  gameStore.recoverPendingCrownCoinJobs();
  await gameStore.recoverAtomicSwaps();
  if (gameStore.chainActivity && capabilities.mode === 'live') {
    new ChainActivityScanner({
      activityStore: gameStore.chainActivity,
      rpc: numistaRpc,
      userManager,
      onConfirmedDeposit: scanAndCreditNativeDeposits,
      confirmationCount: CONFIG.CHAIN.CONFIRMATIONS
    }).start();
  } else if (!gameStore.chainActivity) {
    console.warn('[chain-activity] SQLite is unavailable; block and transfer scanning is disabled');
  }

  // The game store owns the job handlers: it restores plot/deed state and
  // settles the chain ledger. Wrap them so user records are persisted too,
  // instead of replacing them with a second, incomplete handler set.
  mintQueue.setHandlers({
    onConfirmed: job => {
      try {
        gameStore._onJobConfirmed(job);
      } finally {
        userManager.save();
      }
    },
    onReverted: job => {
      try {
        gameStore._onJobReverted(job);
      } finally {
        userManager.save();
      }
    }
  });

  // Rebuild any claimed deeds that were minted before this process started.
  gameStore.reconcileChainDeeds({ force: true }).catch(err => {
    console.warn('[store] Initial deed reconcile failed:', err.message);
  });

  if (process.env.NUMISTA_DISABLE_STRATUM !== '1') startBuiltInStratumServer();
  if (CONFIG.GPU_STRATUM.ENABLED) gpuPool.start();

  // Load the custodial wallet up front so subaddress and asset operations do
  // not each pay the "No wallet file" retry cost.
  numistaRpc.ensureWalletOpen()
    .then(async result => {
      console.log(`[wallet-rpc] custodial wallet ready: ${result.filename}`);
      const accts = await numistaRpc._walletRpc('get_accounts', {}).catch(() => null);
      for (const a of (accts?.subaddress_accounts || []).sort((x,y) => x.account_index - y.account_index)) {
        if (a.account_index > 0 && a.label && a.label.includes('@')) {
          const uname = a.label.slice(a.label.indexOf('@') + 1).trim().toLowerCase();
          if (uname && !userManager.users.has(uname)) {
            // Derive the same genesis secret for existing wallet accounts found on boot
            const genesisHash = crypto.createHmac('sha256', String(CONFIG.CHAIN.ISSUER_PUBLIC_KEY || 'numista'))
              .update('genesis-anchor:' + uname + ':' + a.base_address)
              .digest('hex');
            const derivedSecret = numistaRpc.deriveTxSecret(genesisHash, uname);
            userManager.register({ username: uname, password: derivedSecret });
            const user = userManager.getUser(uname);
            if (user && !user.identityReceipt) {
              user.identityReceipt = {
                address: a.base_address,
                username: uname,
                secretPassword: derivedSecret,
                txHash: null,
                blockHeight: null
              };
              userManager.save();
            }
          }
          if (uname && !userManager.getUser(uname)?.receiveAddress) {
            userManager.setReceiveAddress(uname, { address: a.base_address, accountIndex: a.account_index, addressIndex: 0 });
          }
        }
      }
    })
    .catch(err => console.warn(`[wallet-rpc] custodial wallet not ready: ${err.message}`));

  console.log(`[chain] mode=${capabilities.mode} ready=${capabilities.ready} :: ${capabilities.reason}`);

  app.get('/randomx.js', (req, res) => res.type('application/javascript').sendFile(path.resolve('public/randomx.js')));
  app.get('/randomx.wasm', (req, res) => res.type('application/wasm').sendFile(path.resolve('public/randomx.wasm')));
  let nativeConversionReconcileRunning = false;
  async function reconcilePlayerNativeConversions() {
    if (nativeConversionReconcileRunning) return;
    nativeConversionReconcileRunning = true;
    try {
      const allAccts = await numistaRpc._walletRpc('get_accounts', {}).catch(() => null);
      const subAccts = (allAccts?.subaddress_accounts || []).filter(a => a.account_index > 0);
      if (!subAccts.length) return;
      const fee = +(Number(CONFIG.ECONOMY.TRANSFER_NETWORK_FEE_NUM) || 0.05).toFixed(4);
      const vault = await numistaRpc.getWalletAddress(0, 0).catch(() => null);
      const vaultAddress = vault?.address || null;

      for (const acct of subAccts) {
        const atIdx = String(acct.label || '').indexOf('@');
        const hashIdx = String(acct.label || '').lastIndexOf('#');
        const uname = atIdx !== -1
          ? acct.label.slice(atIdx + 1, hashIdx !== -1 ? hashIdx : undefined).trim().toLowerCase() || `unknown_${acct.account_index}`
          : `unknown_${acct.account_index}`;
        const release = tryAcquireNativeCreditLock(uname);
        if (!release) continue;

        try {
          const outRes = await numistaRpc._walletRpc('get_transfers', {
            out: true,
            pending: true,
            pool: true,
            account_index: acct.account_index
          }).catch(() => null);
          const txs = [
            ...(outRes?.out || []),
            ...(outRes?.pending || []),
            ...(outRes?.pool || [])
          ].filter(t => !t.locked && Number(t.confirmations || 0) >= 1);

          const eligibleTransfers = [];
          for (const tx of txs) {
            if (vaultAddress && Array.isArray(tx.destinations) && tx.destinations.length &&
              !tx.destinations.some(destination => destination.address === vaultAddress)) continue;
            const net = +((Number(tx.amount || 0) / 1e12) - fee).toFixed(4);
            const txHash = String(tx.txid || tx.tx_hash || '').toLowerCase();
            if (net >= 0.1 && /^[a-f0-9]{64}$/.test(txHash)) {
              eligibleTransfers.push({ txHash, net });
            }
          }
          const expectedTotal = +eligibleTransfers.reduce((sum, transfer) => sum + transfer.net, 0).toFixed(4);

          const onChainUnits = await chainAdapter.getAssetBalance(NUM_ASSET_ID, uname).catch(() => 0);
          const onChainNum = +(Number(onChainUnits || 0) / Number(CONFIG.CHAIN.UNITS_PER_NUM || 1000)).toFixed(4);
          const delta = +(expectedTotal - onChainNum).toFixed(4);
          const acc = chainLedger.ensure(uname);
          acc.chainSettled = onChainNum;

          if (delta <= 0.0001) {
            if (acc.pending > 0) {
              acc.pending = 0;
              chainLedger.syncWallet(uname);
            }
            continue;
          }

          const activeCredit = mintQueue.jobs.some(job =>
            job.username === uname && ['deposit', 'currency_mint'].includes(job.type)
          );
          const alreadyQueued = activeCredit || mintQueue.history.some(job =>
            job.type === 'currency_mint' &&
            job.username === uname &&
            Number(job.snapshot?.targetTotal || 0) >= expectedTotal
          );
          if (delta < 0.1 || alreadyQueued) continue;

          const claimedHashes = claimNativeCreditTransactions(
            gameStore.gameDb,
            uname,
            acct.account_index,
            eligibleTransfers.map(transfer => transfer.txHash)
          );
          const claimedSet = new Set(claimedHashes);
          const newlyCreditable = +eligibleTransfers
            .filter(transfer => claimedSet.has(transfer.txHash))
            .reduce((sum, transfer) => sum + transfer.net, 0)
            .toFixed(4);
          const creditAmount = +Math.min(delta, newlyCreditable).toFixed(4);
          if (creditAmount < 0.1) {
            releaseNativeCreditTransactions(gameStore.gameDb, acct.account_index, claimedHashes);
            continue;
          }

          const steps = [];
          const reg = await chainAdapter.getUsernameKey(uname).catch(() => null);
          if (!reg) {
            steps.push({
              key: 'register_user',
              label: `Register @${uname}`,
              operation: { kind: 'register_username', accountIndex: 0, username: uname, key: CONFIG.CHAIN.ISSUER_PUBLIC_KEY }
            });
          }
          steps.push({
            key: 'mint',
            label: `Mint ${creditAmount} in-game NUM to @${uname}`,
            operation: { kind: 'mint', accountIndex: 0, assetId: NUM_ASSET_ID, assetType: CURRENCY_ASSET_TYPE, recipient: uname, amountUnits: toUnits(creditAmount) }
          });

          chainLedger.addPending(uname, creditAmount);
          try {
            const job = mintQueue.enqueue({
              type: 'currency_mint',
              username: uname,
              snapshot: { amount: creditAmount, targetTotal: +(onChainNum + creditAmount).toFixed(4), nativeTxHashes: claimedHashes },
              idempotencyKey: `native-credit-${uname}-${claimedHashes.sort().join('-')}`,
              steps
            });
            mintQueue._saveNow();
          } catch (err) {
            chainLedger.dropPending(uname, creditAmount);
            releaseNativeCreditTransactions(gameStore.gameDb, acct.account_index, claimedHashes);
            throw err;
          }
        } finally {
          release();
        }
      }
    } catch (err) {
      console.warn('[reconcile]', err.message);
    } finally {
      nativeConversionReconcileRunning = false;
    }
  }
  setTimeout(reconcilePlayerNativeConversions, 5000);
  const nativeReconcileTimer = setInterval(reconcilePlayerNativeConversions, CONFIG.CHAIN.RECONCILE_MS);
  if (nativeReconcileTimer.unref) nativeReconcileTimer.unref();
  const onListening = () => {
    console.log(`[Worldtycoon] Server active on http://localhost:${CONFIG.PORT}`);
  };
  if (process.env.WORLD_TYCOON_DESKTOP === '1') {
    app.listen(CONFIG.PORT, '127.0.0.1', onListening);
  } else {
    app.listen(CONFIG.PORT, onListening);
  }
}

boot().catch(err => {
  console.error('[boot] Fatal:', err);
  process.exit(1);
});
