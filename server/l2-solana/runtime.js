// Solana-style transparent L2 runtime: accounts, native programs, slots/blocks, Merkle state root.
// All state lives in one SQLite key/value table so a savepoint gives per-transaction atomicity.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { worldtycoonProgram } from './game.js';
import {
  sha256hex, canonical, verify, isAddress, derivePda, merkleRoot, merkleProof, toAddress,
} from './crypto.js';

export const NATIVE = 'L2-NUM';
export const PROGRAMS = { GAME: 'Worldtycoon', SYSTEM: 'System', TOKEN: 'Token', NFT: 'MetaplexNft', STAKE: 'Stake', BRIDGE: 'Bridge' };
export const STAKE_POOL = derivePda(PROGRAMS.STAKE, ['pool']);
export const BRIDGE_VAULT = derivePda(PROGRAMS.BRIDGE, ['vault']);

export class TxError extends Error {}
const fail = (msg) => { throw new TxError(msg); };
const big = (v, what = 'amount') => {
  try {
    const n = BigInt(v);
    if (n < 0n) fail(`${what} must not be negative`);
    return n;
  } catch (e) { if (e instanceof TxError) throw e; return fail(`${what} is not an integer`); }
};

export class Store {
  constructor(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = new DatabaseSync(file);
    if (file !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    } else {
      this.db.exec('PRAGMA busy_timeout = 5000;');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS blocks(slot INTEGER PRIMARY KEY, hash TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS txs(hash TEXT PRIMARY KEY, slot INTEGER NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tx_addr(addr TEXT NOT NULL, slot INTEGER NOT NULL, hash TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS tx_addr_idx ON tx_addr(addr, slot);
      CREATE TABLE IF NOT EXISTS anchors(epoch INTEGER PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS misc(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    `);
    this.s = {
      get: this.db.prepare('SELECT value FROM kv WHERE key = ?'),
      put: this.db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
      del: this.db.prepare('DELETE FROM kv WHERE key = ?'),
      list: this.db.prepare('SELECT key, value FROM kv WHERE key >= ? AND key < ? ORDER BY key'),
      all: this.db.prepare('SELECT key, value FROM kv ORDER BY key'),
    };
    this.sp = 0;
  }
  get(key) { const r = this.s.get.get(key); return r ? JSON.parse(r.value) : null; }
  put(key, obj) { this.s.put.run(key, JSON.stringify(obj)); }
  del(key) { this.s.del.run(key); }
  list(prefix) {
    return this.s.list.all(prefix, prefix + '\uffff').map((r) => [r.key, JSON.parse(r.value)]);
  }
  rawAll() { return this.s.all.all().map((r) => [r.key, r.value]); }
  misc(key) { const r = this.db.prepare('SELECT value FROM misc WHERE key = ?').get(key); return r ? JSON.parse(r.value) : null; }
  setMisc(key, v) {
    this.db.prepare('INSERT INTO misc(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(v));
  }
  atomic(fn) {
    const name = `sp${++this.sp}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try { const r = fn(); this.db.exec(`RELEASE ${name}`); return r; }
    catch (e) { this.db.exec(`ROLLBACK TO ${name}`); this.db.exec(`RELEASE ${name}`); throw e; }
  }
  close() { this.db.close(); }
}

export class Runtime {
  constructor(cfg, { treasury, bridgeAuthority } = {}) {
    this.cfg = cfg;
    this.store = new Store(cfg.dbPath);
    // Fast-L2 game world: its own SQLite file, never shared with the L1 Classic game state.
    this.game = new Store(cfg.gameDbPath ?? cfg.dbPath);
    this.mempool = new Map();
    this.listeners = new Set();
    this.systemEvents = [];
    if (!this.store.get('meta/chain')) this.#genesis(treasury, bridgeAuthority);
    this.chain = this.store.get('meta/chain');
  }

  #genesis(treasury, bridgeAuthority) {
    if (!treasury || !bridgeAuthority) throw new Error('genesis requires treasury and bridgeAuthority addresses');
    const genesisHash = sha256hex('numista-l2-solana-genesis', treasury, bridgeAuthority);
    this.store.put('meta/chain', {
      treasury, bridgeAuthority, genesisHash, slot: 0, tipHash: genesisHash, epochStartSlot: 0,
    });
    this.store.put('meta/feepool', '0');
    this.store.put('bridge/state', { deposited: '0', withdrawn: '0', emitted: '0' });
    this.store.put('blockhash/0', genesisHash);
    for (const symbol of ['sNUM', 'gNUM']) {
      this.store.put(`mint/${symbol}`, { symbol, decimals: 12, authority: treasury, supply: '0' });
    }
    // Protocol collections: GPU prover drops (royalty to treasury) and bridged-NFT receipts.
    this.#putCollection({
      id: sha256hex('col', treasury, 'gpu-drops'), name: 'Proof-of-GPU-Work Numista', symbol: 'PGW',
      creator: treasury, updateAuthority: treasury, mintAuthority: treasury,
      royaltyBps: this.cfg.nftDropRoyaltyBps, maxSupply: '0', mutable: false, minted: 0, protocol: 'gpu-drops',
    });
    this.#putCollection({
      id: sha256hex('col', treasury, 'wt-assets'), name: 'Worldtycoon L2 Assets', symbol: 'WTY',
      creator: treasury, updateAuthority: treasury, mintAuthority: treasury,
      royaltyBps: 1000, maxSupply: '0', mutable: true, minted: 0, protocol: 'wt-assets',
    });
    this.#putCollection({
      id: sha256hex('col', bridgeAuthority, 'bridge-receipts'), name: 'L1 Bridged NFTs', symbol: 'L1NFT',
      creator: bridgeAuthority, updateAuthority: bridgeAuthority, mintAuthority: bridgeAuthority,
      royaltyBps: 0, maxSupply: '0', mutable: false, minted: 0, protocol: 'bridge-receipts',
    });
  }
  get dropCollectionId() { return sha256hex('col', this.chain.treasury, 'gpu-drops'); }
  get gameCollectionId() { return sha256hex('col', this.chain.treasury, 'wt-assets'); }
  get receiptCollectionId() { return sha256hex('col', this.chain.bridgeAuthority, 'bridge-receipts'); }
  #putCollection(c) { this.store.put(`col/${c.id}`, c); }

  // ---------- state helpers ----------
  bal(addr) { return BigInt(this.store.get(`bal/${addr}`) ?? '0'); }
  setBal(addr, v) { this.store.put(`bal/${addr}`, v.toString()); }
  credit(addr, amt) { this.setBal(addr, this.bal(addr) + amt); }
  debit(addr, amt) {
    const b = this.bal(addr);
    if (b < amt) fail(`insufficient ${NATIVE} balance in ${addr}: have ${b}, need ${amt}`);
    this.setBal(addr, b - amt);
  }
  tokBal(mint, owner) {
    return mint === NATIVE ? this.bal(owner) : BigInt(this.store.get(`tbal/${mint}/${owner}`) ?? '0');
  }
  setTokBal(mint, owner, v) {
    if (mint === NATIVE) this.setBal(owner, v); else this.store.put(`tbal/${mint}/${owner}`, v.toString());
  }
  get slot() { return this.chain.slot; }
  get epoch() { return Math.floor(this.chain.slot / this.cfg.slotsPerEpoch); }
  // The bridge authority is a protocol actor and relays deposits/exits fee-free.
  feeFor(tx) { return tx.feePayer === this.chain.bridgeAuthority ? 0n : this.cfg.txFee; }
  feePool() { return BigInt(this.store.get('meta/feepool')); }
  setFeePool(v) { this.store.put('meta/feepool', v.toString()); }
  bridgeState() { return this.store.get('bridge/state'); }
  // One commitment covering both L2 accounts/NFTs/stakes and the L2 game world.
  stateRoot() {
    const accounts = merkleRoot(this.store.rawAll()).toString('hex');
    const game = merkleRoot(this.game.rawAll()).toString('hex');
    return merkleRoot([['accounts', accounts], ['game', game]]).toString('hex');
  }
  stateProof(key) { return merkleProof(this.store.rawAll(), key); }
  totalSupply() {
    return this.store.list('bal/').reduce((s, [, v]) => s + BigInt(v), 0n);
  }

  // ---------- transactions ----------
  static message(tx) {
    return canonical({ feePayer: tx.feePayer, recentBlockhash: tx.recentBlockhash, instructions: tx.instructions });
  }
  static txHash(tx) { return sha256hex(Runtime.message(tx), canonical(tx.signatures)); }

  verifyTx(tx) {
    if (!tx || !isAddress(tx.feePayer) || !Array.isArray(tx.instructions) || !tx.instructions.length || !tx.signatures) {
      fail('malformed transaction');
    }
    if (tx.instructions.length > 16) fail('too many instructions');
    const msg = Runtime.message(tx);
    const signers = new Set();
    for (const [addr, sig] of Object.entries(tx.signatures)) {
      if (!verify(addr, msg, sig)) fail(`bad signature for ${addr}`);
      signers.add(addr);
    }
    if (!signers.has(tx.feePayer)) fail('fee payer did not sign');
    return signers;
  }

  isRecentBlockhash(h) {
    for (let s = this.slot; s >= Math.max(0, this.slot - this.cfg.recentBlockhashWindow); s--) {
      if (this.store.get(`blockhash/${s}`) === h) return true;
    }
    return false;
  }

  /** Mempool admission. Returns the transaction hash ("signature"). */
  submit(tx) {
    this.verifyTx(tx);
    if (!this.isRecentBlockhash(tx.recentBlockhash)) fail('blockhash not found or expired');
    const hash = Runtime.txHash(tx);
    if (this.mempool.has(hash) || this.store.db.prepare('SELECT 1 FROM txs WHERE hash = ?').get(hash)) fail('transaction already processed');
    if (this.bal(tx.feePayer) < this.feeFor(tx)) fail('fee payer cannot afford the fee');
    this.mempool.set(hash, tx);
    return hash;
  }

  #execute(tx, hash, slot) {
    const signers = this.verifyTx(tx);
    const events = [];
    const fee = this.feeFor(tx);
    if (fee > 0n) this.debit(tx.feePayer, fee);
    this.setFeePool(this.feePool() + fee);
    let err = null;
    try {
      this.store.atomic(() => this.game.atomic(() => {
        for (const ix of tx.instructions) {
          const handler = this.programs[ix.program];
          if (!handler) fail(`unknown program ${ix.program}`);
          const ctx = {
            signers, slot, epoch: Math.floor(slot / this.cfg.slotsPerEpoch), events,
            require: (a) => { if (!signers.has(a)) fail(`missing signature of ${a}`); },
          };
          handler.call(this, ix.type, ix.args ?? {}, ctx);
        }
      }));
    } catch (e) {
      if (!(e instanceof TxError)) throw e;
      err = e.message;
    }
    return { hash, err, fee: fee.toString(), events: err ? [] : events };
  }

  // ---------- block production ----------
  /** Produce one slot. `leader` is chosen by consensus. Returns the block. */
  produceBlock(leader, extra = {}) {
    const slot = this.chain.slot + 1;
    const results = [];
    const txs = [];
    for (const [hash, tx] of [...this.mempool]) {
      if (txs.length >= this.cfg.maxTxPerSlot) break;
      this.mempool.delete(hash);
      if (!this.isRecentBlockhash(tx.recentBlockhash)) continue;
      try { results.push(this.#execute(tx, hash, slot)); txs.push(tx); } catch (e) { if (!(e instanceof TxError)) throw e; }
    }
    // Admin (genesis treasury) earns a fixed reward on every block. It is unbacked emission, so it is
    // tracked in bridge/state.emitted and can never be bridged out beyond the vault's real L1 backing.
    if (this.cfg.adminBlockReward > 0n) this.reward(this.chain.treasury, this.cfg.adminBlockReward, `admin-block-reward:${slot}`);
    if (this.cfg.playerSlotReward > 0n) {
      for (const [, player] of this.game.list('gp/')) {
        if (player?.address) this.reward(player.address, this.cfg.playerSlotReward, `player-slot-reward:${slot}`);
      }
    }
    const systemEvents = this.systemEvents.splice(0);
    this.chain.slot = slot;
    const stateRoot = this.stateRoot();
    const txHashes = results.map((r) => r.hash);
    const hash = sha256hex(this.chain.tipHash, slot, leader ?? '', txHashes.join(','), stateRoot);
    const block = {
      slot, epoch: Math.floor(slot / this.cfg.slotsPerEpoch), hash, parentHash: this.chain.tipHash, leader,
      time: Date.now(), stateRoot, txCount: results.length, txs: txHashes, systemEvents, ...extra,
    };
    this.chain.tipHash = hash;
    this.store.put('meta/chain', this.chain);
    this.store.put(`blockhash/${slot}`, hash);
    this.store.del(`blockhash/${slot - this.cfg.recentBlockhashWindow - 5}`);
    this.store.db.prepare('INSERT INTO blocks(slot, hash, json) VALUES(?, ?, ?)').run(slot, hash, JSON.stringify(block));
    const ins = this.store.db.prepare('INSERT INTO txs(hash, slot, json) VALUES(?, ?, ?)');
    const addrIns = this.store.db.prepare('INSERT INTO tx_addr(addr, slot, hash) VALUES(?, ?, ?)');
    txs.forEach((tx, i) => {
      const r = results[i];
      ins.run(r.hash, slot, JSON.stringify({ ...r, slot, blockHash: hash, tx }));
      const addrs = new Set([tx.feePayer, ...Object.keys(tx.signatures)]);
      for (const a of addrs) addrIns.run(a, slot, r.hash);
    });
    for (const l of this.listeners) l(block);
    return block;
  }

  // ---------- queries ----------
  getBlock(slot) { const r = this.store.db.prepare('SELECT json FROM blocks WHERE slot = ?').get(slot); return r ? JSON.parse(r.json) : null; }
  getBlocks(limit = 20, before = Infinity) {
    const rows = this.store.db.prepare('SELECT json FROM blocks WHERE slot < ? ORDER BY slot DESC LIMIT ?')
      .all(Number.isFinite(before) ? before : Number.MAX_SAFE_INTEGER, limit);
    return rows.map((r) => JSON.parse(r.json));
  }
  getTx(hash) { const r = this.store.db.prepare('SELECT json FROM txs WHERE hash = ?').get(hash); return r ? JSON.parse(r.json) : null; }
  getTxsByAddress(addr, limit = 25) {
    return this.store.db.prepare('SELECT hash FROM tx_addr WHERE addr = ? ORDER BY slot DESC LIMIT ?').all(addr, limit).map((r) => r.hash);
  }
  getNft(mintId) { return this.store.get(`nft/${mintId}`); }
  getCollection(id) { return this.store.get(`col/${id}`); }
  nftsByOwner(owner) {
    return this.store.list(`own/${owner}/`).map(([k]) => this.getNft(k.split('/')[2])).filter(Boolean);
  }
  collections() { return this.store.list('col/').map(([, v]) => v); }
  validators() {
    return this.store.list('stake/val/').map(([k, v]) => ({ address: k.slice('stake/val/'.length), ...v }));
  }
  delegations(validator) {
    return this.store.list(`stake/del/${validator}/`).map(([k, v]) => ({ delegator: k.split('/')[3], ...v }));
  }
  delegationsOf(delegator) {
    return this.store.list('stake/del/').filter(([k]) => k.endsWith(`/${delegator}`))
      .map(([k, v]) => ({ validator: k.split('/')[2], ...v }));
  }
  account(addr) {
    return {
      address: addr, lamports: this.bal(addr).toString(),
      tokens: this.store.list('mint/').map(([, m]) => ({ mint: m.symbol, amount: this.tokBal(m.symbol, addr).toString() }))
        .filter((t) => t.amount !== '0'),
      nftCount: this.store.list(`own/${addr}/`).length,
      stakingRewards: this.store.get(`stake/rewards/${addr}`) ?? '0',
      slotRewards: this.store.get(`slotrewards/${addr}`) ?? '0',
      account: this.store.get(`acct/${addr}`),
    };
  }

  // ---------- protocol-level (non-transaction) state changes ----------
  /** Credits a protocol reward; recorded as a system event in the next block. */
  reward(addr, amount, reason, { emitted = true } = {}) {
    if (amount <= 0n) return;
    this.credit(addr, amount);
    if (reason.startsWith('pos-')) {
      const current = BigInt(this.store.get(`stake/rewards/${addr}`) ?? '0');
      this.store.put(`stake/rewards/${addr}`, (current + amount).toString());
    } else if (reason.startsWith('player-slot-reward:')) {
      const current = BigInt(this.store.get(`slotrewards/${addr}`) ?? '0');
      this.store.put(`slotrewards/${addr}`, (current + amount).toString());
    }
    if (emitted) {
      const b = this.bridgeState();
      b.emitted = (BigInt(b.emitted) + amount).toString();
      this.store.put('bridge/state', b);
    }
    this.systemEvents.push({ type: 'reward', to: addr, amount: amount.toString(), reason });
  }

  mintNftInternal({ collectionId, owner, metadataUri, attributes, creatorNonce, mintIdOverride, name }) {
    const col = this.getCollection(collectionId);
    const serial = col.minted;
    if (BigInt(col.maxSupply) > 0n && BigInt(serial) >= BigInt(col.maxSupply)) fail('collection max supply reached');
    const mintId = mintIdOverride ?? sha256hex('mint', collectionId, String(serial), String(creatorNonce ?? 0));
    if (this.getNft(mintId)) fail('duplicate mint id');
    const nft = {
      mintId, collectionId, serial, owner, creator: col.creator, name: name ?? `${col.symbol} #${serial}`,
      metadataUri: metadataUri ?? '', attributes: attributes ?? {}, sequence: 0, burned: false, createdSlot: this.chain.slot,
      provenance: [{ type: 'mint', to: owner, slot: this.chain.slot }],
    };
    col.minted = serial + 1;
    this.store.put(`col/${collectionId}`, col);
    this.store.put(`nft/${mintId}`, nft);
    this.store.put(`own/${owner}/${mintId}`, 1);
    return nft;
  }

  // ---------- native programs ----------
  programs = {
    System(type, a, ctx) {
      switch (type) {
        case 'createAccount': {
          if (!isAddress(a.address)) fail('bad address');
          if (this.store.get(`acct/${a.address}`)) fail('account already exists');
          ctx.require(a.address);
          this.store.put(`acct/${a.address}`, { owner: a.owner ?? PROGRAMS.SYSTEM, createdSlot: ctx.slot });
          break;
        }
        case 'createPda': {
          const addr = derivePda(a.programId, a.seeds ?? []);
          if (!this.store.get(`acct/${addr}`)) this.store.put(`acct/${addr}`, { owner: a.programId, pda: true, createdSlot: ctx.slot });
          ctx.events.push({ type: 'pda', address: addr });
          break;
        }
        case 'transfer': {
          if (!isAddress(a.to)) fail('bad recipient');
          const amt = big(a.amount);
          ctx.require(a.from);
          this.debit(a.from, amt);
          this.credit(a.to, amt);
          ctx.events.push({ type: 'transfer', mint: NATIVE, from: a.from, to: a.to, amount: amt.toString() });
          break;
        }
        default: fail(`System: unknown instruction ${type}`);
      }
    },

    Token(type, a, ctx) {
      switch (type) {
        case 'createMint': {
          if (a.symbol === NATIVE || !/^[A-Za-z0-9_-]{2,16}$/.test(a.symbol ?? '')) fail('bad mint symbol');
          if (this.store.get(`mint/${a.symbol}`)) fail('mint already exists');
          ctx.require(a.authority);
          this.store.put(`mint/${a.symbol}`, { symbol: a.symbol, decimals: a.decimals ?? 12, authority: a.authority, supply: '0' });
          break;
        }
        case 'mintTo': {
          const m = this.store.get(`mint/${a.mint}`);
          if (!m) fail('unknown mint (L2-NUM is minted only by the bridge)');
          ctx.require(m.authority);
          const amt = big(a.amount);
          m.supply = (BigInt(m.supply) + amt).toString();
          this.store.put(`mint/${a.mint}`, m);
          this.setTokBal(a.mint, a.to, this.tokBal(a.mint, a.to) + amt);
          ctx.events.push({ type: 'mintTo', mint: a.mint, to: a.to, amount: amt.toString() });
          break;
        }
        case 'transfer': {
          if (a.mint !== NATIVE && !this.store.get(`mint/${a.mint}`)) fail('unknown mint');
          ctx.require(a.from);
          const amt = big(a.amount);
          if (this.tokBal(a.mint, a.from) < amt) fail('insufficient token balance');
          this.setTokBal(a.mint, a.from, this.tokBal(a.mint, a.from) - amt);
          this.setTokBal(a.mint, a.to, this.tokBal(a.mint, a.to) + amt);
          ctx.events.push({ type: 'transfer', mint: a.mint, from: a.from, to: a.to, amount: amt.toString() });
          break;
        }
        case 'burn': {
          if (a.mint === NATIVE) fail('burn L2-NUM through the Bridge program');
          const m = this.store.get(`mint/${a.mint}`);
          if (!m) fail('unknown mint');
          ctx.require(a.owner);
          const amt = big(a.amount);
          if (this.tokBal(a.mint, a.owner) < amt) fail('insufficient token balance');
          this.setTokBal(a.mint, a.owner, this.tokBal(a.mint, a.owner) - amt);
          m.supply = (BigInt(m.supply) - amt).toString();
          this.store.put(`mint/${a.mint}`, m);
          break;
        }
        default: fail(`Token: unknown instruction ${type}`);
      }
    },

    MetaplexNft(type, a, ctx) {
      switch (type) {
        case 'createCollection': {
          ctx.require(a.creator);
          const royaltyBps = Number(a.royaltyBps ?? 0);
          if (!Number.isInteger(royaltyBps) || royaltyBps < 0 || royaltyBps > 10000) fail('royaltyBps must be 0..10000');
          if (!a.name || String(a.name).length > 64) fail('collection name required (<= 64 chars)');
          const id = sha256hex('col', a.creator, String(a.nonce ?? 0));
          if (this.getCollection(id)) fail('collection already exists');
          const c = {
            id, name: a.name, symbol: a.symbol ?? 'NFT', creator: a.creator, updateAuthority: a.updateAuthority ?? a.creator,
            mintAuthority: a.mintAuthority ?? a.creator, royaltyBps, maxSupply: big(a.maxSupply ?? 0).toString(),
            mutable: !!a.mutable, minted: 0, createdSlot: ctx.slot,
          };
          this.#putCollection(c);
          ctx.events.push({ type: 'createCollection', collectionId: id });
          break;
        }
        case 'mint': {
          const col = this.getCollection(a.collectionId);
          if (!col) fail('unknown collection');
          ctx.require(col.mintAuthority);
          if (a.serial !== undefined && Number(a.serial) !== col.minted) fail(`serial must equal ${col.minted}`);
          if (!isAddress(a.owner)) fail('bad owner');
          if (String(a.metadataUri ?? '').length > 256) fail('metadataUri too long');
          if (canonical(a.attributes ?? {}).length > 1024) fail('attributes too large');
          const nft = this.mintNftInternal({
            collectionId: col.id, owner: a.owner, metadataUri: a.metadataUri, attributes: a.attributes,
            creatorNonce: a.creatorNonce, name: a.name,
          });
          ctx.events.push({ type: 'mint', mintId: nft.mintId, owner: a.owner });
          break;
        }
        case 'updateMetadata': {
          const nft = this.getNft(a.mintId);
          if (!nft || nft.burned) fail('unknown NFT');
          const col = this.getCollection(nft.collectionId);
          if (!col.mutable) fail('collection metadata is immutable');
          ctx.require(col.updateAuthority);
          if (a.metadataUri !== undefined) nft.metadataUri = a.metadataUri;
          if (a.attributes !== undefined) nft.attributes = a.attributes;
          this.store.put(`nft/${nft.mintId}`, nft);
          break;
        }
        case 'transfer': {
          // Gift / plain move. Sales go through `swap`, which is where royalties are enforced atomically.
          const nft = this.#ownedNft(a.mintId, a.from);
          ctx.require(a.from);
          if (!isAddress(a.to)) fail('bad recipient');
          this.#move(nft, a.to, 0n, ctx);
          break;
        }
        case 'swap': {
          // Atomic marketplace sale: seller and buyer both sign; the buyer pays price, the creator
          // receives royaltyBps of it, the seller the remainder, and the NFT moves in the same step.
          const nft = this.#ownedNft(a.mintId, a.seller);
          ctx.require(a.seller);
          ctx.require(a.buyer);
          const price = big(a.price, 'price');
          if (price <= 0n) fail('swap price must be positive');
          const col = this.getCollection(nft.collectionId);
          const royalty = (price * BigInt(col.royaltyBps)) / 10000n;
          this.debit(a.buyer, price);
          this.credit(col.creator, royalty);
          this.credit(a.seller, price - royalty);
          this.#move(nft, a.buyer, price, ctx, royalty);
          break;
        }
        case 'gameSwap': {
          if (!ctx.signers.has(this.chain.treasury)) fail('gameSwap must be relayed by the game authority');
          const nft = this.#ownedNft(a.mintId, a.seller);
          const price = big(a.price, 'price');
          if (price <= 0n) fail('swap price must be positive');
          const col = this.getCollection(nft.collectionId);
          const royalty = (price * BigInt(col.royaltyBps)) / 10000n;
          this.debit(a.buyer, price);
          this.credit(col.creator, royalty);
          this.credit(a.seller, price - royalty);
          this.#move(nft, a.buyer, price, ctx, royalty);
          break;
        }
        case 'burn': {
          const nft = this.#ownedNft(a.mintId, a.owner);
          ctx.require(a.owner);
          this.#burn(nft, ctx);
          break;
        }
        default: fail(`MetaplexNft: unknown instruction ${type}`);
      }
    },

    Worldtycoon(type, a, ctx) { worldtycoonProgram(this, type, a, ctx, fail, big); },

    Stake(type, a, ctx) {
      const cfg = this.cfg;
      switch (type) {
        case 'stake_deposit': {
          ctx.require(a.validator);
          const amt = big(a.amount);
          let v = this.store.get(`stake/val/${a.validator}`);
          const commissionBps = Number(a.commissionBps ?? 1000);
          if (!v) {
            if (commissionBps < 0 || commissionBps > 10000) fail('commissionBps must be 0..10000');
            v = { commissionBps, active: '0', createdSlot: ctx.slot };
          }
          const self = this.store.get(`stake/del/${a.validator}/${a.validator}`) ?? { amount: '0', pending: [] };
          if (BigInt(self.amount) + amt < cfg.minValidatorStake) fail(`validator self-stake must be >= ${cfg.minValidatorStake}`);
          this.debit(a.validator, amt);
          this.credit(STAKE_POOL, amt);
          self.amount = (BigInt(self.amount) + amt).toString();
          v.active = (BigInt(v.active) + amt).toString();
          this.store.put(`stake/val/${a.validator}`, v);
          this.store.put(`stake/del/${a.validator}/${a.validator}`, self);
          ctx.events.push({ type: 'stake_deposit', validator: a.validator, amount: amt.toString() });
          break;
        }
        case 'stake_delegate': {
          ctx.require(a.delegator);
          const v = this.store.get(`stake/val/${a.validator}`);
          if (!v) fail('unknown validator');
          const amt = big(a.amount);
          if (amt <= 0n) fail('amount must be positive');
          this.debit(a.delegator, amt);
          this.credit(STAKE_POOL, amt);
          const d = this.store.get(`stake/del/${a.validator}/${a.delegator}`) ?? { amount: '0', pending: [] };
          d.amount = (BigInt(d.amount) + amt).toString();
          v.active = (BigInt(v.active) + amt).toString();
          this.store.put(`stake/val/${a.validator}`, v);
          this.store.put(`stake/del/${a.validator}/${a.delegator}`, d);
          ctx.events.push({ type: 'stake_delegate', validator: a.validator, delegator: a.delegator, amount: amt.toString() });
          break;
        }
        case 'stake_unstake': {
          ctx.require(a.delegator);
          const d = this.store.get(`stake/del/${a.validator}/${a.delegator}`);
          const amt = big(a.amount);
          if (!d || BigInt(d.amount) < amt || amt === 0n) fail('insufficient active stake');
          d.amount = (BigInt(d.amount) - amt).toString();
          d.pending.push({ amount: amt.toString(), availableEpoch: ctx.epoch + cfg.unstakeCooldownEpochs });
          const v = this.store.get(`stake/val/${a.validator}`);
          v.active = (BigInt(v.active) - amt).toString();
          this.store.put(`stake/val/${a.validator}`, v);
          this.store.put(`stake/del/${a.validator}/${a.delegator}`, d);
          ctx.events.push({ type: 'stake_unstake', validator: a.validator, availableEpoch: ctx.epoch + cfg.unstakeCooldownEpochs });
          break;
        }
        case 'stake_withdraw': {
          ctx.require(a.delegator);
          const d = this.store.get(`stake/del/${a.validator}/${a.delegator}`);
          if (!d) fail('no delegation');
          const ready = d.pending.filter((p) => p.availableEpoch <= ctx.epoch);
          if (!ready.length) fail('cooldown has not elapsed');
          const total = ready.reduce((s, p) => s + BigInt(p.amount), 0n);
          d.pending = d.pending.filter((p) => p.availableEpoch > ctx.epoch);
          this.debit(STAKE_POOL, total);
          this.credit(a.delegator, total);
          this.store.put(`stake/del/${a.validator}/${a.delegator}`, d);
          ctx.events.push({ type: 'stake_withdraw', amount: total.toString() });
          break;
        }
        default: fail(`Stake: unknown instruction ${type}`);
      }
    },

    Bridge(type, a, ctx) {
      const st = this.bridgeState();
      switch (type) {
        case 'bridge_deposit': {
          ctx.require(this.chain.bridgeAuthority);
          const key = `bridge/dep/${a.l1Txid}`;
          if (this.store.get(key)) fail('L1 deposit already credited');
          const amt = big(a.amount);
          if (amt <= 0n || !isAddress(a.to)) fail('bad deposit');
          this.store.put(key, { to: a.to, amount: amt.toString(), slot: ctx.slot });
          this.credit(a.to, amt);
          st.deposited = (BigInt(st.deposited) + amt).toString();
          this.store.put('bridge/state', st);
          ctx.events.push({ type: 'bridge_deposit', to: a.to, amount: amt.toString(), l1Txid: a.l1Txid });
          break;
        }
        case 'bridge_withdraw': {
          ctx.require(a.from);
          const amt = big(a.amount);
          if (amt <= 0n) fail('amount must be positive');
          if (!/^[A-Za-z0-9]{20,200}$/.test(a.l1Address ?? '')) fail('bad L1 address');
          const backing = BigInt(st.deposited) - BigInt(st.withdrawn);
          if (amt > backing) fail('exit exceeds vault backing');
          this.debit(a.from, amt);
          const exitId = sha256hex('exit', a.from, String(a.nonce ?? 0), a.l1Address, amt.toString());
          if (this.store.get(`bridge/exit/${exitId}`)) fail('duplicate exit');
          st.withdrawn = (BigInt(st.withdrawn) + amt).toString();
          this.store.put('bridge/state', st);
          this.store.put(`bridge/exit/${exitId}`, {
            exitId, kind: 'num', from: a.from, l1Address: a.l1Address, amount: amt.toString(), epoch: ctx.epoch, slot: ctx.slot,
          });
          ctx.events.push({ type: 'bridge_exit', exitId, amount: amt.toString(), epoch: ctx.epoch });
          break;
        }
        case 'bridge_nft_deposit': {
          ctx.require(this.chain.bridgeAuthority);
          const mintId = sha256hex('l1nft', a.l1MintId);
          if (this.getNft(mintId)) fail('L1 NFT already mirrored');
          const nft = this.mintNftInternal({
            collectionId: this.receiptCollectionId, owner: a.to, metadataUri: a.metadataUri,
            attributes: { ...(a.attributes ?? {}), l1MintId: a.l1MintId, bridged: true }, mintIdOverride: mintId, name: a.name,
          });
          ctx.events.push({ type: 'bridge_nft_deposit', mintId: nft.mintId, l1MintId: a.l1MintId });
          break;
        }
        case 'bridge_nft_withdraw': {
          const nft = this.#ownedNft(a.mintId, a.from);
          if (nft.collectionId !== this.receiptCollectionId) fail('only bridged receipts can exit to L1');
          ctx.require(a.from);
          this.#burn(nft, ctx);
          const exitId = sha256hex('nftexit', nft.mintId);
          this.store.put(`bridge/exit/${exitId}`, {
            exitId, kind: 'nft', from: a.from, l1MintId: nft.attributes.l1MintId, l1Owner: a.l1Owner, epoch: ctx.epoch, slot: ctx.slot,
          });
          ctx.events.push({ type: 'bridge_nft_exit', exitId, l1MintId: nft.attributes.l1MintId });
          break;
        }
        default: fail(`Bridge: unknown instruction ${type}`);
      }
    },
  };

  #ownedNft(mintId, owner) {
    const nft = this.getNft(mintId);
    if (!nft) fail('unknown NFT');
    if (nft.burned) fail('NFT is burned');
    if (nft.owner !== owner) fail('not the NFT owner');
    return nft;
  }
  #move(nft, to, price, ctx, royalty = 0n) {
    this.store.del(`own/${nft.owner}/${nft.mintId}`);
    nft.provenance.push({
      type: 'transfer', from: nft.owner, to, price: price.toString(), royalty: royalty.toString(), slot: ctx.slot,
    });
    nft.owner = to;
    nft.sequence += 1;
    this.store.put(`own/${to}/${nft.mintId}`, 1);
    this.store.put(`nft/${nft.mintId}`, nft);
    ctx.events.push({ type: 'nft_transfer', mintId: nft.mintId, to, price: price.toString(), royalty: royalty.toString() });
  }
  #burn(nft, ctx) {
    this.store.del(`own/${nft.owner}/${nft.mintId}`);
    nft.burned = true;
    nft.provenance.push({ type: 'burn', from: nft.owner, slot: ctx.slot });
    nft.owner = null;
    this.store.put(`nft/${nft.mintId}`, nft);
    ctx.events.push({ type: 'nft_burn', mintId: nft.mintId });
  }

  close() { this.store.close(); if (this.game !== this.store) this.game.close(); }
}

export { toAddress };
