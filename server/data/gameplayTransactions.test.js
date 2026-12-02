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

const [{ EconomyMethods }, { SettlementMethods }, { DiplomacyMethods }, { mintQueue }, { chainLedger }, { userManager }] =
  await Promise.all([
    import('./economyMethods.js'),
    import('./settlementMethods.js'),
    import('./diplomacyMethods.js'),
    import('../numista/mintQueue.js'),
    import('./chainLedger.js'),
    import('./users.js')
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
