import { CONFIG } from '../config.js';
import { addressProblem } from '../../src/utils/numistaAddress.js';
import { gameStore } from '../data/store.js';
import { userManager } from '../data/users.js';
import { chainLedger } from '../data/chainLedger.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { numistaRpc } from '../numista/rpc.js';
import { mintQueue } from '../numista/mintQueue.js';
import { NUM_ASSET_ID, CURRENCY_ASSET_TYPE, CURRENCY_SCHEMA, toUnits, metadataHash } from '../data/deedRegistry.js';
import { tryAcquireNativeCreditLock } from '../payment/nativeCreditLock.js';
import { stripeOnramp } from '../payment/stripeOnramp.js';
import {
  claimNativeCreditTransactions,
  findUnclaimedNativeCreditTransactions,
  releaseNativeCreditTransactions
} from '../payment/nativeCreditIdempotency.js';

let nativeDepositScannerHandler = null;

function stripeActivityStatus(status) {
  if (status === 'fulfilled') return 'completed';
  if (status === 'expired') return 'expired';
  if (status === 'manual_review' || status === 'checkout_failed') return 'failed';
  return 'pending';
}

export async function scanAndCreditNativeDeposits(params) {
  if (!nativeDepositScannerHandler) throw new Error('Native deposit scanner is not initialized');
  return nativeDepositScannerHandler(params);
}

export function registerWalletRoutes(app, { requireSessionUser, requireUser, getOrCreateReceiveAddress, walletView, atomicUnitsToDecimal, assetUnitsToNum }) {
app.get('/api/wallet', async (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;
  await reconcileNativeWithdrawals(username);
  const user = userManager.getUser(username);

  if (user) {
    const balance = chainLedger.getBalance(username);
    return res.json({
      username,
      ...balance,
      balance: balance.available,
      unlockedBalance: balance.available,
      pendingBalance: balance.pending,
      lockedBalance: balance.locked,
      totalBalance: balance.total,
      recentTransfers: chainLedger.listFor(username, 50),
      isLiveDaemonConnected: numistaRpc.isDaemonOnline,
      daemonHeight: numistaRpc.syncStatus.height,
      chainMode: chainAdapter.mode
    });
  }

  res.status(404).json({ error: 'User not found' });
});

app.get('/api/wallet/activity', (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;

  try {
    const activities = [];
    for (const order of stripeOnramp.listOrdersForUser(username)) {
      activities.push({
        id: `stripe:${order.id}`,
        source: 'Stripe top-up',
        status: stripeActivityStatus(order.status),
        sourceStatus: order.status,
        amount: Number(order.numAmount) || 0,
        description: order.destination === 'native_wallet' ? 'Stripe purchase to native wallet' : 'Stripe game-balance top-up',
        createdAt: order.createdAt,
        txHash: order.txHash || null
      });
    }

    const activityStore = gameStore.chainActivity;
    if (activityStore?.db) {
      for (const transaction of activityStore.listTransactionsForUser(username)) {
        activities.push({
          id: `native:${transaction.txid}`,
          source: 'Native deposit',
          status: transaction.status === 'credited' ? 'completed'
            : transaction.status === 'failed' ? 'failed' : 'pending',
          sourceStatus: transaction.status,
          amount: Number(atomicUnitsToDecimal(transaction.amount_atomic)) || 0,
          description: transaction.status === 'credited'
            ? 'Native NUM deposit credited'
            : 'Native NUM deposit awaiting game-balance credit',
          createdAt: transaction.created_at,
          txHash: transaction.txid
        });
      }

      for (const swap of activityStore.listAtomicSwapsForUser(username)) {
        const label = [swap.payload?.category, swap.payload?.assetRef].filter(Boolean).join(': ');
        activities.push({
          id: `swap:${swap.swap_id}`,
          source: 'Atomic swap',
          status: swap.state,
          sourceStatus: swap.state,
          amount: swap.amount_atomic == null ? null : Number(atomicUnitsToDecimal(swap.amount_atomic)),
          description: label ? `Swap · ${label}` : `Swap · ${swap.asset_key}`,
          createdAt: swap.created_at,
          updatedAt: swap.updated_at,
          expiresAt: swap.expires_at
        });
      }
    }

    if (gameStore.gameDb) {
      const reservations = gameStore.gameDb.prepare(
        `SELECT job_id, from_username, to_username, amount, status, created_at, updated_at
         FROM wallet_transfer_reservations
         WHERE lower(from_username) = ? OR lower(to_username) = ?
         ORDER BY updated_at DESC LIMIT 100`
      ).all(username, username);
      for (const reservation of reservations) {
        const sent = reservation.from_username.toLowerCase() === username;
        activities.push({
          id: `transfer:${reservation.job_id}`,
          source: 'In-game transfer',
          status: reservation.status === 'reserved' ? 'locked'
            : reservation.status === 'completed' ? 'completed' : 'refunded',
          sourceStatus: reservation.status,
          amount: (sent ? -1 : 1) * Number(reservation.amount),
          description: sent
            ? `Transfer to @${reservation.to_username}`
            : `Transfer from @${reservation.from_username}`,
          createdAt: reservation.created_at,
          updatedAt: reservation.updated_at
        });
      }
    }

    activities.sort((a, b) =>
      Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0)
    );
    res.json({ activities: activities.slice(0, 100) });
  } catch (err) {
    console.error(`[wallet] Could not load activity for @${username}: ${err.message}`);
    res.status(503).json({ error: 'Wallet activity is temporarily unavailable' });
  }
});


app.post('/api/wallet/withdraw', async (req, res) => {
  try {
    const username = requireUser(req, res);
    if (!username) return;
    const toAddress = String(req.body?.toAddress || '').trim();
    const requestedAmount = Number(req.body?.amount);
    if (!Number.isFinite(requestedAmount)) {
      return res.status(400).json({ error: 'Enter a valid withdrawal amount' });
    }
    const grossAmount = +requestedAmount.toFixed(4);
    const fee = +(Number(CONFIG.ECONOMY.TRANSFER_NETWORK_FEE_NUM) || 0.05).toFixed(4);

    const addressIssue = addressProblem(toAddress);
    if (addressIssue) return res.status(400).json({ error: addressIssue });
    if (!(grossAmount > 0)) return res.status(400).json({ error: 'Withdrawal amount must be greater than zero' });
    if (grossAmount < 0.2) return res.status(400).json({ error: 'Minimum withdrawal is 0.2000 NUM' });

    const bal = chainLedger.getBalance(username);
    if (bal.available < grossAmount) {
      return res.status(400).json({ error: 'Insufficient available NUM balance' });
    }

    const valid = await numistaRpc.validateAddress(toAddress);
    if (!valid?.valid) {
      return res.status(400).json({ error: 'Invalid Numista wallet address' });
    }

    const netNative = +(grossAmount - fee).toFixed(4);
    const vaultBal = await numistaRpc.getWalletBalance(0);
    if (vaultBal.source === 'unavailable') {
      return res.status(503).json({ error: vaultBal.error || 'Custodial vault native wallet is unavailable' });
    }
    if (Number(vaultBal.unlockedBalance || 0) < netNative + 0.01) {
      return res.status(400).json({ error: 'Custodial vault native balance is currently maturing; try again in a few blocks' });
    }

    // Reserve synchronously after the last preflight await, before broadcasting.
    chainLedger.lock(username, grossAmount);
    let payout;
    try {
      payout = await numistaRpc.sendTransfer({ toAddress, amountNum: netNative, accountIndex: 0 });
    } catch (err) {
      if (err.broadcastStatus === 'rejected') {
        chainLedger.unlock(username, grossAmount);
      }
      if (err.broadcastStatus !== 'rejected') {
        return res.status(503).json({
          error: `Withdrawal broadcast status is unknown; ${grossAmount} NUM remains reserved. Check transaction status before retrying.`
        });
      }
      throw err;
    }
    if (!payout?.txHash) {
      return res.status(503).json({
        error: `Withdrawal broadcast status is unknown; ${grossAmount} NUM remains reserved. Check transaction status before retrying.`
      });
    }

    chainLedger.settleSpend(username, grossAmount);
    chainLedger.receiveChain(CONFIG.CHAIN.TREASURY_USERNAME, grossAmount);
    chainLedger.recordChainMove({
      username,
      amount: -grossAmount,
      description: `Withdraw ${netNative} native NUM (${fee} NUM fee) to ${toAddress.slice(0, 10)}...`,
      txHash: payout.txHash,
      type: 'native_withdrawal',
      status: 'pending',
      assetId: NUM_ASSET_ID
    });
    chainLedger.recordChainMove({
      username: CONFIG.CHAIN.TREASURY_USERNAME,
      amount: grossAmount,
      description: `Withdrawal redemption + ${fee} NUM fee from @${username}`,
      txHash: payout.txHash,
      type: 'native_withdrawal',
      status: 'pending',
      assetId: NUM_ASSET_ID
    });

    res.json({
      success: true,
      grossAmount,
      fee,
      netNative,
      status: 'pending',
      txHash: payout.txHash,
      tx_hash: payout.txHash,
      wallet: walletView(username)
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * Stateless native-deposit credit.
 *
 * Confirmed native deposits are detected from wallet history. The native coin
 * is swept to the vault, then the existing deposit job mints the equivalent
 * in-game NUM. No local "already credited" file is needed: the difference
 * between confirmed incoming and all outgoing native transfers is the
 * uncredited amount, and the sweep itself becomes an outgoing transfer.
 */
async function autoCreditNativeDeposits(username, receiveAddress, receiveInfo) {
  if (chainAdapter.mode !== 'live') return null;
  const release = tryAcquireNativeCreditLock(username);
  if (!release) return null;
  try {
    return await autoCreditNativeDepositsLocked(username, receiveAddress, receiveInfo);
  } finally {
    release();
  }
}

nativeDepositScannerHandler = async ({ username, accountIndex }) => {
  const user = userManager.getUser(username);
  const receiveAddress = user?.receiveAddress;
  if (!receiveAddress || Number(receiveAddress.accountIndex) !== Number(accountIndex)) return null;
  const receiveInfo = await numistaRpc.getSubaddressReceiveInfo(
    receiveAddress.accountIndex,
    receiveAddress.addressIndex || 0
  );
  return autoCreditNativeDeposits(username, receiveAddress, receiveInfo);
};

async function autoCreditNativeDepositsLocked(username, receiveAddress, receiveInfo) {
  if (mintQueue.jobs.some(job => job.username === username && ['deposit', 'currency_mint'].includes(job.type))) return null;

  const minConf = Number(CONFIG.CHAIN.CONFIRMATIONS) || 10;
  const incoming = (receiveInfo.incomingTransfers || []).filter(
    transfer => transfer.status === 'confirmed' &&
      Number(transfer.confirmations) >= minConf &&
      Number(transfer.amount) > 0 &&
      /^[a-f0-9]{64}$/i.test(String(transfer.txHash || ''))
  );
  if (!incoming.length) return null;

  const totalIncoming = incoming.reduce((sum, transfer) => sum + Number(transfer.amount || 0), 0);
  const outgoingResult = await numistaRpc._walletRpc('get_transfers', {
    out: true,
    pending: true,
    pool: true,
    account_index: receiveAddress.accountIndex
  }).catch(() => null);
  const outgoing = [
    ...(outgoingResult?.out || []),
    ...(outgoingResult?.pending || []),
    ...(outgoingResult?.pool || [])
  ];
  const totalOutgoing = outgoing.reduce((sum, transfer) => sum + Number(transfer.amount || 0), 0) / 1e12;
  const unclaimedHashes = new Set(findUnclaimedNativeCreditTransactions(
    gameStore.gameDb,
    receiveAddress.accountIndex,
    incoming.map(transfer => transfer.txHash)
  ));
  const unclaimedIncoming = incoming.filter(transfer => unclaimedHashes.has(String(transfer.txHash).toLowerCase()));
  if (!unclaimedIncoming.length) return null;
  const unclaimedAmount = unclaimedIncoming.reduce((sum, transfer) => sum + Number(transfer.amount || 0), 0);
  const uncredited = +Math.min(totalIncoming - totalOutgoing, unclaimedAmount).toFixed(4);
  if (!(uncredited > 0)) return null;

  const fee = +(Number(CONFIG.ECONOMY.TRANSFER_NETWORK_FEE_NUM) || 0.05).toFixed(4);
  const gasReserve = 0.02;
  const nativeAmount = +(uncredited - gasReserve).toFixed(4);
  const creditAmount = +(nativeAmount - fee).toFixed(4);
  if (creditAmount < 0.1) return null;
  if (Number(receiveInfo.unlockedBalance || 0) < +(nativeAmount + 0.01).toFixed(4)) return null;

  const claimedDepositHashes = claimNativeCreditTransactions(
    gameStore.gameDb,
    username,
    receiveAddress.accountIndex,
    unclaimedIncoming.map(transfer => transfer.txHash)
  );
  const claimedDepositSet = new Set(claimedDepositHashes);
  const claimedAmount = unclaimedIncoming
    .filter(transfer => claimedDepositSet.has(String(transfer.txHash).toLowerCase()))
    .reduce((sum, transfer) => sum + Number(transfer.amount || 0), 0);
  const claimedNativeAmount = +(Math.min(totalIncoming - totalOutgoing, claimedAmount) - gasReserve).toFixed(4);
  const claimedCreditAmount = +(claimedNativeAmount - fee).toFixed(4);
  if (claimedCreditAmount < 0.1) {
    releaseNativeCreditTransactions(gameStore.gameDb, receiveAddress.accountIndex, claimedDepositHashes);
    return null;
  }
  if (Number(receiveInfo.unlockedBalance || 0) < +(claimedNativeAmount + 0.01).toFixed(4)) {
    releaseNativeCreditTransactions(gameStore.gameDb, receiveAddress.accountIndex, claimedDepositHashes);
    return null;
  }

  return (async () => {
    const balanceBeforeUnits = Number(await chainAdapter.getAssetBalance(NUM_ASSET_ID, username));
    const vaultInfo = await numistaRpc.getWalletAddress(0, 0);
    const nativeTx = await numistaRpc.sendTransfer({
      toAddress: vaultInfo.address,
      amountNum: claimedNativeAmount,
      accountIndex: receiveAddress.accountIndex
    });
    if (!nativeTx.txHash) throw new Error('Native sweep did not return a transaction hash');
    const claimedSweepHashes = claimNativeCreditTransactions(
      gameStore.gameDb,
      username,
      receiveAddress.accountIndex,
      [nativeTx.txHash]
    );
    if (!claimedSweepHashes.length) return null;

    const steps = [];
    const assetExists = await chainAdapter.getAsset(NUM_ASSET_ID);
    if (!assetExists) {
      steps.push({
        key: 'create_currency',
        label: 'Create fungible NUM currency asset',
        operation: {
          kind: 'create_asset',
          accountIndex: 0,
          assetId: NUM_ASSET_ID,
          assetType: CURRENCY_ASSET_TYPE,
          maxSupply: CONFIG.CHAIN.MAX_SUPPLY_UNITS,
          metadataHash: metadataHash(CURRENCY_SCHEMA)
        }
      });
    }
    const existingReg = chainLedger.getUsernameRecord(username) || await chainAdapter.getUsernameKey(username);
    if (!existingReg) {
      steps.push({
        key: 'register_user',
        label: `Register @${username} on-chain`,
        operation: {
          kind: 'register_username',
          accountIndex: 0,
          username,
          key: CONFIG.CHAIN.ISSUER_PUBLIC_KEY
        }
      });
    }
    steps.push({
      key: 'mint',
      label: `Auto-convert ${claimedCreditAmount} native NUM to in-game NUM`,
      operation: {
        kind: 'mint',
        accountIndex: 0,
        assetId: NUM_ASSET_ID,
        assetType: CURRENCY_ASSET_TYPE,
        recipient: username,
        amountUnits: toUnits(claimedCreditAmount)
      }
    });

    chainLedger.addPending(username, claimedCreditAmount);
    try {
      const job = mintQueue.enqueue({
        type: 'deposit',
        username,
        assetId: NUM_ASSET_ID,
        snapshot: {
          amount: claimedCreditAmount,
          balanceBeforeUnits,
          fee,
          nativeTxHash: nativeTx.txHash,
          depositTxHash: nativeTx.txHash,
          depositTxHashes: claimedDepositHashes
        },
        meta: { name: `Auto-convert ${claimedCreditAmount} native NUM to in-game NUM` },
        steps
      });
      mintQueue._saveNow();
      return job;
    } catch (err) {
      chainLedger.dropPending(username, claimedCreditAmount);
      throw err;
    }
  })();
}

async function reconcileNativeWithdrawals(username) {
  const pending = chainLedger.listFor(username, 200)
    .filter(tx => tx.type === 'native_withdrawal' && tx.status === 'pending' && tx.txHash);
  if (!pending.length) return;
  const minConf = Number(CONFIG.CHAIN.CONFIRMATIONS) || 10;
  await Promise.all(pending.map(async tx => {
    try {
      const transfer = await numistaRpc.getTransaction(tx.txHash);
      if (!transfer || Number(transfer.blockHeight) <= 0 ||
          Number(transfer.confirmations) < minConf) return;
      chainLedger.updateTransactionStatus(tx.txHash, 'confirmed', Number(transfer.blockHeight));
    } catch (err) {
      console.warn(`[withdrawal] Could not reconcile ${tx.txHash}: ${err.message}`);
    }
  }));
}

app.post('/api/wallet/convert-to-game', async (req, res) => {
  try {
    const username = requireUser(req, res);
    if (!username) return;
    const amount = +Number(req.body?.amount || 0).toFixed(4);
    const fee = +(Number(CONFIG.ECONOMY.TRANSFER_NETWORK_FEE_NUM) || 0.05).toFixed(4);
    if (!(amount >= 0.1)) return res.status(400).json({ error: 'Minimum conversion is 0.1000 NUM' });

    const recv = await getOrCreateReceiveAddress(username);
    if (!recv || !(recv.accountIndex > 0)) {
      return res.status(400).json({ error: 'Player native account not initialized yet; refresh wallet first' });
    }

    const totalNativeRequired = +(amount + fee).toFixed(4);
    const nativeBal = await numistaRpc.getWalletBalance(recv.accountIndex);
    if (Number(nativeBal.unlockedBalance || 0) < totalNativeRequired + 0.01) {
      return res.status(400).json({
        error: `Insufficient unlocked native NUM in your account (need ${totalNativeRequired} NUM + native gas fee)`
      });
    }

    const balanceBeforeUnits = Number(await chainAdapter.getAssetBalance(NUM_ASSET_ID, username));
    // Send 1:1 backing plus the Worldtycoon conversion fee from the player's native account.
    const vaultInfo = await numistaRpc.getWalletAddress(0, 0);
    const nativeTx = await numistaRpc.sendTransfer({
      toAddress: vaultInfo.address,
      amountNum: totalNativeRequired,
      accountIndex: recv.accountIndex
    });
    if (!nativeTx.txHash) throw new Error('Native conversion did not return a transaction hash');
    const claimedHashes = claimNativeCreditTransactions(
      gameStore.gameDb,
      username,
      recv.accountIndex,
      [nativeTx.txHash]
    );
    if (!claimedHashes.length) {
      return res.status(202).json({
        success: true,
        pending: true,
        amount,
        fee,
        nativeTxHash: nativeTx.txHash,
        wallet: walletView(username)
      });
    }

    // Mint in-game NUM asset tokens with gas paid by player's native account
    const steps = [];
    const assetExists = await chainAdapter.getAsset(NUM_ASSET_ID);
    if (!assetExists) {
      steps.push({
        key: 'create_currency',
        label: 'Create fungible NUM currency asset',
        operation: {
          kind: 'create_asset',
          accountIndex: 0,
          assetId: NUM_ASSET_ID,
          assetType: CURRENCY_ASSET_TYPE,
          maxSupply: CONFIG.CHAIN.MAX_SUPPLY_UNITS,
          metadataHash: metadataHash(CURRENCY_SCHEMA)
        }
      });
    }
    const existingReg = chainLedger.getUsernameRecord(username) || await chainAdapter.getUsernameKey(username);
    if (!existingReg) {

      steps.push({
        key: 'register_user',
        label: `Register @${username} on-chain`,
        operation: {
          kind: 'register_username',
          accountIndex: 0,
          username,
          key: CONFIG.CHAIN.ISSUER_PUBLIC_KEY
        }
      });
    }
    steps.push({
      key: 'mint',
      label: `Convert ${amount} native NUM to in-game NUM (player-paid gas)`,
      operation: {
        kind: 'mint',
        accountIndex: 0,
        assetId: NUM_ASSET_ID,
        assetType: CURRENCY_ASSET_TYPE,
        recipient: username,
        amountUnits: toUnits(amount)
      }
    });

    chainLedger.addPending(username, amount);
    const job = mintQueue.enqueue({
      type: 'deposit',
      username,
      assetId: NUM_ASSET_ID,
      snapshot: { amount, fee, balanceBeforeUnits, nativeTxHash: nativeTx.txHash, depositTxHash: nativeTx.txHash, depositTxHashes: [nativeTx.txHash] },
      meta: { name: `Convert ${amount} native NUM ? In-Game NUM` },
      steps
    });
    mintQueue._saveNow();

    res.json({
      success: true,
      amount,
      fee,
      nativeTxHash: nativeTx.txHash,
      job: mintQueue.publicJob(job),
      wallet: walletView(username)
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/wallet/receive', async (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;

  try {
    const receiveAddress = await getOrCreateReceiveAddress(username);

    const receiveInfo = await numistaRpc.getSubaddressReceiveInfo(
      receiveAddress.accountIndex,
      receiveAddress.addressIndex
    );

    res.json({
      ...receiveAddress,
      ...receiveInfo
    });

    // Keep the receive endpoint responsive; the reconciler persists the
    // detected txids before a later refresh can enqueue them again.
    autoCreditNativeDeposits(username, receiveAddress, receiveInfo)
      .catch(err => console.warn('[deposit] Auto-credit failed:', err.message));

  } catch (err) {
    console.error('RECEIVE ADDRESS ERROR:', err);

    res.status(503).json({
      error: `Receive address unavailable: ${err.message}`
    });
  }
});

app.get('/api/wallet/portfolio', async (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;

  let capabilities;
  try {
    capabilities = await chainAdapter.capabilities();
  } catch (err) {
    return res.status(503).json({
      error: `Numista RPC unavailable: ${err.message}`,
      gameNum: { available: false },
      nativeNum: { available: false },
      nativeSupply: { available: false },
      asOf: new Date().toISOString()
    });
  }
  const height = Number(capabilities.chainHeight || 0);
  const network = capabilities.mode === 'simulate' ? 'simulated' : CONFIG.NUMISTA.NETTYPE;
  const launchRate = Number.isFinite(CONFIG.ECONOMY.LAUNCH_REFERENCE_GBP_PER_NUM)
    ? Math.max(0, CONFIG.ECONOMY.LAUNCH_REFERENCE_GBP_PER_NUM)
    : 0.25;

  try {
    let assetUnits = '0';
    let assetMetadata = null;

    if (capabilities.mode === 'simulate') {
      const units = await chainAdapter.getAssetBalance(NUM_ASSET_ID, username);
      assetUnits = String(units == null ? 0 : units);
    } else if (capabilities.mode === 'live') {
      if (!CONFIG.CHAIN.CURRENCY_ASSET_ID) {
        return res.status(503).json({
          network,
          height,
          username,
          error: 'NUM asset identity is unavailable: NUMISTA_CURRENCY_ASSET_ID is not configured',
          gameNum: { available: false },
          nativeNum: { available: false },
          nativeSupply: { available: false },
          asOf: new Date().toISOString()
        });
      }
      assetUnits = String(await numistaRpc.getAssetBalance(NUM_ASSET_ID, username));
      assetMetadata = await numistaRpc.getAsset(NUM_ASSET_ID);
    } else {
      return res.status(503).json({
        network,
        height,
        username,
        error: 'Numista chain RPC is unavailable',
        gameNum: { available: false },
        nativeNum: { available: false },
        nativeSupply: { available: false },
        asOf: new Date().toISOString()
      });
    }

    const gameNum = assetUnitsToNum(assetUnits);
    let nativeNum = { available: false, error: 'Native wallet RPC is unavailable in simulated mode' };
    let nativeSupply = { available: false, kind: 'not_applicable', error: 'Native issuance is unavailable in simulated mode' };

    if (capabilities.mode === 'live') {
      const receiveAddress = await getOrCreateReceiveAddress(username);
      const receiveInfo = await numistaRpc.getSubaddressReceiveInfo(
        receiveAddress.accountIndex,
        receiveAddress.addressIndex
      );
      const balanceAtomic = String(receiveInfo.balanceAtomic || '0');
      const unlockedAtomic = String(receiveInfo.unlockedAtomic || '0');
      const pendingAtomic = String(receiveInfo.pendingAtomic || '0');

      nativeNum = {
        available: true,
        balanceAtomic,
        unlockedAtomic,
        pendingAtomic,
        num: atomicUnitsToDecimal(balanceAtomic),
        unlockedNum: atomicUnitsToDecimal(unlockedAtomic),
        pendingNum: atomicUnitsToDecimal(pendingAtomic)
      };

      const [daemonInfo, minerData] = await Promise.all([
        numistaRpc.getDaemonInfoRaw(),
        numistaRpc.getMinerData()
      ]);
      const liveHeight = Number(daemonInfo?.height ?? minerData?.height ?? (height || 0));
      if (minerData) {
        const generatedAtomic = String(
          minerData.already_generated_coins ??
          minerData.miner_data?.already_generated_coins ??
          '0'
        );
        nativeSupply = {
          available: true,
          generatedAtomic,
          generatedNum: atomicUnitsToDecimal(generatedAtomic),
          kind: 'cumulative_generated',
          height: liveHeight
        };
      } else {
        nativeSupply = {
          available: false,
          kind: 'cumulative_generated',
          error: 'Native supply is unavailable: daemon does not expose get_miner_data',
          height: liveHeight
        };
      }
      if (liveHeight) return res.json({
        network,
        height: liveHeight,
        username,
        gameNum: {
          available: true,
          assetUnits,
          assetUnitsPerNum: CONFIG.CHAIN.UNITS_PER_NUM,
          num: gameNum,
          assetMetadata: assetMetadata || null
        },
        nativeNum,
        nativeSupply,
        launchReferenceGbpPerNum: launchRate.toFixed(2),
        estimatedReferenceValueGbp: {
          gameNum: (Number(gameNum) * launchRate).toFixed(2),
          nativeNum: (Number(nativeNum.num) * launchRate).toFixed(2)
        },
        asOf: new Date().toISOString()
      });
    }

    return res.json({
      network,
      height,
      username,
      gameNum: {
        available: true,
        assetUnits,
        assetUnitsPerNum: CONFIG.CHAIN.UNITS_PER_NUM,
        num: gameNum
      },
      nativeNum,
      nativeSupply,
      launchReferenceGbpPerNum: launchRate.toFixed(2),
      estimatedReferenceValueGbp: {
        gameNum: (Number(gameNum) * launchRate).toFixed(2),
        nativeNum: null
      },
      asOf: new Date().toISOString()
    });
  } catch (err) {
    res.status(503).json({
      network,
      height,
      username,
      error: `Numista RPC unavailable: ${err.message}`,
      gameNum: { available: false, error: 'Game NUM chain balance unavailable' },
      nativeNum: { available: false, error: 'Native NUM wallet balance unavailable' },
      nativeSupply: { available: false, kind: 'cumulative_generated', error: 'Native supply unavailable' },
      asOf: new Date().toISOString()
    });
  }
});

// Username-to-username transfer, settled on chain.
app.post('/api/wallet/transfer', (req, res) => {
  try {
    const toUsername = req.body?.recipient ?? req.body?.toUsername ??
      req.body?.walletId ?? req.body?.accountId;
    const amount = req.body?.amount;
    const username = requireUser(req, res);
    if (!username) return;
    const result = gameStore.transferToUser(username, toUsername, Number(amount));
    res.json({ success: true, ...result, wallet: walletView(username) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

}
