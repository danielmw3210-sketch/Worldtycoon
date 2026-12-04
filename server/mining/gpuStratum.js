import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { dataPath } from '../data/dataPaths.js';
import { numistaRpc } from '../numista/rpc.js';
import { CONFIG } from '../config.js';

const RARITIES = [
  { metal: 'silver', tier: 'Common Crown Silver Coin', asset: 'sNUM', value: 1, weight: 5500 },
  { metal: 'silver', tier: 'Uncommon Crown Silver Coin', asset: 'sNUM', value: 5, weight: 2500 },
  { metal: 'silver', tier: 'Rare Crown Silver Coin', asset: 'sNUM', value: 15, weight: 1000 },
  { metal: 'gold', tier: 'Rare Crown Gold Coin', asset: 'gNUM', value: 1, weight: 700 },
  { metal: 'gold', tier: 'Epic Royal Gold Coin', asset: 'gNUM', value: 5, weight: 250 },
  { metal: 'gold', tier: 'Legendary Imperial Gold Coin', asset: 'gNUM', value: 25, weight: 50 }
];
const TOTAL_WEIGHT = RARITIES.reduce((sum, item) => sum + item.weight, 0);

export function sha256PowHash(header, nonce) {
  return crypto.createHash('sha256').update(`${header}:${nonce.toLowerCase()}`).digest('hex');
}

export function meetsGpuDifficulty(hashHex, difficulty) {
  if (!/^[a-f0-9]{64}$/i.test(String(hashHex))) return false;
  const diff = BigInt(Math.max(1, Math.floor(Number(difficulty) || 1)));
  return BigInt(`0x${hashHex}`) <= ((1n << 256n) - 1n) / diff;
}

export function rollCrownRarity(seedHash, nonce, height) {
  if (!/^[a-f0-9]{64}$/i.test(String(seedHash))) throw new Error('Provably fair seed must be a 32-byte block hash');
  const prefix = `${seedHash.toLowerCase()}:${String(nonce).toLowerCase()}:${Number(height)}`;
  const range = 1n << 256n;
  const limit = range - (range % BigInt(TOTAL_WEIGHT));
  let counter = 0;
  let digest;
  let value;
  do {
    digest = crypto.createHash('sha256').update(`${prefix}:${counter++}`).digest();
    value = BigInt(`0x${digest.toString('hex')}`);
  } while (value >= limit);
  const roll = Number(value % BigInt(TOTAL_WEIGHT));
  let cursor = 0;
  for (const rarity of RARITIES) {
    cursor += rarity.weight;
    if (roll < cursor) return { ...rarity, roll, seedHash: seedHash.toLowerCase(), digest: digest.toString('hex') };
  }
  throw new Error('Rarity roll fell outside its configured weight table');
}

function validWorkerName(value) {
  return typeof value === 'string' && /^[a-z0-9_.-]{3,32}$/i.test(value);
}

export class GpuStratumPool {
  constructor({
    port = CONFIG.GPU_STRATUM.PORT,
    file = process.env.GPU_STRATUM_FILE || dataPath('gpuStratum.json'),
    rpc = numistaRpc,
    resolveWorker,
    onBlockFound,
    targetBlockSeconds = CONFIG.GPU_STRATUM.TARGET_BLOCK_SECONDS,
    initialDifficulty = CONFIG.GPU_STRATUM.INITIAL_BLOCK_DIFFICULTY
  } = {}) {
    this.port = port;
    this.file = file;
    this.rpc = rpc;
    this.resolveWorker = resolveWorker || (name => ({ username: name.toLowerCase() }));
    this.onBlockFound = onBlockFound || (async () => { throw new Error('GPU block reward handler is not configured'); });
    const targetSeconds = Number(targetBlockSeconds);
    this.targetBlockSeconds = Math.max(300, Math.min(600, Number.isFinite(targetSeconds) ? targetSeconds : 600));
    const difficulty = Number(initialDifficulty);
    this.blockDifficulty = Math.max(1, Math.floor(Number.isFinite(difficulty) ? difficulty : 100000));
    this.round = { startedAt: new Date().toISOString(), shares: 0 };
    this.workers = {};
    this.blocks = [];
    this.totalBlocks = 0;
    this.totalShares = 0;
    this.sockets = new Map();
    this.jobs = new Map();
    this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.file)) return;
      const state = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const savedDifficulty = Number(state.blockDifficulty);
      this.blockDifficulty = Math.max(1, Math.floor(Number.isFinite(savedDifficulty) && savedDifficulty > 0 ? savedDifficulty : this.blockDifficulty));
      this.round = state.round && typeof state.round === 'object' ? state.round : this.round;
      this.workers = state.workers && typeof state.workers === 'object' ? state.workers : {};
      this.blocks = Array.isArray(state.blocks) ? state.blocks.slice(0, 100) : [];
      this.totalBlocks = Math.max(0, Number(state.totalBlocks) || this.blocks.length);
      this.totalShares = Math.max(0, Number(state.totalShares) || 0);
    } catch (err) {
      console.warn('[gpu-stratum] Could not load state:', err.message);
    }
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({
        savedAt: new Date().toISOString(),
        blockDifficulty: this.blockDifficulty,
        round: this.round,
        workers: this.workers,
        blocks: this.blocks.slice(0, 100),
        totalBlocks: this.totalBlocks,
        totalShares: this.totalShares
      }, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn('[gpu-stratum] Could not save state:', err.message);
    }
  }

  async _seed() {
    const count = Number((await this.rpc.getBlockCount()).count);
    if (!Number.isInteger(count) || count < 1) throw new Error('Numista has no confirmed block to seed GPU work');
    const height = count - 1;
    const header = (await this.rpc.getBlockHeaderByHeight(height)).block_header;
    if (!/^[a-f0-9]{64}$/i.test(String(header?.hash || ''))) throw new Error('Numista returned an invalid seed block hash');
    return { height, hash: header.hash.toLowerCase() };
  }

  async _newJob() {
    const seed = await this._seed();
    const id = crypto.randomUUID();
    const data = `${seed.hash}:${seed.height}:${id}`;
    const job = { id, data, ...seed, difficulty: this.blockDifficulty, nonces: new Set() };
    this.jobs.set(id, job);
    while (this.jobs.size > 100) this.jobs.delete(this.jobs.keys().next().value);
    return job;
  }

  async _sendJob(socket, miner) {
    const job = await this._newJob();
    miner.currentJob = job.id;
    socket.write(`${JSON.stringify({ id: null, method: 'job', params: {
      job_id: job.id, data: job.data, height: job.height,
      share_difficulty: miner.shareDifficulty, block_difficulty: job.difficulty,
      algorithm: 'sha256'
    } })}\n`);
  }

  _reply(socket, id, result, error) {
    if (socket.destroyed) return;
    socket.write(`${JSON.stringify(error
      ? { id, error: { code: -1, message: error } }
      : { id, result })}\n`);
  }

  async _login(socket, request) {
    const parts = String(request.params?.login || '').split('.');
    let player = null;
    let workerName = 'worker';
    for (let split = parts.length; split > 0; split -= 1) {
      const candidate = this.resolveWorker(parts.slice(0, split).join('.'));
      if (!candidate?.username) continue;
      const candidateWorker = parts.slice(split).join('.') || 'worker';
      if (!validWorkerName(candidateWorker)) break;
      player = candidate;
      workerName = candidateWorker;
      break;
    }
    if (!player) {
      this._reply(socket, request.id, null, 'Login must be a Worldtycoon username or receive address, optionally followed by .worker');
      socket.end();
      return;
    }
    const job = await this._newJob();
    const workerKey = `${player.username.toLowerCase()}.${workerName.toLowerCase()}`;
    this.workers[workerKey] ||= { username: player.username.toLowerCase(), workerName, hashrate: 0, acceptedShares: 0, lastShareAt: 0, shareDifficulty: Math.max(1, Math.floor(this.blockDifficulty / 64)) };
    const miner = { username: player.username.toLowerCase(), workerName, workerKey, rpcId: crypto.randomUUID(), currentJob: job.id, invalid: 0, shareDifficulty: this.workers[workerKey].shareDifficulty };
    this.sockets.set(socket, miner);
    this._reply(socket, request.id, { id: miner.rpcId, status: 'OK', job: {
      job_id: job.id, data: job.data, height: job.height,
      share_difficulty: miner.shareDifficulty, block_difficulty: job.difficulty,
      algorithm: 'sha256'
    } });
  }

  async _submit(socket, request) {
    const miner = this.sockets.get(socket);
    if (!miner || request.params?.id !== miner.rpcId) return this._reply(socket, request.id, null, 'Unauthenticated');
    const nonce = String(request.params?.nonce || '').toLowerCase();
    const job = this.jobs.get(String(request.params?.job_id || ''));
    if (!job || job.id !== miner.currentJob) return this._reply(socket, request.id, null, 'Invalid or expired job');
    if (!/^(?:[a-f0-9]{8}|[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/.test(nonce)) {
      return this._reply(socket, request.id, null, 'Nonce must be 4, 8, 16, or 32 bytes of hex');
    }
    if (job.nonces.has(nonce)) return this._reply(socket, request.id, null, 'Duplicate share');
    job.nonces.add(nonce);
    const hash = sha256PowHash(job.data, nonce);
    if (request.params?.result && String(request.params.result).toLowerCase() !== hash) {
      miner.invalid += 1;
      this._reply(socket, request.id, null, 'Hash result does not match submitted nonce');
      if (miner.invalid >= 20) socket.destroy();
      return;
    }
    if (!meetsGpuDifficulty(hash, miner.shareDifficulty)) return this._reply(socket, request.id, null, 'Low difficulty share');

    const now = Date.now();
    const state = this.workers[miner.workerKey];
    const previousDifficulty = miner.shareDifficulty;
    if (state.lastShareAt) {
      const elapsed = Math.max(1, (now - state.lastShareAt) / 1000);
      const rate = state.shareDifficulty / elapsed;
      state.hashrate = state.hashrate ? state.hashrate * 0.7 + rate * 0.3 : rate;
      const desired = Math.max(1, Math.round(state.hashrate * 15));
      state.shareDifficulty = Math.max(1, Math.min(state.shareDifficulty * 4, Math.max(state.shareDifficulty / 4, desired)));
    }
    state.lastShareAt = now;
    state.acceptedShares += 1;
    state.shareDifficulty = Math.max(1, Math.floor(state.shareDifficulty));
    miner.shareDifficulty = state.shareDifficulty;
    miner.invalid = 0;
    this.totalShares += 1;
    this.round.shares += 1;
    this._save();

    let block = null;
    if (meetsGpuDifficulty(hash, job.difficulty)) {
      block = await this._recordBlock({ miner, job, nonce, hash });
    } else if (miner.shareDifficulty !== previousDifficulty) {
      socket.write(`${JSON.stringify({ id: null, method: 'set_difficulty', params: { difficulty: miner.shareDifficulty } })}\n`);
      await this._sendJob(socket, miner);
    }
    this._reply(socket, request.id, { status: 'OK', block: block?.height || null });
  }

  async _recordBlock({ miner, job, nonce, hash }) {
    const chainSeed = await this._seed();
    const height = this.totalBlocks + 1;
    const rarity = rollCrownRarity(chainSeed.hash, nonce, chainSeed.height);
    const reward = await this.onBlockFound({
      username: miner.username,
      receiveAddress: this.resolveWorker(miner.username)?.receiveAddress?.address || null,
      nonce,
      hash,
      height,
      chainHeight: chainSeed.height,
      seedHash: chainSeed.hash,
      rarity
    });
    const block = {
      height, username: miner.username, workerName: miner.workerName, nonce, hash,
      chainHeight: chainSeed.height, seedHash: chainSeed.hash,
      rarity: rarity.tier, metal: rarity.metal, asset: rarity.asset,
      value: rarity.value, coinSerial: reward?.coin?.serial || null,
      mintJobId: reward?.job?.id || null, foundAt: new Date().toISOString()
    };
    this.blocks.unshift(block);
    this.totalBlocks += 1;
    this.round = { startedAt: new Date().toISOString(), shares: 0 };
    const rate = Object.values(this.workers).reduce((sum, worker) =>
      Date.now() - Number(worker.lastShareAt || 0) <= 120000 ? sum + (Number(worker.hashrate) || 0) : sum, 0);
    if (rate > 0) this.blockDifficulty = Math.max(1, Math.round(rate * this.targetBlockSeconds));
    this._save();
    this.jobs.clear();
    for (const [socket, worker] of this.sockets) {
      if (!socket.destroyed) this._sendJob(socket, worker).catch(err =>
        console.warn('[gpu-stratum] Could not refresh worker job:', err.message));
    }
    return block;
  }

  getStats({ treasuryStats = {} } = {}) {
    const workers = Object.values(this.workers).filter(worker => Date.now() - Number(worker.lastShareAt || 0) <= 120000);
    return {
      enabled: true,
      algorithm: 'sha256',
      network: 'game-sidecar',
      port: this.port,
      hashrate: Math.round(workers.reduce((sum, worker) => sum + (Number(worker.hashrate) || 0), 0)),
      currentDifficulty: this.blockDifficulty,
      round: this.round,
      blocksFound: this.totalBlocks,
      recentWinners: this.blocks.slice(0, 20),
      mintedCrownCoins: Number(treasuryStats.mintedCrownCoins) || 0,
      pendingCrownCoins: Number(treasuryStats.pendingCrownCoins) || 0,
      circulating: treasuryStats.circulating || { sNUM: 0, gNUM: 0 },
      treasuryReserves: treasuryStats.reserves || { sNUM: 0, gNUM: 0 },
      workers: workers.length
    };
  }

  start() {
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) throw new Error('GPU_STRATUM_PORT must be between 1 and 65535');
    const server = net.createServer(socket => {
      let buffer = '';
      socket.setTimeout(10 * 60 * 1000, () => socket.destroy());
      socket.on('data', chunk => {
        buffer += chunk.toString('utf8');
        if (buffer.length > 65536) return socket.destroy();
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          let request;
          try { request = JSON.parse(line); } catch { this._reply(socket, null, null, 'Invalid JSON request'); continue; }
          const action = request.method === 'login'
            ? this._login(socket, request)
            : request.method === 'submit'
              ? this._submit(socket, request)
              : Promise.resolve(this._reply(socket, request.id, { status: 'OK' }));
          action.catch(err => {
            console.warn('[gpu-stratum] Request failed:', err.message);
            this._reply(socket, request.id, null, err.message);
          });
        }
      });
      socket.on('close', () => this.sockets.delete(socket));
      socket.on('error', () => this.sockets.delete(socket));
    });
    server.on('error', err => console.warn('[gpu-stratum] Cannot listen:', err.message));
    server.listen(this.port, '0.0.0.0', () => console.log(`[gpu-stratum] GPU-friendly SHA-256 sidecar listening on tcp://0.0.0.0:${this.port}`));
    server.pool = this;
    return server;
  }
}

export { RARITIES as CROWN_COIN_RARITIES };
