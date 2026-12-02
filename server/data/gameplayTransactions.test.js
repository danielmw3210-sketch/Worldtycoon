import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  { SettlementMethods },
  { DiplomacyMethods },
  { mintQueue },
  { chainLedger },
  { userManager },
  { chainAdapter },
  { numistaRpc },
  { resolvePlayerRecipient },
  { autoCreditNativeDeposits }
] =
  await Promise.all([
    import('./economyMethods.js'),
    import('./settlementMethods.js'),
    import('./diplomacyMethods.js'),
    import('../numista/mintQueue.js'),
    import('./chainLedger.js'),
    import('./users.js'),
    import('../numista/chainAdapter.js'),
    import('../numista/rpc.js'),
    import('./transferRecipients.js'),
    import('../numista/depositReconciler.js')
  ]);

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
};

beforeEach(() => {
  resetState();
});

after(() => {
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
    address: `u${'2'.repeat(94)}`,
    accountIndex: 42,
    addressIndex: 0
  };

  try {
    assert.equal(resolvePlayerRecipient('wallet:42')?.username, 'audit-counterparty');
    assert.equal(resolvePlayerRecipient(`u${'2'.repeat(94)}`)?.username, 'audit-counterparty');
  } finally {
    userManager.getUser('audit-counterparty').receiveAddress = previousAddress;
  }
});
