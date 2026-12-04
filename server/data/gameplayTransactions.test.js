import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldtycoon-gameplay-unit-'));
process.env.NUMISTA_CHAIN_MODE = 'simulate';
process.env.NUMISTA_NETWORK = 'testnet';
process.env.NUMISTA_SESSION_SECRET = 'gameplay-transaction-tests-only';
process.env.NUMISTA_USERS_FILE = path.join(tempDir, 'users.json');
process.env.NUMISTA_LEDGER_FILE = path.join(tempDir, 'ledger.json');
process.env.NUMISTA_QUEUE_FILE = path.join(tempDir, 'queue.json');
process.env.NUMISTA_STATE_FILE = path.join(tempDir, 'gameState.json');
process.env.NUMISTA_DATABASE_FILE = path.join(tempDir, 'gameState.sqlite');
process.env.NUMISTA_SIM_FILE = path.join(tempDir, 'simChain.json');
process.env.NUMISTA_METADATA_DIR = path.join(tempDir, 'metadata');

const [
  { EconomyMethods },
  { MarketplaceMethods },
  { SettlementMethods },
  { DiplomacyMethods },
  { mintQueue },
  { chainLedger },
  { userManager },
  { gameStore },
  { chainAdapter },
  { numistaRpc },
  { resolvePlayerRecipient },
  { autoCreditNativeDeposits }
] =
  await Promise.all([
    import('./economyMethods.js'),
    import('./marketplaceMethods.js'),
    import('./settlementMethods.js'),
    import('./diplomacyMethods.js'),
    import('../numista/mintQueue.js'),
    import('./chainLedger.js'),
    import('./users.js'),
    import('./store.js'),
    import('../numista/chainAdapter.js'),
    import('../numista/rpc.js'),
    import('./transferRecipients.js'),
    import('../numista/depositReconciler.js')
  ]);
const { tryAcquireNativeCreditLock } = await import('../payment/nativeCreditLock.js');
const { ChainActivityStore } = await import('./chainActivityStore.js');
const { ChainActivityScanner } = await import('../numista/chainActivityScanner.js');
const { StripeOnramp } = await import('../payment/stripeOnramp.js');
const {
  claimNativeCreditTransactions,
  ensureNativeCreditClaimsTable,
  findUnclaimedNativeCreditTransactions
} = await import('../payment/nativeCreditIdempotency.js');

const makeFixture = (...methods) => {
  const fixture = {
    pendingUsernameRegistrations: new Set(),
    guilds: {},
    treaties: [],
    plots: [],
    playerArmies: {},
    playerSoldiers: {},
    getPlotById(id) {
      return this.plots.find(plot => plot.id === id);
    },
    scheduleSave() {}
  };
  for (const Method of methods) {
    const descriptors = Object.getOwnPropertyDescriptors(Method.prototype);
    delete descriptors.constructor;
    Object.defineProperties(fixture, descriptors);
  }
  return fixture;
};

const resetState = () => {
  mintQueue.jobs = [];
  mintQueue.history = [];
  chainLedger.state = {
    bootstrapped: true,
    balances: {
      'audit-newcomer': { chainSettled: 100, pending: 0, locked: 0 },
      'audit-counterparty': { chainSettled: 100, pending: 0, locked: 0 },
      'audit-upgrader': { chainSettled: 100, pending: 0, locked: 0 }
    },
    usernames: {},
    nativeDepositTxs: {},
    txs: []
  };
  gameStore._recoveredTransferReservations.clear();
  gameStore.pendingUsernameRegistrations.clear();
  gameStore.gameDb?.exec('DELETE FROM wallet_transfer_reservations');
  gameStore.gameDb?.exec('DELETE FROM chain_transactions; DELETE FROM chain_blocks; DELETE FROM ledger_entries; DELETE FROM chain_activity_state;');
  gameStore.gameDb?.exec('DELETE FROM atomic_swap_settlements; DELETE FROM atomic_swap_nonces; DELETE FROM atomic_swaps;');
  chainLedger.save();
};

beforeEach(() => {
  resetState();
});

after(() => {
  if (gameStore._saveTimer) clearTimeout(gameStore._saveTimer);
  gameStore.gameDb?.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

for (const username of ['audit-newcomer', 'audit-counterparty', 'audit-upgrader']) {
  userManager.register({ username, password: 'unit-test-password' });
}

test('new-player NUM treaty funding registers once and reserves both transfers atomically', async () => {
  const fixture = makeFixture(EconomyMethods, DiplomacyMethods);
  fixture._currentHeight = async () => 100;

  const treaty = await fixture.proposeTreaty('audit-newcomer', {
    type: 'trade_tribute',
    partyB: { type: 'player', id: 'audit-counterparty' },
    durationBlocks: 720,
    proposerDeposit: 10,
    tribute: { numAmount: 5 }
  });
  const job = mintQueue.getJob(treaty.deposits['player:audit-newcomer'].jobId);
  const transfers = job.steps.filter(step => step.operation?.kind === 'transfer');

  assert.equal(job.type, 'treaty_funding');
  assert.equal(transfers.length, 2);
  assert.deepEqual(transfers.map(step => step.operation.amountUnits), [10_000, 5_000]);
  assert.equal(job.steps.filter(step =>
    step.operation?.kind === 'register_username' && step.operation.username === 'audit-newcomer'
  ).length, 1);
  assert.equal(treaty.tributeState.numJobId, job.id);
  assert.equal(chainLedger.getBalance('audit-newcomer').available, 85);
  assert.equal(chainLedger.getBalance('audit-newcomer').locked, 15);
});

test('a pending username registration cannot leave a level-up or NUM reservation behind', () => {
  const fixture = makeFixture(EconomyMethods, SettlementMethods);
  fixture.pendingUsernameRegistrations.add('audit-upgrader');
  const plot = {
    id: 'audit-plot',
    isClaimed: true,
    owner: 'audit-upgrader',
    nftState: { stage: 'onchain' },
    price: 50,
    building: { type: 'peasant_lodge', level: 1, baseIncomePerHour: 1, incomePerHour: 1 },
    structures: [{ type: 'peasant_lodge', level: 1 }]
  };
  fixture.plots = [plot];

  assert.throws(() => fixture.upgradePlot(plot.id, 'audit-upgrader'), /registration.*already pending/i);
  assert.equal(plot.building.level, 1);
  assert.equal(plot.building.incomePerHour, 1);
  assert.equal(plot.structures[0].level, 1);
  assert.equal(chainLedger.getBalance('audit-upgrader').available, 100);
  assert.equal(chainLedger.getBalance('audit-upgrader').locked, 0);
});

test('ledger reconciliation defers accounts touched by in-flight chain transfers', async () => {
  const previousAdapter = chainLedger.adapter;
  const onChainBalances = {
    'audit-newcomer': 90_000,
    'audit-counterparty': 110_000,
    'audit-upgrader': 100_000
  };
  chainLedger.adapter = {
    capabilities: async () => ({ mode: 'simulate' }),
    getAssetBalance: async (_assetId, username) => onChainBalances[username] ?? 0
  };
  chainLedger.lock('audit-newcomer', 10);
  mintQueue.jobs.push({
    status: 'confirming',
    username: 'audit-newcomer',
    steps: [{
      operation: { kind: 'transfer', from: 'audit-newcomer', to: 'audit-counterparty' }
    }]
  });

  try {
    const duringTransfer = await chainLedger.reconcile();
    assert.deepEqual(duringTransfer.mismatches, []);
    assert.equal(chainLedger.getBalance('audit-newcomer').settled, 90);
    assert.equal(chainLedger.getBalance('audit-counterparty').settled, 100);

    chainLedger.settleSpend('audit-newcomer', 10);
    chainLedger.receiveChain('audit-counterparty', 10);
    mintQueue.jobs = [];
    const afterTransfer = await chainLedger.reconcile();
    assert.deepEqual(afterTransfer.mismatches, []);
    assert.equal(chainLedger.getBalance('audit-counterparty').settled, 110);
  } finally {
    chainLedger.adapter = previousAdapter;
    mintQueue.jobs = [];
  }
});

test('native deposit credit and recovery reconciliation cannot overlap per user', () => {
  const releaseAutoCredit = tryAcquireNativeCreditLock('audit-newcomer');
  assert.equal(typeof releaseAutoCredit, 'function');
  assert.equal(tryAcquireNativeCreditLock('AUDIT-NEWCOMER'), null);

  releaseAutoCredit();
  const releaseReconciliation = tryAcquireNativeCreditLock('audit-newcomer');
  assert.equal(typeof releaseReconciliation, 'function');
  assert.equal(tryAcquireNativeCreditLock('audit-newcomer'), null);
  releaseReconciliation();

  const releaseAfterReconciliation = tryAcquireNativeCreditLock('audit-newcomer');
  assert.equal(typeof releaseAfterReconciliation, 'function');
  releaseAfterReconciliation();
});

test('native credit transaction claims are durable and unique per wallet account', () => {
  const db = new DatabaseSync(':memory:');
  ensureNativeCreditClaimsTable(db);
  const firstHash = 'a'.repeat(64);
  const secondHash = 'b'.repeat(64);

  assert.deepEqual(findUnclaimedNativeCreditTransactions(db, 3, [firstHash, secondHash]), [firstHash, secondHash]);
  assert.deepEqual(claimNativeCreditTransactions(db, 'audit-newcomer', 3, [firstHash]), [firstHash]);
  assert.deepEqual(findUnclaimedNativeCreditTransactions(db, 3, [firstHash, secondHash]), [secondHash]);
  assert.deepEqual(claimNativeCreditTransactions(db, 'audit-newcomer', 3, [firstHash]), []);
  assert.deepEqual(claimNativeCreditTransactions(db, 'audit-newcomer', 4, [firstHash]), [firstHash]);
  db.close();
});

test('chain activity scans keep duplicate transaction IDs idempotent', () => {
  const db = new DatabaseSync(':memory:');
  const activity = new ChainActivityStore(db);
  const transaction = {
    txid: 'c'.repeat(64),
    direction: 'in',
    subaddrIndex: 2,
    fromAddress: 'external-address',
    toAddress: 'player-address',
    userId: 'audit-newcomer',
    amountAtomic: '1250000000000',
    confirmations: 3,
    status: 'confirmed',
    blockHeight: 12,
    createdAt: 1_700_000_000
  };

  activity.upsertTransaction(transaction);
  activity.upsertTransaction({ ...transaction, confirmations: 5, status: 'confirmed' });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM chain_transactions').get().count, 1);
  assert.equal(db.prepare('SELECT confirmations FROM chain_transactions').get().confirmations, 5);
  db.close();
});

test('wallet activity storage filters native transactions and swaps to the owning player', () => {
  const db = new DatabaseSync(':memory:');
  const activity = new ChainActivityStore(db);
  const txid = 'e'.repeat(64);
  activity.upsertTransaction({
    txid,
    direction: 'in',
    userId: 'audit-newcomer',
    amountAtomic: '2500000000000',
    confirmations: 2,
    status: 'confirmed',
    createdAt: 1_700_000_000
  });
  activity.upsertTransaction({
    txid: 'f'.repeat(64),
    direction: 'in',
    userId: 'audit-counterparty',
    amountAtomic: '1000000000000',
    status: 'pending'
  });
  activity.createAtomicSwap({
    swapId: 'activity-swap-owned',
    nonce: 'activity-nonce-owned',
    swapType: 'auction',
    assetKey: 'Land Plot:owned',
    seller: 'audit-newcomer',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    payload: { category: 'Land Plot', assetRef: 'owned' }
  });
  activity.createAtomicSwap({
    swapId: 'activity-swap-bid',
    nonce: 'activity-nonce-bid',
    swapType: 'auction',
    assetKey: 'Land Plot:bid',
    seller: 'audit-counterparty',
    buyer: 'audit-newcomer',
    expiresAt: new Date(Date.now() + 60_000).toISOString()
  });
  activity.createAtomicSwap({
    swapId: 'activity-swap-other',
    nonce: 'activity-nonce-other',
    swapType: 'auction',
    assetKey: 'Land Plot:other',
    seller: 'audit-counterparty'
  });

  assert.deepEqual(activity.listTransactionsForUser('AUDIT-NEWCOMER').map(row => row.txid), [txid]);
  assert.deepEqual(
    activity.listAtomicSwapsForUser('audit-newcomer').map(row => row.swap_id).sort(),
    ['activity-swap-bid', 'activity-swap-owned']
  );
  db.close();
});

test('Stripe wallet activity only returns the authenticated player’s public orders', () => {
  const stripe = new StripeOnramp({ file: path.join(tempDir, 'activity-orders.json') });
  stripe.state.orders = {
    mine: {
      id: 'mine',
      username: 'audit-newcomer',
      amountPence: 500,
      numAmount: 20,
      destination: 'game_balance',
      status: 'fulfillment_pending',
      createdAt: '2026-01-01T00:00:00.000Z'
    },
    theirs: {
      id: 'theirs',
      username: 'audit-counterparty',
      amountPence: 100,
      numAmount: 4,
      destination: 'game_balance',
      status: 'fulfilled',
      createdAt: '2026-01-02T00:00:00.000Z'
    }
  };

  const orders = stripe.listOrdersForUser('AUDIT-NEWCOMER');
  assert.deepEqual(orders.map(order => order.id), ['mine']);
  assert.equal(orders[0].status, 'fulfillment_pending');
  assert.equal(orders[0].numAmount, 20);
});

test('chain activity records unknown incoming wallet accounts as external without failing', async () => {
  const db = new DatabaseSync(':memory:');
  const activity = new ChainActivityStore(db);
  const logs = [];
  const txid = 'd'.repeat(64);
  const scanner = new ChainActivityScanner({
    activityStore: activity,
    userManager,
    confirmationCount: 1,
    logger: { info: message => logs.push(message), warn: message => logs.push(message) },
    rpc: {
      getLastBlockHeader: async () => ({ block_header: { height: 0 } }),
      getBlockHeaderByHeight: async height => ({
        block_header: { height, hash: 'e'.repeat(64), timestamp: 1_700_000_000, reward: '1' }
      }),
      _walletRpc: async method => method === 'get_accounts'
        ? { subaddress_accounts: [{
          account_index: 1,
          label: 'Worldtycoon @unknown_external',
          base_address: 'external-receive-address'
        }] }
        : {
          in: [{
            txid,
            amount: '1000000000000',
            confirmations: 1,
            timestamp: 1_700_000_001,
            subaddr_index: { minor: 0 },
            address: 'external-receive-address'
          }],
          out: [],
          pending: [],
          pool: []
        }
    }
  });

  try {
    await scanner.scanOnce();
    const row = db.prepare('SELECT user_id, status FROM chain_transactions WHERE txid = ?').get(txid);
    assert.equal(row.user_id, null);
    assert.equal(row.status, 'confirmed');
    assert.equal(logs.some(message => message.includes('external incoming transaction')), true);
  } finally {
    db.close();
  }
});

test('concurrent player transfers cannot overdraw and a pending reservation recovers after restart', async () => {
  const transfers = await Promise.allSettled([
    Promise.resolve().then(() =>
      gameStore.transferToUser('audit-newcomer', 'audit-counterparty', 60)),
    Promise.resolve().then(() =>
      gameStore.transferToUser('audit-newcomer', 'audit-upgrader', 60))
  ]);
  const accepted = transfers.filter(result => result.status === 'fulfilled');
  const rejected = transfers.filter(result => result.status === 'rejected');

  assert.equal(accepted.length, 1, transfers
    .filter(result => result.status === 'rejected')
    .map(result => result.reason.message)
    .join('; '));
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].reason.message, /insufficient/i);
  assert.equal(chainLedger.getBalance('audit-newcomer').available, 40);
  assert.equal(chainLedger.getBalance('audit-newcomer').locked, 60);

  const jobId = accepted[0].value.job.id;
  const reservation = gameStore.gameDb.prepare(
    'SELECT status, amount FROM wallet_transfer_reservations WHERE job_id = ?'
  ).get(jobId);
  assert.deepEqual({ status: reservation.status, amount: reservation.amount }, {
    status: 'reserved',
    amount: 60
  });

  gameStore.gameDb.exec('UPDATE chain_balances SET pending = 0, locked = 0');
  chainLedger.reloadBalancesFromDatabase();
  gameStore._recoveredTransferReservations.clear();
  gameStore._recoverTransferReservations();
  assert.equal(chainLedger.getBalance('audit-newcomer').available, 40);
  assert.equal(chainLedger.getBalance('audit-newcomer').locked, 60);

  const job = mintQueue.getJob(jobId);
  job.status = 'failed';
  job.gameApplied = false;
  gameStore._onJobReverted(job);
  assert.equal(chainLedger.getBalance('audit-newcomer').available, 100);
  assert.equal(chainLedger.getBalance('audit-newcomer').locked, 0);
  assert.equal(gameStore.gameDb.prepare(
    'SELECT status FROM wallet_transfer_reservations WHERE job_id = ?'
  ).get(jobId).status, 'rolled_back');
});

test('concurrent player transfers preserve exact durable ledger totals on settlement', async () => {
  const transfers = await Promise.allSettled([
    Promise.resolve().then(() =>
      gameStore.transferToUser('audit-newcomer', 'audit-counterparty', 60)),
    Promise.resolve().then(() =>
      gameStore.transferToUser('audit-newcomer', 'audit-upgrader', 60))
  ]);
  const accepted = transfers.filter(result => result.status === 'fulfilled');
  assert.equal(accepted.length, 1, transfers
    .filter(result => result.status === 'rejected')
    .map(result => result.reason.message)
    .join('; '));

  const job = mintQueue.getJob(accepted[0].value.job.id);
  const transferStep = job.steps.find(step => step.key === 'transfer');
  transferStep.txHash = 'f'.repeat(64);
  transferStep.confirmedHeight = 42;
  job.status = 'confirmed';
  gameStore._onJobConfirmed(job);

  assert.equal(chainLedger.getBalance('audit-newcomer').settled, 40);
  const recipient = job.snapshot.to;
  assert.equal(chainLedger.getBalance(recipient).settled, 160);
  const entries = gameStore.gameDb.prepare(
    `SELECT user_id, SUM(CAST(delta_atomic AS INTEGER)) AS delta
     FROM ledger_entries
     WHERE reason LIKE 'in_game_transfer_%' AND ref_txid = ?
     GROUP BY user_id`
  ).all(transferStep.txHash);
  assert.deepEqual(entries.map(row => [row.user_id, Number(row.delta)]).sort(), [
    ['audit-newcomer', -60_000_000_000_000],
    [recipient, 60_000_000_000_000]
  ].sort());
  assert.equal(gameStore.gameDb.prepare(
    'SELECT status FROM wallet_transfer_reservations WHERE job_id = ?'
  ).get(job.id).status, 'completed');
});

test('atomic swap escrow commits both balance locks together and rolls back on failure', () => {
  const swapId = 'test-atomic-swap';
  gameStore._createAtomicSwap({
    swapId,
    swapType: 'test',
    assetKey: 'test-asset:one',
    seller: 'audit-counterparty',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    payload: { asset: 'one' }
  });

  assert.throws(() => gameStore._runAtomicDbTransaction(() => {
    chainLedger.lock('audit-newcomer', 20);
    gameStore._recordAtomicSwapJob(swapId, { id: 'rolled-back-swap-job' }, {
      operation: 'purchase',
      buyer: 'audit-newcomer',
      amount: 20,
      payload: { asset: 'one' }
    });
    throw new Error('simulated settlement failure');
  }), /simulated settlement failure/);
  assert.equal(chainLedger.getBalance('audit-newcomer').locked, 0);
  assert.equal(gameStore.chainActivity.getAtomicSwap(swapId).job_id, null);
  assert.equal(gameStore.gameDb.prepare(
    'SELECT COUNT(*) AS count FROM atomic_swap_nonces WHERE job_id = ?'
  ).get('rolled-back-swap-job').count, 0);

  gameStore._runAtomicDbTransaction(() => {
    chainLedger.lock('audit-newcomer', 20);
    gameStore._recordAtomicSwapJob(swapId, { id: 'settled-swap-job' }, {
      operation: 'purchase',
      buyer: 'audit-newcomer',
      amount: 20,
      payload: { asset: 'one' }
    });
    chainLedger.settleSpend('audit-newcomer', 20);
    chainLedger.receiveChain('audit-counterparty', 20);
    gameStore._completeAtomicSwap(swapId);
  });

  assert.equal(chainLedger.getBalance('audit-newcomer').settled, 80);
  assert.equal(chainLedger.getBalance('audit-counterparty').settled, 120);
  assert.equal(gameStore.chainActivity.getAtomicSwap(swapId).state, 'completed');
  assert.throws(() => gameStore.chainActivity.recordSwapNonce({
    nonce: gameStore.chainActivity.getAtomicSwap(swapId).nonce,
    swapId,
    operation: 'replay'
  }));
  assert.throws(() => gameStore.chainActivity.transitionAtomicSwap(swapId, 'completed', 'locked'), /Invalid atomic swap transition/);

  const failedSwapId = 'failed-atomic-swap';
  gameStore._createAtomicSwap({
    swapId: failedSwapId,
    swapType: 'test',
    assetKey: 'test-asset:two',
    seller: 'audit-counterparty',
    payload: { asset: 'two' }
  });
  let reopened;
  gameStore._runAtomicDbTransaction(() => {
    reopened = gameStore._refundAndReopenAtomicSwap(failedSwapId, {
      buyer: null,
      amountAtomic: null
    });
  });
  assert.equal(gameStore.chainActivity.getAtomicSwap(failedSwapId).state, 'refunded');
  assert.equal(reopened.state, 'locked');
});

test('startup recovery expires interrupted swaps and releases their unique asset lock', async (t) => {
  const swapId = 'expired-test-auction';
  const auction = {
    id: swapId,
    category: 'Land Plot',
    assetRef: 'TEST-LOT',
    seller: 'audit-counterparty',
    currentBid: 10,
    highestBidder: null,
    endsAt: new Date(Date.now() - 1000).toISOString(),
    status: 'active'
  };
  gameStore.auctions.push(auction);
  gameStore._createAtomicSwap({
    swapId,
    swapType: 'auction',
    assetKey: 'Land Plot:TEST-LOT',
    seller: auction.seller,
    expiresAt: auction.endsAt,
    payload: { category: auction.category, assetRef: auction.assetRef }
  });

  await t.test('expired Crown Coin auction includes a compensated on-chain asset transfer', async () => {
    const previousGetAssetBalance = chainAdapter.getAssetBalance;
    const balance = { value: 0 };
    chainAdapter.getAssetBalance = async () => balance.value;
    chainLedger.state.balances.crown_treasury = { chainSettled: 100, pending: 0, locked: 0 };
    const auction = {
      id: 'expired-crown-auction',
      category: 'Crown Coin',
      assetRef: 'CROWN-AUCTION-1',
      seller: 'audit-counterparty',
      currentBid: 25,
      highestBidder: 'audit-newcomer',
      endsAt: new Date(Date.now() - 1000).toISOString(),
      status: 'active'
    };
    const coin = {
      serial: auction.assetRef,
      assetId: 'a'.repeat(64),
      owner: auction.seller,
      status: 'owned'
    };
    const fixture = makeFixture(EconomyMethods, MarketplaceMethods);
    Object.assign(fixture, {
      auctions: [auction],
      mintLedger: [coin],
      _registrationSteps: () => [],
      _runAtomicDbTransaction: callback => callback(),
      _recordAtomicSwapJob() {},
      _auctionSwapId: item => item.id
    });

    try {
      await fixture.sweepExpiredAuctions();
      assert.equal(auction.status, 'refund_pending');
      assert.match(auction.settlementError, /no longer held/);
      const refundJob = mintQueue.getJob(auction.settlementJobId);
      assert.equal(refundJob.type, 'auction_refund');
      assert.equal(refundJob.snapshot.amount, 25);

      const settlementAuction = {
        ...auction,
        id: 'expired-crown-auction-with-coin',
        assetRef: 'CROWN-AUCTION-2',
        status: 'active',
        settlementJobId: null
      };
      const settlementCoin = { ...coin, serial: settlementAuction.assetRef };
      fixture.auctions.push(settlementAuction);
      fixture.mintLedger.push(settlementCoin);
      balance.value = 1;
      await fixture.sweepExpiredAuctions();
      const job = mintQueue.getJob(settlementAuction.settlementJobId);
      const transfer = job.steps.find(step => step.key === 'asset_transfer');
      assert.deepEqual(transfer.operation, {
        accountIndex: 0,
        kind: 'transfer',
        assetId: settlementCoin.assetId,
        assetType: 'collectible',
        from: auction.seller,
        to: auction.highestBidder,
        amountUnits: 1
      });
      assert.deepEqual(transfer.compensate, {
        accountIndex: 0,
        kind: 'transfer',
        assetId: settlementCoin.assetId,
        assetType: 'collectible',
        from: auction.highestBidder,
        to: auction.seller,
        amountUnits: 1
      });
    } finally {
      chainAdapter.getAssetBalance = previousGetAssetBalance;
      mintQueue.jobs = [];
      mintQueue.history = [];
      mintQueue._saveNow();
    }
  });

  await t.test('GPU Crown Coin records are retained beyond the former 500-entry cap', () => {
    const previousLedger = gameStore.mintLedger;
    gameStore.mintLedger = Array.from({ length: 500 }, (_, index) => ({ serial: `older-${index}` }));
    gameStore._onJobConfirmed({
      id: 'retention-test-job',
      type: 'gpu_crown_mint',
      createdAt: new Date().toISOString(),
      steps: [],
      snapshot: { coin: { serial: 'newest-crown-coin', status: 'pending_mint' } }
    });
    assert.equal(gameStore.mintLedger.length, 501);
    assert.ok(gameStore.mintLedger.some(coin => coin.serial === 'older-499'));
    assert.ok(gameStore.mintLedger.some(coin => coin.serial === 'newest-crown-coin'));
    gameStore.mintLedger = previousLedger;
  });

  await t.test('legacy confirmed Crown Coin melts adopt prior credits without crediting twice', () => {
    const username = 'audit-legacy-melt';
    const jobId = 'audit-legacy-melt-job';
    chainLedger.state.peggedBalances ||= {};
    chainLedger.state.peggedBalances[username] = { sNUM: 3, gNUM: 0 };
    chainLedger.save();

    chainLedger.adoptPreCreditedCrownCoinMelt(jobId, 'legacy-melt-coin', username, 'sNUM', 5);
    chainLedger.creditCrownCoinMelt(jobId, 'legacy-melt-coin', username, 'sNUM', 5);

    assert.deepEqual(chainLedger.getPeggedBalance(username), { sNUM: 3, gNUM: 0 });
    assert.equal(chainLedger.getCrownBridgeTransaction(jobId).state, 'credited');
  });

  await t.test('war surrender records the surrendering party and waits for pending battles', () => {
    const fixture = makeFixture(DiplomacyMethods);
    fixture.wars = [{
      id: 'pending-battle-war',
      status: 'ACTIVE',
      attacker: { type: 'player', id: 'audit-newcomer', key: 'player:audit-newcomer' },
      defender: { type: 'player', id: 'audit-counterparty', key: 'player:audit-counterparty' }
    }];
    const battle = {
      id: 'pending-battle-job',
      type: 'battle_settlement',
      status: 'confirming',
      snapshot: { report: {
        battleId: 'pending-battle',
        attacker: 'audit-newcomer',
        defender: 'audit-counterparty',
        attackerPartyKey: 'player:audit-newcomer',
        defenderPartyKey: 'player:audit-counterparty'
      } }
    };
    mintQueue.jobs.push(battle);
    const originalPartyLookup = fixture._partyForMember;
    fixture._partyForMember = () => ({ key: 'changed-party' });
    assert.throws(() =>
      fixture.resolveWar('audit-counterparty', fixture.wars[0].id, 'surrender'),
    /pending battle reports/);
    fixture._partyForMember = originalPartyLookup;

    mintQueue.jobs = mintQueue.jobs.filter(job => job !== battle);
    const resolved = fixture.resolveWar('audit-counterparty', fixture.wars[0].id, 'surrender');
    assert.equal(resolved.surrenderedParty, 'player:audit-counterparty');
    assert.equal(resolved.winner, 'player:audit-newcomer');
  });

  await gameStore.recoverAtomicSwaps();
  assert.equal(gameStore.chainActivity.getAtomicSwap(swapId).state, 'expired');
  assert.equal(auction.status, 'expired');

  const replacement = gameStore._createAtomicSwap({
    swapId: 'replacement-test-auction',
    swapType: 'auction',
    assetKey: 'Land Plot:TEST-LOT',
    seller: auction.seller,
    expiresAt: new Date(Date.now() + 60_000).toISOString()
  });
  assert.equal(replacement.state, 'locked');

  const pendingAuction = {
    id: 'interrupted-test-auction',
    category: 'Land Plot',
    assetRef: 'TEST-LOT-2',
    seller: 'audit-counterparty',
    currentBid: 10,
    highestBidder: null,
    endsAt: new Date(Date.now() + 60_000).toISOString(),
    status: 'active'
  };
  gameStore.auctions.push(pendingAuction);
  gameStore._createAtomicSwap({
    swapId: pendingAuction.id,
    swapType: 'auction',
    assetKey: 'Land Plot:TEST-LOT-2',
    seller: pendingAuction.seller,
    expiresAt: pendingAuction.endsAt,
    payload: { category: pendingAuction.category, assetRef: pendingAuction.assetRef }
  });
  const pendingBid = {
    id: 'interrupted-test-bid',
    type: 'auction_bid',
    status: 'confirming',
    snapshot: { auctionId: pendingAuction.id, bidAmount: 25, username: 'audit-newcomer' }
  };
  mintQueue.jobs.push(pendingBid);
  gameStore.chainActivity.updateLockedAtomicSwap(pendingAuction.id, {
    nonce: 'interrupted-bid-nonce',
    operation: 'bid',
    buyer: 'audit-newcomer',
    amountAtomic: '25000000000000',
    jobId: pendingBid.id,
    payload: { category: pendingAuction.category, assetRef: pendingAuction.assetRef, bidAmount: 25 },
    confirmBuyer: false
  });
  await gameStore.recoverAtomicSwaps();
  assert.equal(pendingAuction.pendingBidJobId, pendingBid.id);
  assert.equal(gameStore.chainActivity.getAtomicSwap(pendingAuction.id).state, 'locked');

  gameStore.auctions = gameStore.auctions.filter(item =>
    item.id !== swapId && item.id !== pendingAuction.id
  );
  mintQueue.jobs = mintQueue.jobs.filter(job => job.id !== pendingBid.id);
});

test('deposit scanner filters by subaddress and credits each confirmed txid only once', async () => {
  const previousMode = chainAdapter.mode;
  const previousGetAssetBalance = chainAdapter.getAssetBalance;
  const previousGetAsset = chainAdapter.getAsset;
  const previousGetUsernameKey = chainAdapter.getUsernameKey;
  const previousGetWalletAddress = numistaRpc.getWalletAddress;
  const previousSendTransfer = numistaRpc.sendTransfer;
  const previousEnsureWalletOpen = numistaRpc.ensureWalletOpen;
  const previousWalletRpc = numistaRpc._walletRpc;
  const previousRefresh = numistaRpc._lastRefresh;
  const previousEnqueue = mintQueue.enqueue;
  const sentTransfers = [];
  const subaddressIndex = 3;
  const txid = 'native-deposit-unique';

  try {
    chainAdapter.mode = 'live';
    chainAdapter.getAssetBalance = async () => 0;
    chainAdapter.getAsset = async () => ({ assetId: 'num' });
    chainAdapter.getUsernameKey = async () => ({ key: 'issuer-key' });
    numistaRpc.ensureWalletOpen = async () => ({ opened: true });
    numistaRpc._lastRefresh = Date.now();
    numistaRpc._walletRpc = async method => {
      if (method === 'get_balance') {
        return {
          balance: 20e12,
          unlocked_balance: 20e12,
          unconfirmed_balance: 15e12,
          per_subaddress: [{
            address_index: subaddressIndex,
            balance: 20e12,
            unlocked_balance: 20e12,
            unconfirmed_balance: 0
          }]
        };
      }
      if (method === 'get_transfers') {
        return {
          in: [
            {
              txid,
              amount: 10e12,
              confirmations: 20,
              timestamp: 100,
              subaddr_index: { major: 7, minor: subaddressIndex }
            },
            {
              txid: 'deposit-to-another-subaddress',
              amount: 90e12,
              confirmations: 20,
              subaddr_index: { major: 7, minor: subaddressIndex + 1 }
            }
          ],
          pending: [{
            txid: 'unconfirmed-deposit',
            amount: 50e12,
            confirmations: 0,
            subaddr_index: { major: 7, minor: subaddressIndex }
          }]
        };
      }
      throw new Error(`Unexpected wallet RPC method: ${method}`);
    };

    const receiveInfo = await numistaRpc.getSubaddressReceiveInfo(7, subaddressIndex);
    assert.deepEqual(receiveInfo.incomingTransfers.map(transfer => transfer.txHash), [
      txid,
      'unconfirmed-deposit'
    ]);
    assert.equal(receiveInfo.incomingTransfers[0].subaddrIndex, subaddressIndex);
    assert.equal(receiveInfo.incomingTransfers[0].status, 'confirmed');
    assert.equal(receiveInfo.incomingTransfers[1].status, 'pending');
    assert.equal(receiveInfo.pendingBalance, 0);

    numistaRpc.getWalletAddress = async () => ({ address: `S${'1'.repeat(94)}` });
    numistaRpc.sendTransfer = async transfer => {
      sentTransfers.push(transfer);
      return { txHash: 'deposit-sweep-tx' };
    };
    mintQueue.enqueue = job => {
      const queued = { ...job, id: 'deposit-job-1', status: 'queued' };
      mintQueue.jobs.push(queued);
      return queued;
    };

    const address = { accountIndex: 7, addressIndex: subaddressIndex };
    const firstJob = await autoCreditNativeDeposits('audit-newcomer', address, receiveInfo);
    const creditedPending = chainLedger.getBalance('audit-newcomer').pending;
    mintQueue.history.push(...mintQueue.jobs.splice(0));
    const duplicate = await autoCreditNativeDeposits('audit-newcomer', address, receiveInfo);

    assert.equal(firstJob.snapshot.nativeDepositTxHashes[0], txid);
    assert.equal(duplicate, null);
    assert.equal(sentTransfers.length, 1);
    assert.equal(chainLedger.hasNativeDepositTx(txid), true);
    assert.equal(chainLedger.getBalance('audit-newcomer').pending, creditedPending);
  } finally {
    chainAdapter.mode = previousMode;
    chainAdapter.getAssetBalance = previousGetAssetBalance;
    chainAdapter.getAsset = previousGetAsset;
    chainAdapter.getUsernameKey = previousGetUsernameKey;
    numistaRpc.getWalletAddress = previousGetWalletAddress;
    numistaRpc.sendTransfer = previousSendTransfer;
    numistaRpc.ensureWalletOpen = previousEnsureWalletOpen;
    numistaRpc._walletRpc = previousWalletRpc;
    numistaRpc._lastRefresh = previousRefresh;
    mintQueue.enqueue = previousEnqueue;
    resetState();
  }
});

test('player transfers resolve an assigned wallet/account index to its username', () => {
  const previousAddress = userManager.getUser('audit-counterparty').receiveAddress;
  userManager.getUser('audit-counterparty').receiveAddress = {
    address: `U${'2'.repeat(94)}`,
    accountIndex: 42,
    addressIndex: 0
  };

  try {
    assert.equal(resolvePlayerRecipient('wallet:42')?.username, 'audit-counterparty');
    assert.equal(resolvePlayerRecipient(`U${'2'.repeat(94)}`)?.username, 'audit-counterparty');
  } finally {
    userManager.getUser('audit-counterparty').receiveAddress = previousAddress;
  }
});
