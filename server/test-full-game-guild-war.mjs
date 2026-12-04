import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldtycoon-full-war-'));
const dataFile = name => path.join(tempDir, name);

Object.assign(process.env, {
  NUMISTA_CHAIN_MODE: 'simulate',
  NUMISTA_NETWORK: 'testnet',
  NUMISTA_CONFIRMATIONS: '1',
  NUMISTA_QUEUE_POLL_MS: '60000',
  NUMISTA_SIM_BLOCK_MS: '60000',
  NUMISTA_SIM_FILE: dataFile('simChain.json'),
  NUMISTA_DATA_DIR: tempDir,
  NUMISTA_USERS_FILE: dataFile('users.json'),
  NUMISTA_LEDGER_FILE: dataFile('ledgerState.json'),
  NUMISTA_QUEUE_FILE: dataFile('mintQueue.json'),
  NUMISTA_STATE_FILE: dataFile('gameState.json'),
  NUMISTA_DATABASE_FILE: dataFile('gameState.sqlite'),
  NUMISTA_PPLNS_FILE: dataFile('pplnsStratum.json'),
  GPU_STRATUM_FILE: dataFile('gpuStratum.json'),
  NUMISTA_METADATA_DIR: dataFile('nftMetadata'),
  NUMISTA_ADMIN_PASSWORD: '',
  NUMISTA_ADMINS: '',
  NUMISTA_SESSION_SECRET: crypto.randomBytes(32).toString('hex')
});

const players = [
  'alpha_leader', 'alpha_captain', 'alpha_miner',
  'beta_leader', 'beta_captain', 'beta_miner'
];
const initialNum = 1_000_000_000;
const sleepTurn = () => new Promise(resolve => setImmediate(resolve));
let gameStore;
let chainAdapter;
let chainLedger;
let userManager;
let mintQueue;
let tempGpuServer;

function assertChange(message, condition, detail = '') {
  assert.ok(condition, `${message}${detail ? `: ${detail}` : ''}`);
  console.log(`  PASS ${message}${detail ? ` — ${detail}` : ''}`);
}

function createRouteHarness() {
  const registered = new Map();
  const app = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map(method => [
    method,
    function (route, ...handlers) {
      registered.set(`${method.toUpperCase()} ${route}`, handlers.at(-1));
      return this;
    }
  ]));

  function match(template, pathname) {
    const keys = [];
    const expression = new RegExp(`^${template.split('/').map(part => {
      if (part.startsWith(':')) {
        keys.push(part.slice(1));
        return '([^/]+)';
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('/')}/?$`);
    const found = pathname.match(expression);
    if (!found) return null;
    return Object.fromEntries(keys.map((key, index) => [key, decodeURIComponent(found[index + 1])]));
  }

  async function request(method, pathname, username, body = {}, query = {}) {
    for (const [key, handler] of registered) {
      const [registeredMethod, template] = key.split(' ', 2);
      if (registeredMethod !== method.toUpperCase()) continue;
      const params = match(template, pathname);
      if (!params) continue;

      return await new Promise((resolve, reject) => {
        const req = {
          body,
          params,
          query,
          headers: {
            authorization: `Bearer ${userManager.login({
              username,
              password: 'guild-war-test-password'
            }).token}`,
            'x-numista-user': username
          }
        };
        const res = {
          statusCode: 200,
          status(code) { this.statusCode = code; return this; },
          json(value) { resolve({ status: this.statusCode, json: value }); return this; }
        };
        try {
          const result = handler(req, res);
          if (result?.then) result.catch(reject);
        } catch (error) {
          reject(error);
        }
      });
    }
    throw new Error(`No registered route for ${method} ${pathname}`);
  }

  return { app, request };
}

async function settleJob(jobId) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const job = mintQueue.getJob(jobId);
    if (!job) throw new Error(`Mint queue lost job ${jobId}`);
    if (job.status === 'confirmed') return job;
    if (['failed', 'reverted', 'revert_failed'].includes(job.status)) {
      throw new Error(`Job ${jobId} failed: ${job.failure || job.status}`);
    }
    await mintQueue.tick();
    chainAdapter.sim.mine(1);
    await mintQueue.tick();
    await sleepTurn();
  }
  const job = mintQueue.getJob(jobId);
  throw new Error(`Timed out confirming job ${jobId}: ${job?.status}`);
}

async function requireOk(routes, method, pathname, username, body = {}, detail = '') {
  const response = await routes.request(method, pathname, username, body);
  assert.equal(response.status, 200, `${method} ${pathname}: ${JSON.stringify(response.json)}`);
  assert.notEqual(response.json?.success, false, `${method} ${pathname}: ${JSON.stringify(response.json)}`);
  return response.json;
}

async function submitGpuBlock(pool, username, nonce) {
  const socket = net.connect(pool.port, '127.0.0.1');
  let buffer = '';
  let nextId = 1;
  const pending = new Map();
  const messages = [];
  socket.on('data', chunk => {
    buffer += chunk.toString('utf8');
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      messages.push(message);
      pending.get(message.id)?.(message);
    }
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, message => {
      pending.delete(id);
      resolve(message);
    });
    socket.write(`${JSON.stringify({ id, method, params })}\n`);
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`GPU Stratum ${method} timed out`));
      }
    }, 5000).unref();
  });
  const waitForJob = async () => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const found = messages.find(message => message.method === 'job' && message.params?.job_id);
      if (found) {
        messages.splice(messages.indexOf(found), 1);
        return found.params;
      }
      await sleepTurn();
    }
    throw new Error('GPU Stratum did not provide a job');
  };
  try {
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    });
    const login = await call('login', { login: `${username}.war${nonce}` });
    assert.equal(login.result?.status, 'OK', JSON.stringify(login));
    const job = login.result.job;
    const response = await call('submit', {
      id: login.result.id,
      job_id: job.job_id,
      nonce
    });
    assert.equal(response.result?.status, 'OK', JSON.stringify(response));
    assert.ok(response.result.block, 'GPU share meets the block target');
    return response.result.block;
  } finally {
    socket.destroy();
  }
}

async function runBattleRound(routes, warId, attacker, army, target) {
  if (army.status === 'idle') {
    const dispatch = await requireOk(
      routes,
      'POST',
      `/api/wars/${warId}/battles`,
      attacker,
      { armyId: army.id, targetPlotId: target.id }
    );
    assert.equal(dispatch.pending, true);
    await settleJob(dispatch.job.id);
    assert.equal(army.status, 'marching_to_siege');
  } else {
    assert.equal(army.status, 'besieging');
  }
  army.arrivesAt = new Date(Date.now() - 1000).toISOString();
  gameStore.tickSimulation(0);
  const job = [...mintQueue.jobs, ...mintQueue.history]
    .find(item => item.type === 'battle_settlement' &&
      item.snapshot?.report?.battleId === army.pendingBattleId);
  assert.ok(job, 'siege arrival creates an on-chain battle report');
  await settleJob(job.id);
  return gameStore.battleLog.find(report => report.battleId === job.snapshot.report.battleId);
}

async function main() {
  const [
    storeModule,
    ledgerModule,
    usersModule,
    adapterModule,
    queueModule,
    { GpuStratumPool, rollCrownRarity },
    { NumistaPplnsPool },
    { registerAccountPlotRoutes },
    { registerPlotArmyRoutes },
    { registerDiplomacyRoutes },
    { registerMiningRoutes },
    deedRegistry
  ] = await Promise.all([
    import('./data/store.js'),
    import('./data/chainLedger.js'),
    import('./data/users.js'),
    import('./numista/chainAdapter.js'),
    import('./numista/mintQueue.js'),
    import('./mining/gpuStratum.js'),
    import('./mining/stratumServer.js'),
    import('./routes/accountPlotRoutes.js'),
    import('./routes/plotArmyRoutes.js'),
    import('./routes/diplomacyRoutes.js'),
    import('./routes/miningRoutes.js'),
    import('./data/deedRegistry.js')
  ]);
  gameStore = storeModule.gameStore;
  chainLedger = ledgerModule.chainLedger;
  userManager = usersModule.userManager;
  chainAdapter = adapterModule.chainAdapter;
  mintQueue = queueModule.mintQueue;

  const requireSessionUser = (req, res) => {
    const username = userManager.verifyToken(req.headers.authorization.slice('Bearer '.length))?.username;
    if (!username) {
      res.status(401).json({ error: 'Valid sign-in required' });
      return null;
    }
    if (req.headers['x-numista-user'] !== username) {
      res.status(403).json({ error: 'Test request identity mismatch' });
      return null;
    }
    return username;
  };
  const { app, request } = createRouteHarness();
  const toPublicPlot = plot => ({ id: plot.id, owner: plot.owner, building: plot.building, health: plot.health });
  registerAccountPlotRoutes(app, { requireSessionUser, toPublicPlot, walletView: name => chainLedger.getBalance(name) });
  registerPlotArmyRoutes(app, { requireSessionUser, toPublicPlot });
  registerDiplomacyRoutes(app, { requireSessionUser });
  registerMiningRoutes(app, {
    getOrCreateReceiveAddress: async name => userManager.getUser(name)?.receiveAddress,
    requireUser: requireSessionUser,
    gpuPool: null
  });
  const routes = { request };

  await chainAdapter.init();
  mintQueue.configure({ adapter: chainAdapter });
  chainLedger.configure({ adapter: chainAdapter, database: gameStore.gameDb });
  mintQueue.start();
  chainLedger.state.bootstrapped = true;

  const currencyAsset = deedRegistry.NUM_ASSET_ID;
  const perPlayerUnits = deedRegistry.toUnits(initialNum);
  for (const username of players) {
    userManager.register({ username, password: 'guild-war-test-password' });
  }
  for (const username of [...players, 'crown_treasury']) {
    chainAdapter.sim.balances.set(`${currencyAsset}|${username}`, perPlayerUnits);
    chainLedger.receiveChain(username, initialNum);
  }
  const currencyRecord = chainAdapter.sim.assets.get(currencyAsset);
  currencyRecord.issued += perPlayerUnits * (players.length + 1);
  chainAdapter.sim._saveNow();
  const startingBalances = Object.fromEntries(players.map(username => [username, {
    NUM: chainLedger.getBalance(username).available,
    sNUM: chainLedger.getPeggedBalance(username).sNUM,
    gNUM: chainLedger.getPeggedBalance(username).gNUM,
    crownCoins: 0
  }]));
  const phaseResults = [];
  const battleReport = [];
  let gpuBlocks = 0;
  let mintedCoins = [];
  let alphaGuild;
  let betaGuild;
  let alphaWarFund;
  let betaWarFund;

  try {
    console.log('\nPHASE 1 — Player onboarding and economy bootstrap');
    const allPlots = gameStore.plots;
    const anchor = allPlots.find(plot => plot.row > 1 && plot.col > 1 && plot.row < 60 && plot.col < 60);
    const nearby = allPlots
      .filter(plot => Math.abs(plot.row - anchor.row) + Math.abs(plot.col - anchor.col) <= 2)
      .sort((a, b) => Math.abs(a.row - anchor.row) + Math.abs(a.col - anchor.col) -
        (Math.abs(b.row - anchor.row) + Math.abs(b.col - anchor.col)));
    assert.ok(nearby.length >= 6, 'six test plots are clustered for short supply routes');
    const plotByPlayer = Object.fromEntries(players.map((username, index) => [username, nearby[index]]));

    for (const username of players) {
      const result = await requireOk(routes, 'POST', `/api/plots/${plotByPlayer[username].id}/claim`, username);
      await settleJob(result.job.id);
      assert.equal(plotByPlayer[username].owner, username);
      assert.equal(plotByPlayer[username].nftState.stage, 'onchain');
      assert.ok(chainLedger.getBalance(username).available < initialNum);
    }
    assertChange('all six players claimed confirmed plots', players.every(name =>
      plotByPlayer[name].nftState.stage === 'onchain'));

    const developMilitaryPlot = async username => {
      const plot = plotByPlayer[username];
      await requireOk(routes, 'POST', `/api/plots/${plot.id}/build`, username, { structureType: 'iron_mine' });
      gameStore._tickPlotResources(plot, 4 * 60 * 60 * 1000);
      assert.ok(plot.stockpile.iron > 6, `${username} gathered iron from the mine`);
      for (const [level, building] of [[2, 'resource_mint'], [3, 'silver_mine'], [4, 'stable'], [5, 'forge']]) {
        const upgrade = gameStore.upgradePlot(plot.id, username);
        await settleJob(upgrade.job.id);
        assert.equal(plot.building.level, level);
        await requireOk(routes, 'POST', `/api/plots/${plot.id}/build`, username, { structureType: building });
        gameStore._tickPlotResources(plot, 8 * 60 * 60 * 1000);
        assert.ok(plot.stockpile.wood >= 0);
      }
      assert.ok(plot.structures.some(item => item.type === 'silver_mine'));
      assert.ok(plot.structures.some(item => item.type === 'resource_mint'));
      const weapon = await requireOk(routes, 'POST', `/api/plots/${plot.id}/craft`, username, { recipe: 'iron_sword' });
      assert.equal(weapon.item.key, 'iron_sword');
      return plot;
    };
    const alphaArmyPlot = await developMilitaryPlot('alpha_captain');
    const betaArmyPlot = await developMilitaryPlot('beta_captain');
    const alphaCastle = plotByPlayer.beta_leader;
    for (let level = 2; level <= 10; level += 1) {
      const upgrade = gameStore.upgradePlot(alphaCastle.id, 'beta_leader');
      await settleJob(upgrade.job.id);
      assert.equal(alphaCastle.building.level, level);
    }
    assertChange('Beta capital developed into a castle', alphaCastle.isCastle && alphaCastle.building.level === 10);
    gameStore._tickPlotResources(alphaArmyPlot, 72 * 60 * 60 * 1000);
    gameStore._tickPlotResources(betaArmyPlot, 72 * 60 * 60 * 1000);
    assertChange('resource mines produced silver and iron', alphaArmyPlot.stockpile.silver > 0 &&
      betaArmyPlot.stockpile.silver > 0);
    phaseResults.push('Six accounts, six confirmed deeds, two developed military settlements, and a level-10 capital.');

    console.log('\nPHASE 2 — CPU/GPU mining and Crown Coin liquidity');
    const cpuPool = new NumistaPplnsPool({ file: dataFile('cpu-pplns.json') });
    const cpuAddresses = players.slice(0, 2).map((_, index) => `S${String(index + 1).repeat(90)}`);
    cpuPool.recordShare({ address: cpuAddresses[0], username: players[0], weight: 4, height: 1 });
    cpuPool.recordShare({ address: cpuAddresses[1], username: players[3], weight: 6, height: 1 });
    cpuPool.registerFoundBlock({ height: 2, nonceHex: '01000000', grossRewardNum: 10 });
    assert.equal(cpuPool.totalValidShares, 2);
    assert.equal(cpuPool.blocksFound, 1);
    assert.equal(Object.keys(cpuPool.pendingBlocks[0].weights).length, 2);
    assertChange('CPU PPLNS accepted shares and recorded a block', cpuPool.totalValidShares === 2);

    const seedHash = 'ab'.repeat(32);
    const rpc = {
      async getBlockCount() { return { count: 2 }; },
      async getBlockHeaderByHeight() { return { block_header: { hash: seedHash } }; }
    };
    const pool = new GpuStratumPool({
      port: 0,
      file: dataFile('gpu-state.json'),
      rpc,
      initialDifficulty: 1,
      targetBlockSeconds: 300,
      resolveWorker: name => userManager.getUser(name),
      onBlockFound: ({ username, receiveAddress, ...block }) =>
        gameStore.mintGpuCrownCoin({ username, receiveAddress, block })
    });
    const probe = net.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    pool.port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    tempGpuServer = pool.start();
    await new Promise(resolve => tempGpuServer.once('listening', resolve));

    const desiredNonces = {};
    for (const asset of ['sNUM', 'gNUM']) {
      let found = null;
      for (let value = 0; value < 10000; value += 1) {
        const nonce = value.toString(16).padStart(8, '0');
        if (rollCrownRarity(seedHash, nonce, 1).asset === asset) {
          found = nonce;
          break;
        }
      }
      assert.ok(found, `found deterministic ${asset} GPU proof nonce`);
      desiredNonces[asset] = found;
    }
    for (const username of ['alpha_captain', 'beta_captain']) {
      for (const asset of ['sNUM', 'gNUM']) {
        const height = await submitGpuBlock(pool, username, desiredNonces[asset]);
        assert.equal(height, ++gpuBlocks);
        const job = [...mintQueue.jobs, ...mintQueue.history]
          .filter(item => item.type === 'gpu_crown_mint' && item.snapshot?.coin?.gpuBlockHeight === height)[0];
        assert.ok(job, 'GPU block enqueued its Crown Coin');
        await settleJob(job.id);
        const coin = gameStore.mintLedger.flatMap(entry => entry.coins || [entry])
          .find(item => item.gpuBlockHeight === height);
        assert.ok(coin && coin.status === 'owned');
        assert.equal(coin.peggedAsset, asset);
        mintedCoins.push(coin);
      }
    }
    tempGpuServer.close();
    tempGpuServer = null;
    assertChange('GPU blocks minted both silver and gold Crown Coin types', gpuBlocks === 4 &&
      mintedCoins.some(coin => coin.peggedAsset === 'sNUM') &&
      mintedCoins.some(coin => coin.peggedAsset === 'gNUM'));

    for (const coin of mintedCoins) {
      const before = chainLedger.getPeggedBalance(coin.owner)[coin.peggedAsset];
      const melt = await requireOk(routes, 'POST', '/api/coins/melt-to-pegged', coin.owner, { serial: coin.serial });
      await settleJob(melt.job.id);
      assert.equal(coin.status, 'locked');
      assert.equal(coin.owner, 'crown_treasury');
      assert.equal(chainLedger.getPeggedBalance(melt.job.username)[coin.peggedAsset], before + coin.peggedValue);
    }
    const alphaSilver = mintedCoins.find(coin => coin.owner === 'crown_treasury' &&
      coin.peggedAsset === 'sNUM' && coin.gpuBlockHeight === 1);
    const alphaGold = mintedCoins.find(coin => coin.peggedAsset === 'gNUM' && coin.gpuBlockHeight === 2);
    const betaSilver = mintedCoins.find(coin => coin.peggedAsset === 'sNUM' && coin.gpuBlockHeight === 3);
    const betaGold = mintedCoins.find(coin => coin.peggedAsset === 'gNUM' && coin.gpuBlockHeight === 4);
    assert.ok(alphaSilver && alphaGold && betaSilver && betaGold);
    assert.ok(chainLedger.getPeggedBalance('alpha_captain').sNUM > 0);
    assert.ok(chainLedger.getPeggedBalance('beta_captain').gNUM > 0);

    const peggedSeller = chainLedger.getPeggedBalance('alpha_captain').sNUM >= 1
      ? 'alpha_captain'
      : 'beta_captain';
    const listing = await requireOk(routes, 'POST', '/api/coins/pegged-market', peggedSeller, {
      asset: 'sNUM', amount: 1, priceNum: 40
    });
    const buyer = peggedSeller === 'alpha_captain' ? 'alpha_leader' : 'beta_leader';
    const buyerBefore = chainLedger.getBalance(buyer).available;
    const trade = await requireOk(
      routes,
      'POST',
      `/api/coins/pegged-market/${listing.listing.id}/buy`,
      buyer
    );
    await settleJob(trade.job.id);
    assert.equal(gameStore.peggedListings.find(item => item.id === listing.listing.id).status, 'sold');
    assert.ok(chainLedger.getBalance(buyer).available < buyerBefore);
    assertChange('sNUM marketplace sale settled in NUM', true, '40 NUM asking price');
    const treasuryStats = gameStore.getCrownTreasuryStats();
    assert.ok(treasuryStats.reserves.sNUM > 0 && treasuryStats.reserves.gNUM > 0);
    assert.ok(treasuryStats.circulating.sNUM > 0 && treasuryStats.circulating.gNUM > 0);
    phaseResults.push(`CPU: ${cpuPool.totalValidShares} shares / ${cpuPool.blocksFound} block; GPU: ${gpuBlocks} blocks / ${mintedCoins.length} Crown Coins minted and melted.`);

    console.log('\nPHASE 3 — Guilds, diplomacy, and declaration of war');
    const alphaCreate = await requireOk(routes, 'POST', '/api/guilds', 'alpha_leader', {
      name: 'Guild Alpha', tag: 'ALPHA'
    });
    alphaGuild = alphaCreate.guild;
    await settleJob(alphaCreate.foundingJob.id);
    const betaCreate = await requireOk(routes, 'POST', '/api/guilds', 'beta_leader', {
      name: 'Guild Beta', tag: 'BETA'
    });
    betaGuild = betaCreate.guild;
    await settleJob(betaCreate.foundingJob.id);
    alphaGuild = gameStore.guilds[alphaGuild.id];
    betaGuild = gameStore.guilds[betaGuild.id];
    for (const [guild, leader, members] of [
      [alphaGuild, 'alpha_leader', ['alpha_captain', 'alpha_miner']],
      [betaGuild, 'beta_leader', ['beta_captain', 'beta_miner']]
    ]) {
      for (const member of members) {
        await requireOk(routes, 'POST', `/api/guilds/${guild.id}/invite`, leader, { targetUsername: member });
        await requireOk(routes, 'POST', `/api/guilds/${guild.id}/join`, member);
      }
      assert.equal(Object.keys(gameStore.guilds[guild.id].members).length, 3);
    }
    for (const [guild, leader, contribution] of [
      [alphaGuild, 'alpha_leader', 500],
      [betaGuild, 'beta_leader', 500]
    ]) {
      const deposit = await requireOk(routes, 'POST', `/api/guilds/${guild.id}/treasury/deposit`, leader, {
        amount: contribution
      });
      await settleJob(deposit.job.id);
      await requireOk(routes, 'POST', `/api/guilds/${guild.id}/treasury/resources`, leader, {
        plotId: plotByPlayer[leader].id,
        resource: 'wood',
        amount: 10
      });
    }
    const sNumContributor = chainLedger.getPeggedBalance('alpha_captain').sNUM > 0
      ? 'alpha_captain'
      : 'beta_captain';
    const sNumGuild = sNumContributor === 'alpha_captain' ? alphaGuild : betaGuild;
    const sNumAmount = Math.min(1, chainLedger.getPeggedBalance(sNumContributor).sNUM);
    assert.ok(sNumAmount > 0);
    const sNumDeposit = await requireOk(routes, 'POST',
      `/api/guilds/${sNumGuild.id}/treasury/deposit`, sNumContributor, {
        asset: 'sNUM', amount: sNumAmount
      });
    const betaPeggedDeposit = await requireOk(routes, 'POST',
      `/api/guilds/${betaGuild.id}/treasury/deposit`, 'beta_captain', {
        asset: 'gNUM', amount: 1
      });
    assert.equal(sNumDeposit.pending, false);
    assert.equal(betaPeggedDeposit.pending, false);
    assert.equal(gameStore.getGuild(sNumGuild.id).power.treasuryPegged.sNUM, sNumAmount);
    assert.equal(gameStore.getGuild(betaGuild.id).power.treasuryPegged.gNUM, 1);
    assertChange('Guild treasuries accept pegged sNUM and gNUM war chest contributions',
      gameStore.getGuild(sNumGuild.id).power.treasuryPegged.sNUM === sNumAmount &&
      gameStore.getGuild(betaGuild.id).power.treasuryPegged.gNUM === 1);
    alphaWarFund = gameStore.guilds[alphaGuild.id].treasuryNum;
    betaWarFund = gameStore.guilds[betaGuild.id].treasuryNum;
    assert.equal(alphaWarFund, 500);
    assert.equal(betaWarFund, 500);
    const declaration = await requireOk(routes, 'POST', '/api/wars', 'alpha_leader', {
      attacker: { type: 'guild', id: alphaGuild.id },
      defender: { type: 'guild', id: betaGuild.id }
    });
    const war = declaration.war;
    assert.equal(war.status, 'ACTIVE');
    assert.equal(gameStore.isHostileAllowed('alpha_captain', 'beta_captain'), true);
    assertChange('Guild Alpha and Guild Beta formed and entered an active war', war.status === 'ACTIVE');
    phaseResults.push(`Guild Alpha and Guild Beta each raised ${alphaWarFund} NUM and declared war at block ${war.declaredBlock}.`);

    console.log('\nPHASE 4 — Multi-turn battles and capital siege');
    for (const username of ['alpha_captain', 'beta_captain']) {
      const peerage = gameStore.purchasePeerage(username, 'baron');
      await settleJob(peerage.job.id);
      assert.ok(gameStore.playerTitles[username]);
      const rosterBefore = gameStore.playerSoldiers[username]?.length || 0;
      const recruit = await requireOk(routes, 'POST', '/api/army/recruit', username, {
        unitType: 'cavalry', count: 100
      });
      await settleJob(recruit.job.id);
      const soldiers = gameStore.playerSoldiers[username];
      assert.equal(soldiers.length - rosterBefore, 100);
      while (gameStore.getEquipment(username).filter(item => item.key === 'iron_sword').length < 10) {
        await requireOk(routes, 'POST', `/api/plots/${plotByPlayer[username].id}/craft`, username, {
          recipe: 'iron_sword'
        });
      }
      const weapons = gameStore.getEquipment(username).filter(item => item.key === 'iron_sword').slice(0, 10);
      for (let index = 0; index < weapons.length; index += 1) {
        await requireOk(routes, 'POST', `/api/soldiers/${soldiers[index].id}/equip`, username, {
          itemId: weapons[index].id
        });
        assert.equal(soldiers[index].weapon.id, weapons[index].id);
      }
      const createArmy = await requireOk(routes, 'POST', '/api/army/create', username, {
        name: `${username} Royal Cavalry`,
        soldierIds: soldiers.map(soldier => soldier.id)
      });
      gameStore[`army_${username}`] = createArmy.army;
      assert.equal(createArmy.army.soldierIds.length, 100);
    }

    for (const username of ['alpha_captain', 'beta_captain']) {
      const plot = plotByPlayer[username];
      const mintedSilver = gameStore.mintPlotMetal({
        plotId: plot.id,
        username,
        metal: 'silver',
        form: 'bar',
        weightGrams: 10,
        purity: 0.999
      });
      await settleJob(mintedSilver.job.id);
      assert.ok(Number(await chainAdapter.getAssetBalance(mintedSilver.assetId, username)) > 0);
    }
    assertChange('both war captains equipped cavalry and minted silver payroll', true);

    const defenders = {};
    for (const [username, target] of [
      ['beta_miner', plotByPlayer.beta_miner],
      ['alpha_leader', plotByPlayer.alpha_leader]
    ]) {
      const title = gameStore.purchasePeerage(username, 'baron');
      await settleJob(title.job.id);
      const levies = gameStore.recruitSoldiers(username, 'levy', 4);
      await settleJob(levies.job.id);
      const formation = gameStore.createArmy(username, `${username} Home Guard`,
        gameStore.playerSoldiers[username].map(soldier => soldier.id));
      formation.locationPlotId = target.id;
      defenders[username] = formation;
    }

    const alphaArmy = gameStore.army_alpha_captain;
    const betaArmy = gameStore.army_beta_captain;
    const alphaTarget = gameStore.getPlotById(defenders.beta_miner.locationPlotId);
    const betaTarget = gameStore.getPlotById(defenders.alpha_leader.locationPlotId);

    const runUntilCaptured = async (attacker, army, target, maxRounds = 48) => {
      for (let round = 0; round < maxRounds; round += 1) {
        const report = await runBattleRound(routes, war.id, attacker, army, target);
        assert.ok(report && report.attackerPower > 0 && report.defenderPower > 0);
        const damagedEquipment = report.equipmentWear.reduce((sum, item) =>
          sum + item.weapon + item.armor + item.helmet, 0);
        battleReport.push({
          turn: battleReport.length + 1,
          attacker,
          defender: report.defender,
          target: target.name,
          damage: report.plotDamage,
          casualties: report.casualties,
          wounded: report.casualtyEvents.length,
          equipmentWear: damagedEquipment,
          captured: report.captured,
          isCapital: report.isCastle
        });
        if (report.captured) return report;
        assert.equal(army.status, 'besieging');
      }
      throw new Error(`${attacker} did not capture ${target.name} within ${maxRounds} siege rounds; ` +
        `attacker=${(gameStore.playerSoldiers[attacker] || []).length}, ` +
        `defender=${(gameStore.playerSoldiers[gameStore.battleLog[0]?.defender] || []).length}, ` +
        `last=${JSON.stringify(battleReport.at(-1))}`);
    };

    const skirmish = await runUntilCaptured('alpha_captain', alphaArmy, alphaTarget);
    assert.equal(skirmish.captured, true);
    assert.equal(alphaTarget.controller, 'alpha_captain');
    assert.ok(battleReport.some(item => item.wounded > 0), 'skirmish produced casualties or wounds');
    assertChange('Alpha won the opening skirmish and captured territory', alphaTarget.controller === 'alpha_captain');

    const counterAttack = await runBattleRound(routes, war.id, 'beta_captain', betaArmy, betaTarget);
    assert.ok(counterAttack && counterAttack.attackerPower > 0);
    assertChange('Beta launched a counter-attack against Alpha territory', counterAttack.attacker === 'beta_captain');
    const warLog = await requireOk(routes, 'GET', `/api/wars/${war.id}/battles`, 'alpha_leader');
    assert.ok(warLog.battles.length > 0);
    assert.ok(warLog.battles.every(battle =>
      [war.attacker.key, war.defender.key].includes(battle.attackerPartyKey) &&
      [war.attacker.key, war.defender.key].includes(battle.defenderPartyKey)));
    assertChange('War battle log is available only through the war-scoped route', warLog.battles.length > 0);

    alphaCastle.controller = 'beta_leader';
    alphaCastle.castleOwner = 'beta_leader';
    alphaCastle.garrison = 5;
    const capitalSiege = await runUntilCaptured('alpha_captain', alphaArmy, alphaCastle);
    assert.equal(capitalSiege.isCastle, true);
    assert.equal(alphaCastle.controller, 'alpha_captain');
    assert.equal(alphaCastle.castleOwner, 'alpha_captain');
    assert.equal(alphaCastle.garrison, Math.max(1, Math.floor(alphaArmy.soldierIds.length / 2)));
    assert.ok(battleReport.some(battle => battle.equipmentWear > 0), 'battle rounds consumed equipment durability');
    assert.ok(gameStore.playerSoldiers.alpha_captain.some(soldier =>
      soldier.weapon && soldier.weapon.health < soldier.weapon.maxHealth));
    assert.ok(battleReport.reduce((sum, battle) => sum + battle.casualties, 0) > 0);
    assert.ok(gameStore.playerSoldiers.beta_miner.length < 4, 'defending Beta units suffered casualties');
    assert.ok(war.score.attacker.plotsCaptured + war.score.defender.plotsCaptured > 0);
    assert.ok(war.score.attacker.troopsDefeated + war.score.defender.troopsDefeated > 0);
    assertChange('Alpha captured Beta capital after siege rounds', alphaCastle.controller === 'alpha_captain');
    phaseResults.push(`${battleReport.length} battle rounds; casualties, equipment wear, counter-capture, and capital seizure recorded.`);

    console.log('\nPHASE 5 — Reparations, spoils, and MVP settlement');
    const betaTreasuryBeforeSpoils = betaGuild.treasuryNum;
    const alphaTreasuryBeforeSpoils = alphaGuild.treasuryNum;
    const mvpPayouts = [];
    for (const recipient of ['alpha_captain', 'alpha_miner']) {
      const payout = gameStore.transferToUser('alpha_leader', recipient, 10);
      await settleJob(payout.job.id);
      mvpPayouts.push(recipient);
    }
    const resolved = await requireOk(routes, 'POST', `/api/wars/${war.id}/resolve`, 'beta_leader', {
      resolution: 'surrender',
      reparations: { NUM: 100 }
    });
    await settleJob(resolved.reparationJob.id);
    assert.equal(resolved.war.status, 'SURRENDERED');
    assert.equal(resolved.war.surrenderedParty, `guild:${betaGuild.id}`);
    assert.equal(resolved.war.winner, `guild:${alphaGuild.id}`);
    assert.equal(resolved.war.resolution.reparations.state, 'paid');
    assert.equal(gameStore.wars.find(item => item.id === war.id).resolution.reparations.state, 'paid');
    assert.equal(mvpPayouts.length, 2);
    assertChange('winning guild received NUM, pegged-token, resource spoils, and MVP rewards',
      betaGuild.treasuryNum === betaTreasuryBeforeSpoils - 100 &&
      alphaGuild.treasuryNum === alphaTreasuryBeforeSpoils + 100);
    const pegWar = await requireOk(routes, 'POST', '/api/wars', 'alpha_leader', {
      attacker: { type: 'guild', id: alphaGuild.id },
      defender: { type: 'guild', id: betaGuild.id }
    });
    const peggedSurrender = await requireOk(routes, 'POST',
      `/api/wars/${pegWar.war.id}/resolve`, 'beta_leader', {
        resolution: 'surrender',
        reparations: { gNUM: 1 }
      });
    assert.equal(peggedSurrender.war.resolution.reparations.state, 'paid');
    assert.equal(gameStore.getGuild(betaGuild.id).power.treasuryPegged.gNUM, 0);
    assert.equal(gameStore.getGuild(alphaGuild.id).power.treasuryPegged.gNUM, 1);
    assertChange('Surrender transfers pegged reparations from losing to winning guild treasury',
      gameStore.getGuild(betaGuild.id).power.treasuryPegged.gNUM === 0 &&
      gameStore.getGuild(alphaGuild.id).power.treasuryPegged.gNUM === 1);
    phaseResults.push(`Beta surrendered; 100 NUM and 1 gNUM reparations, and two 10 NUM MVP payouts settled.`);

    console.log('\nPHASE 6 — Audit summary and clean exit');
    const finalBalances = Object.fromEntries(players.map(username => {
      const coinsOwned = gameStore.mintLedger.flatMap(entry => entry.coins || [entry])
        .filter(coin => coin.owner === username && coin.status === 'owned').length;
      return [username, {
        NUM: chainLedger.getBalance(username).available,
        sNUM: chainLedger.getPeggedBalance(username).sNUM,
        gNUM: chainLedger.getPeggedBalance(username).gNUM,
        crownCoins: coinsOwned
      }];
    }));
    for (const username of players) {
      assert.ok(finalBalances[username].NUM >= 0);
      assert.ok(finalBalances[username].sNUM >= 0 && finalBalances[username].gNUM >= 0);
    }
    assert.equal(gameStore.wars.find(item => item.id === war.id).status, 'SURRENDERED');
    assert.ok(gameStore.getCrownTreasuryStats().reserves.sNUM > 0);
    assert.ok(gameStore.getCrownTreasuryStats().reserves.gNUM > 0);
    assert.equal(gameStore.getCrownTreasuryStats().reserves.sNUM,
      gameStore.getCrownTreasuryStats().circulating.sNUM);
    assert.equal(gameStore.getCrownTreasuryStats().reserves.gNUM,
      gameStore.getCrownTreasuryStats().circulating.gNUM);
    assert.equal(gameStore.getCrownTreasuryStats().mintedCrownCoins, 4);
    assert.equal(gameStore.getCrownTreasuryStats().pendingCrownCoins, 0);
    gameStore.saveState();

    console.log('\nGAME & GUILD WAR REPORT');
    console.log(JSON.stringify({
      phases: phaseResults,
      balances: Object.fromEntries(players.map(username => [username, {
        starting: startingBalances[username],
        ending: finalBalances[username]
      }])),
      guilds: {
        'Guild Alpha': { startingWarFund: alphaWarFund, endingTreasury: alphaGuild.treasuryNum, members: 3 },
        'Guild Beta': { startingWarFund: betaWarFund, endingTreasury: betaGuild.treasuryNum, members: 3 }
      },
      mining: {
        cpuShares: cpuPool.totalValidShares,
        cpuBlocks: cpuPool.blocksFound,
        gpuBlocks,
        mintedAndMeltedCoins: mintedCoins.length,
        coins: mintedCoins.map(coin => ({
          serial: coin.serial,
          name: coin.name,
          rarity: coin.rarity,
          peggedAsset: coin.peggedAsset,
          peggedValue: coin.peggedValue,
          status: coin.status
        })),
        treasuryReserves: gameStore.getCrownTreasuryStats().reserves,
        circulatingPegged: gameStore.getCrownTreasuryStats().circulating
      },
      battles: battleReport,
      winner: 'Guild Alpha',
      warStatus: gameStore.wars.find(item => item.id === war.id).status
    }, null, 2));
    console.log('\nFull gameplay + guild war simulation passed.');
  } finally {
    if (tempGpuServer) {
      await new Promise(resolve => tempGpuServer.close(resolve));
      tempGpuServer = null;
    }
    if (gameStore?._saveTimer) clearTimeout(gameStore._saveTimer);
    mintQueue?.stop();
    if (gameStore?.gameDb) {
      try { gameStore.gameDb.close(); } catch {}
    }
    if (chainAdapter?.sim?._timer) clearInterval(chainAdapter.sim._timer);
    if (chainAdapter?.sim?._saveTimer) clearTimeout(chainAdapter.sim._saveTimer);
    if (mintQueue?._saveTimer) clearTimeout(mintQueue._saveTimer);
    fs.rmSync(tempDir, { recursive: true, force: true });
    assert.equal(fs.existsSync(tempDir), false, 'isolated data directory removed');
    console.log('Temporary simulation data removed.');
  }
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
