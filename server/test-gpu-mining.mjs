// End-to-end sidecar GPU share, Crown Coin mint, melt, transfer, and withdrawal check.
// Run: node server/test-gpu-mining.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldtycoon-gpu-test-'));
Object.assign(process.env, {
  NUMISTA_NETWORK: 'testnet',
  NUMISTA_CHAIN_MODE: 'simulate',
  NUMISTA_DATA_DIR: tempDir,
  NUMISTA_USERS_FILE: path.join(tempDir, 'users.json'),
  NUMISTA_STATE_FILE: path.join(tempDir, 'gameState.json'),
  NUMISTA_DATABASE_FILE: path.join(tempDir, 'gameState.sqlite'),
  NUMISTA_LEDGER_FILE: path.join(tempDir, 'ledger.json'),
  NUMISTA_QUEUE_FILE: path.join(tempDir, 'mintQueue.json'),
  NUMISTA_SIM_FILE: path.join(tempDir, 'sim-chain.json'),
  NUMISTA_METADATA_DIR: path.join(tempDir, 'metadata'),
  NUMISTA_SIM_BLOCK_MS: '10',
  NUMISTA_QUEUE_POLL_MS: '10',
  NUMISTA_CONFIRMATIONS: '1'
});

const { GpuStratumPool, CROWN_COIN_RARITIES, rollCrownRarity, sha256PowHash } = await import('./mining/gpuStratum.js');
const { gameStore } = await import('./data/store.js');
const { userManager } = await import('./data/users.js');
const { chainLedger } = await import('./data/chainLedger.js');
const { chainAdapter } = await import('./numista/chainAdapter.js');
const { mintQueue } = await import('./numista/mintQueue.js');
const { readDeedMetadata } = await import('./data/deedRegistry.js');
const { NUM_ASSET_ID, toUnits } = await import('./data/deedRegistry.js');

const seedHash = 'ab'.repeat(32);
const rpc = {
  async getBlockCount() { return { count: 101 }; },
  async getBlockHeaderByHeight(height) { return { block_header: { height, hash: seedHash } }; }
};

function waitForJob(jobId, timeoutMs = 5000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const job = mintQueue.getJob(jobId);
      if (job?.status === 'confirmed') {
        clearInterval(timer);
        resolve(job);
      } else if (['failed', 'reverted', 'revert_failed'].includes(job?.status)) {
        clearInterval(timer);
        reject(new Error(`Mint job ${jobId} ended as ${job.status}: ${job.failure || ''}`));
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for mint job ${jobId}`));
      }
    }, 10);
  });
}

async function unusedPort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

let server;
let socket;
try {
  const firstRoll = rollCrownRarity(seedHash, '01020304', 100);
  assert.deepEqual(rollCrownRarity(seedHash, '01020304', 100), firstRoll, 'rarity roll is deterministic');
  assert.equal(CROWN_COIN_RARITIES.reduce((sum, rarity) => sum + rarity.weight, 0), 10000);
  assert.ok(['sNUM', 'gNUM'].includes(firstRoll.asset));

  userManager.register({ username: 'gpu_miner', password: 'test-password' });
  userManager.register({ username: 'gpu_friend', password: 'test-password' });
  userManager.setReceiveAddress('gpu_miner', { address: 'S' + '1'.repeat(90), accountIndex: 1, addressIndex: 0 });

  await chainAdapter.init();
  mintQueue.configure({ adapter: chainAdapter });
  mintQueue.start();

  const pool = new GpuStratumPool({
    port: await unusedPort(),
    file: path.join(tempDir, 'gpuStratum.json'),
    rpc,
    initialDifficulty: 1,
    resolveWorker: identifier => userManager.getUser(identifier) || userManager.findByAddress(identifier),
    onBlockFound: ({ username, receiveAddress, ...block }) =>
      gameStore.mintGpuCrownCoin({ username, receiveAddress, block })
  });
  server = pool.start();
  await new Promise(resolve => server.once('listening', resolve));

  socket = net.connect(pool.port, '127.0.0.1');
  await new Promise(resolve => socket.once('connect', resolve));
  let buffer = '';
  let nextId = 1;
  const waiting = new Map();
  socket.on('data', chunk => {
    buffer += chunk.toString('utf8');
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      const pending = waiting.get(message.id);
      if (pending) {
        waiting.delete(message.id);
        pending(message);
      }
    }
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, resolve);
    socket.write(`${JSON.stringify({ id, method, params })}\n`);
    setTimeout(() => {
      if (!waiting.has(id)) return;
      waiting.delete(id);
      reject(new Error(`Timed out waiting for GPU Stratum ${method}`));
    }, 3000).unref();
  });

  const login = await call('login', { login: 'gpu_miner.rig1' });
  assert.equal(login.result?.status, 'OK');
  const job = login.result.job;
  const nonce = '01020304';
  const hash = sha256PowHash(job.data, nonce);
  const submission = await call('submit', {
    id: login.result.id,
    job_id: job.job_id,
    nonce,
    result: hash
  });
  assert.equal(submission.result?.status, 'OK');
  assert.equal(submission.result?.block, 1);
  assert.equal(pool.getStats().blocksFound, 1);

  const gpuBlock = pool.blocks[0];
  assert.equal(gpuBlock.seedHash, seedHash);
  assert.equal(gpuBlock.coinSerial, `CROWN-GPU-1-${seedHash.slice(0, 8)}-${nonce.slice(0, 8)}`);
  const mintJob = await waitForJob(gpuBlock.mintJobId);
  assert.equal(mintJob.type, 'gpu_crown_mint');
  const coin = gameStore.mintLedger.find(item => item.serial === gpuBlock.coinSerial);
  assert.equal(coin?.status, 'owned');
  assert.equal(Number(await chainAdapter.getAssetBalance(coin.assetId, 'gpu_miner')), 1);
  assert.equal(readDeedMetadata(coin.assetId).metadataHash, mintJob.steps.find(step => step.key === 'create').operation.metadataHash);

  const melt = await gameStore.meltCrownCoin({ username: 'gpu_miner', serial: coin.serial });
  await waitForJob(melt.job.id);
  assert.equal(coin.status, 'locked');
  assert.equal(chainLedger.getPeggedBalance('gpu_miner')[coin.peggedAsset], coin.peggedValue);
  assert.equal(chainLedger.getCrownBridgeTransaction(melt.job.id)?.state, 'credited');
  const creditedBalance = chainLedger.getPeggedBalance('gpu_miner')[coin.peggedAsset];
  const confirmedMelt = mintQueue.getJob(melt.job.id);
  coin.status = 'melt_pending';
  coin.pendingJobId = melt.job.id;
  assert.equal(confirmedMelt.gameApplied, true);
  gameStore.recoverPendingCrownCoinJobs();
  assert.equal(chainLedger.getPeggedBalance('gpu_miner')[coin.peggedAsset], creditedBalance,
    'replaying melt confirmation cannot credit the same Crown Coin twice');
  assert.equal(coin.status, 'locked');
  assert.equal(gameStore.getCrownTreasuryStats().reserves[coin.peggedAsset], coin.peggedValue);
  const savedUser = JSON.parse(fs.readFileSync(path.join(tempDir, 'users.json'), 'utf8'))
    .users.find(user => user.username === 'gpu_miner');
  assert.equal(savedUser.peggedBalances[coin.peggedAsset], coin.peggedValue);
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync(path.join(tempDir, 'gameState.sqlite'));
  const sqlBalance = database.prepare('SELECT silver_units, gold_units FROM pegged_balances WHERE username = ?').get('gpu_miner');
  assert.equal(sqlBalance[coin.peggedAsset === 'sNUM' ? 'silver_units' : 'gold_units'], coin.peggedValue * 1000);
  database.close();
  await assert.rejects(gameStore.meltCrownCoin({ username: 'gpu_miner', serial: coin.serial }), /not available/);

  const listing = gameStore.createPeggedListing({
    seller: 'gpu_miner', asset: coin.peggedAsset, amount: coin.peggedValue, priceNum: 10
  });
  assert.equal(chainLedger.getPeggedBalance('gpu_miner')[coin.peggedAsset], 0);
  assert.equal(chainLedger.getPeggedBalance('__pegged_market_escrow__')[coin.peggedAsset], coin.peggedValue);
  chainLedger.receiveChain('gpu_friend', 20);
  chainAdapter.sim._credit(NUM_ASSET_ID, 'gpu_friend', toUnits(20));
  const purchase = gameStore.buyPeggedListing({ buyer: 'gpu_friend', listingId: listing.id });
  await waitForJob(purchase.job.id);
  assert.equal(listing.status, 'sold');
  assert.equal(chainLedger.getPeggedBalance('gpu_friend')[coin.peggedAsset], coin.peggedValue);
  const withdrawal = await gameStore.mintCrownCoinFromPegged({ username: 'gpu_friend', serial: coin.serial });
  await waitForJob(withdrawal.job.id);
  assert.equal(chainLedger.getCrownBridgeTransaction(withdrawal.job.id)?.state, 'completed');
  assert.equal(chainLedger.getPeggedBalance('gpu_friend')[coin.peggedAsset], 0);
  assert.equal(gameStore.getCrownTreasuryStats().reserves[coin.peggedAsset], 0);
  assert.equal(coin.status, 'owned');
  assert.equal(coin.owner, 'gpu_friend');
  assert.equal(Number(await chainAdapter.getAssetBalance(coin.assetId, 'gpu_friend')), 1);

  const orphanAsset = coin.peggedAsset;
  const orphanBalance = chainLedger.getPeggedBalance('gpu_friend')[orphanAsset];
  chainLedger.creditPegged('gpu_friend', orphanAsset, coin.peggedValue);
  chainLedger.reserveCrownCoinWithdrawal(
    'orphan-withdrawal-job', 'CROWN-ORPHAN-WITHDRAWAL',
    'gpu_friend', orphanAsset, coin.peggedValue
  );
  const orphanWithdrawalCoin = {
    serial: 'CROWN-ORPHAN-WITHDRAWAL',
    owner: 'crown_treasury',
    status: 'withdraw_pending',
    pendingOwner: 'gpu_friend',
    pendingJobId: 'orphan-withdrawal-job',
    peggedAsset: orphanAsset,
    peggedValue: coin.peggedValue
  };
  gameStore.mintLedger.push(orphanWithdrawalCoin);
  gameStore.recoverPendingCrownCoinJobs();
  assert.equal(orphanWithdrawalCoin.status, 'locked');
  assert.equal(chainLedger.getPeggedBalance('gpu_friend')[orphanAsset], orphanBalance + coin.peggedValue);
  gameStore.mintLedger = gameStore.mintLedger.filter(item => item !== orphanWithdrawalCoin);
  chainLedger.debitPegged('gpu_friend', orphanAsset, coin.peggedValue);
  const orphanMeltCoin = { serial: 'CROWN-ORPHAN-MELT', owner: 'gpu_miner', status: 'melt_pending' };
  gameStore.mintLedger.push(orphanMeltCoin);
  gameStore.recoverPendingCrownCoinJobs();
  assert.equal(orphanMeltCoin.status, 'owned');
  gameStore.mintLedger = gameStore.mintLedger.filter(item => item !== orphanMeltCoin);
  gameStore.saveState();
  assert.ok(fs.existsSync(path.join(tempDir, 'gpuStratum.json')));
  console.log('GPU Stratum + Crown Coin bridge e2e: all checks passed');
} finally {
  socket?.destroy();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  mintQueue.stop();
  if (chainAdapter.sim?._timer) clearInterval(chainAdapter.sim._timer);
  if (gameStore._saveTimer) clearTimeout(gameStore._saveTimer);
  gameStore._saveTimer = null;
  gameStore.saveState();
  gameStore.gameDb?.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
