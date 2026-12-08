// Hybrid consensus: stake-weighted PoS slot leaders + GPU PoW checkpoint provers.
//
//   slots  -> produced by a stake-weighted leader (PoS), ~400ms-2s each
//   epoch  -> every `slotsPerEpoch` slots a checkpoint is queued over the epoch-end state root
//   seal   -> a GPU prover solves the PoW over the checkpoint header (shares are counted per prover)
//   final  -> PoS validators attest; >= 2/3 of active stake finalizes the checkpoint
//   reward -> fees (+ optional emission) split PoS / PoW, the sealer gets a bonus + a Proof-of-GPU-Work NFT
//   anchor -> the finalized root is committed to L1 (tx_extra L2_STATE_ROOT)
import { EventEmitter } from 'node:events';
import { sha256, sha256hex, verify, isAddress } from './crypto.js';
import { checkShare, POW_ALGO } from './pow.js';

const ZERO_ROOT = '0'.repeat(64);

export const attestationMessage = (checkpointHash) => `numL2-attest:${checkpointHash}`;

export class HybridConsensus extends EventEmitter {
  constructor({ runtime, l1 = null, cfg }) {
    super();
    this.rt = runtime;
    this.l1 = l1;
    this.cfg = cfg;
    this.store = runtime.store;
    this.cp = this.store.misc('consensus') ?? { queue: [], lastCheckpointHash: runtime.chain.genesisHash, lastAnchored: null };
    this.shareSeen = new Set();
    this.timer = null;
    this._ticking = false;
  }
  #save() { this.store.setMisc('consensus', this.cp); }

  // ---------- PoS: leader schedule ----------
  eligibleValidators() {
    return this.rt.validators().filter((v) => BigInt(v.active) >= this.cfg.minValidatorStake)
      .sort((a, b) => (a.address < b.address ? -1 : 1));
  }
  leaderFor(slot) {
    const vals = this.eligibleValidators();
    if (!vals.length) return null;
    const total = vals.reduce((s, v) => s + BigInt(v.active), 0n);
    let pick = BigInt('0x' + sha256hex(this.cp.lastCheckpointHash, slot).slice(0, 16)) % total;
    for (const v of vals) {
      pick -= BigInt(v.active);
      if (pick < 0n) return v.address;
    }
    return vals.at(-1).address;
  }

  /** Produce the next slot and run epoch-boundary logic. */
  async tick() {
    if (this._ticking) return null;
    this._ticking = true;
    try {
      const slot = this.rt.slot + 1;
      const leader = this.leaderFor(slot);
      const block = this.rt.produceBlock(leader);
      if (leader) this.rt.store.put(`epstat/leader/${leader}`, (this.rt.store.get(`epstat/leader/${leader}`) ?? 0) + 1);
      if ((block.slot + 1) % this.cfg.slotsPerEpoch === 0) this.#queueCheckpoint(block);
      await this.#progress();
      this.emit('slot', block);
      return block;
    } finally {
      this._ticking = false;
    }
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch((e) => this.emit('error', e)), this.cfg.slotMs);
  }
  stop() { clearInterval(this.timer); this.timer = null; }

  // ---------- checkpoints ----------
  #queueCheckpoint(block) {
    const epoch = block.epoch;
    const header = sha256(`numL2-checkpoint`, block.stateRoot, String(epoch), this.cp.lastCheckpointHash).toString('hex');
    this.cp.queue.push({
      epoch, slot: block.slot, stateRoot: block.stateRoot, header, status: 'sealing',
      shares: {}, attestations: {}, sealedBy: null, powHash: null, feePool: this.rt.feePool().toString(),
    });
    this.rt.setFeePool(0n);
    this.#save();
    this.emit('job', this.currentJob());
  }
  get head() { return this.cp.queue[0] ?? null; }
  checkpoints() { return this.cp.queue; }

  /** Job handed to Stratum workers (null when no checkpoint awaits sealing). */
  currentJob() {
    const c = this.cp.queue.find((x) => x.status === 'sealing');
    if (!c) return null;
    return {
      jobId: `${c.epoch}:${c.header.slice(0, 8)}`, epoch: c.epoch, header: c.header, algo: POW_ALGO,
      shareDifficulty: this.cfg.powShareDifficulty.toString(), sealDifficulty: this.cfg.powSealDifficulty.toString(),
    };
  }

  /** Stratum share submission. Returns { accepted, sealed }. */
  submitShare({ jobId, nonce, prover }) {
    if (!isAddress(prover)) return { accepted: false, error: 'bad prover address' };
    const c = this.cp.queue.find((x) => x.status === 'sealing' && `${x.epoch}:${x.header.slice(0, 8)}` === jobId);
    if (!c) return { accepted: false, error: 'stale job' };
    const dupKey = `${jobId}:${nonce.toLowerCase()}`;
    if (this.shareSeen.has(dupKey)) return { accepted: false, error: 'duplicate share' };
    const share = checkShare(c.header, nonce, this.cfg.powShareDifficulty);
    if (!share.valid) return { accepted: false, error: 'low difficulty share' };
    this.shareSeen.add(dupKey);
    c.shares[prover] = (c.shares[prover] ?? 0) + 1;
    const seal = checkShare(c.header, nonce, this.cfg.powSealDifficulty);
    let sealed = false;
    if (seal.valid) {
      c.status = 'sealed';
      c.sealedBy = prover;
      c.powHash = seal.hash;
      c.nonce = nonce;
      sealed = true;
    }
    this.#save();
    if (sealed) this.#progress().catch((e) => this.emit('error', e));
    return { accepted: true, sealed, epoch: c.epoch };
  }

  // ---------- PoS finality ----------
  attest({ validator, epoch, signature }) {
    const c = this.cp.queue.find((x) => x.epoch === epoch);
    if (!c || c.status !== 'sealed') return { accepted: false, error: 'checkpoint is not awaiting attestation' };
    const v = this.rt.store.get(`stake/val/${validator}`);
    if (!v || BigInt(v.active) < this.cfg.minValidatorStake) return { accepted: false, error: 'not an active validator' };
    if (!verify(validator, attestationMessage(c.header), signature)) return { accepted: false, error: 'bad attestation signature' };
    c.attestations[validator] = signature;
    this.#save();
    this.#progress().catch((e) => this.emit('error', e));
    return { accepted: true };
  }
  #attestedStake(c) {
    return Object.keys(c.attestations).reduce((s, a) => s + BigInt(this.rt.store.get(`stake/val/${a}`)?.active ?? 0), 0n);
  }
  #finalityReached(c) {
    const vals = this.eligibleValidators();
    if (!vals.length) return true; // bootstrap phase: PoW alone secures checkpoints
    const total = vals.reduce((s, v) => s + BigInt(v.active), 0n);
    return this.#attestedStake(c) * 10000n >= total * BigInt(this.cfg.finalityThresholdBps);
  }

  async #progress() {
    while (this.cp.queue.length) {
      const c = this.cp.queue[0];
      if (c.status === 'sealing') return;
      if (c.status === 'sealed') {
        if (!this.#finalityReached(c)) return;
        this.#finalize(c);
      }
      if (c.status === 'finalized') {
        await this.#anchor(c);
        this.cp.queue.shift();
        this.#save();
      }
    }
  }

  #finalize(c) {
    c.status = 'finalized';
    c.finalizedSlot = this.rt.slot;
    this.cp.lastCheckpointHash = c.header;
    this.#distribute(c);
    this.#dropNft(c);
    this.#save();
    this.emit('finalized', c);
  }

  // ---------- rewards ----------
  #distribute(c) {
    const rt = this.rt;
    const pool = BigInt(c.feePool) + this.cfg.epochEmission;
    const split = this.cfg.rewardSplitBps;
    const posPool = (pool * BigInt(split.pos)) / BigInt(split.pos + split.pow);
    const powPool = pool - posPool;
    c.rewards = { pos: {}, pow: {}, sealBonus: this.cfg.sealBonus.toString() };
    const treasury = rt.chain.treasury;

    // fees are already in the fee pool (backed); emission is minted
    const feeBacked = BigInt(c.feePool);
    const pay = (to, amt, reason, bucket) => {
      if (amt <= 0n) return;
      bucket[to] = ((BigInt(bucket[to] ?? 0)) + amt).toString();
      rt.reward(to, amt, reason, { emitted: false });
    };

    // PoS: pro-rata by stake; validator commission, remainder to delegators.
    const vals = this.eligibleValidators();
    const totalStake = vals.reduce((s, v) => s + BigInt(v.active), 0n);
    let paidPos = 0n;
    for (const v of vals) {
      const share = (posPool * BigInt(v.active)) / totalStake;
      const commission = (share * BigInt(v.commissionBps)) / 10000n;
      pay(v.address, commission, `pos-commission:${c.epoch}`, c.rewards.pos);
      let paidDel = 0n;
      const dels = rt.delegations(v.address).filter((d) => BigInt(d.amount) > 0n);
      for (const d of dels) {
        const part = ((share - commission) * BigInt(d.amount)) / BigInt(v.active);
        pay(d.delegator, part, `pos-yield:${c.epoch}`, c.rewards.pos);
        paidDel += part;
      }
      paidPos += commission + paidDel;
    }
    pay(treasury, posPool - paidPos, `pos-dust:${c.epoch}`, c.rewards.pos);

    // PoW: pro-rata by valid shares; the sealer also gets a fixed bonus.
    const totalShares = Object.values(c.shares).reduce((s, n) => s + n, 0);
    let paidPow = 0n;
    if (totalShares > 0) {
      for (const [prover, n] of Object.entries(c.shares)) {
        const part = (powPool * BigInt(n)) / BigInt(totalShares);
        pay(prover, part, `pow-shares:${c.epoch}`, c.rewards.pow);
        paidPow += part;
      }
    }
    if (c.sealedBy) {
      pay(c.sealedBy, powPool - paidPow, `pow-dust:${c.epoch}`, c.rewards.pow);
      rt.reward(c.sealedBy, this.cfg.sealBonus, `pow-seal-bonus:${c.epoch}`);
    } else {
      pay(treasury, powPool - paidPow, `pow-dust:${c.epoch}`, c.rewards.pow);
    }
    c.rewards.feeBacked = feeBacked.toString();
    rt.store.list('epstat/').forEach(([k]) => rt.store.del(k));
  }

  /** Proof-of-GPU-Work Numista NFT: deterministic rarity roll + coin attributes from the PoW hash. */
  #dropNft(c) {
    const h = Buffer.from(c.powHash, 'hex');
    const roll = h.readUInt32BE(0) % 10000;
    const rarity = roll < 100 ? 'Legendary' : roll < 800 ? 'Epic' : roll < 2500 ? 'Rare' : 'Common';
    const metals = { Legendary: 'gold', Epic: 'platinum', Rare: 'silver', Common: 'copper' };
    const grades = ['G-4', 'VF-20', 'XF-40', 'AU-55', 'MS-63', 'MS-65', 'MS-67', 'MS-70'];
    const nft = this.rt.mintNftInternal({
      collectionId: this.rt.dropCollectionId, owner: c.sealedBy,
      metadataUri: `numl2://gpu-drop/${c.epoch}/${c.powHash.slice(0, 16)}`,
      attributes: {
        kind: 'proof-of-gpu-work', rarity, roll, epoch: c.epoch, powHash: c.powHash, algo: POW_ALGO, prover: c.sealedBy,
        numistaCatalogId: `N#${100000 + (h.readUInt16BE(4) % 90000)}`, metal: metals[rarity],
        weightG: 1 + (h[6] % 40), year: 1800 + (h[7] % 225), grade: grades[h[8] % grades.length],
      },
      creatorNonce: c.epoch,
    });
    c.dropMintId = nft.mintId;
  }

  // ---------- L1 anchoring ----------
  async #anchor(c) {
    // Anchor cadence is one L1 commitment per checkpoint epoch (tune slotsPerEpoch to change the interval).
    if (!this.l1) return;
    try {
      const a = await this.l1.anchorStateRoot({
        stateRoot: c.stateRoot, prevRoot: this.cp.lastAnchored?.stateRoot ?? ZERO_ROOT,
        epoch: c.epoch, slot: c.slot, checkpointHash: c.header,
      });
      const rec = { ...a, l2Epoch: c.epoch, checkpointHash: c.header, quorumStake: this.#attestedStake(c).toString() };
      this.cp.lastAnchored = { stateRoot: c.stateRoot, epoch: a.epoch, l2Epoch: c.epoch, slot: c.slot, txid: a.txid };
      this.store.db.prepare('INSERT OR REPLACE INTO anchors(epoch, json) VALUES(?, ?)').run(c.epoch, JSON.stringify(rec));
      c.anchorTx = a.txid;
      this.emit('anchored', rec);
    } catch (e) {
      c.anchorError = e.message;
      this.emit('anchor-error', e);
    }
  }
  anchors() { return this.store.db.prepare('SELECT json FROM anchors ORDER BY epoch DESC').all().map((r) => JSON.parse(r.json)); }
  lastAnchoredEpoch() { return this.cp.lastAnchored?.l2Epoch ?? -1; }
}
