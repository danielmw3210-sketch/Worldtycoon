// Two-way bridge: shielded L1 (RingCT/stealth) <-> transparent L2.
//
//  Bridge-in : the user asks for a deposit address. The bridge issues an L1 *integrated address* of the vault
//              whose payment id is bound to the user's numL2_ address; the user pays it from any L1 wallet.
//              After N confirmations the bridge authority mints 1:1 L2-NUM. The L1 sender is never revealed.
//  Bridge-out: the user burns L2-NUM naming a fresh L1 stealth address. Once the epoch containing the burn is
//              anchored on L1, the vault pays out with a RingCT tx carrying a BRIDGE_EXIT tag (unique exit_id).
import crypto from 'node:crypto';
import { sign, canonical, isAddress } from './crypto.js';
import { Runtime, PROGRAMS } from './runtime.js';

export class Bridge {
  constructor({ runtime, consensus, l1, authorityKeypair, cfg, vaultKey = null }) {
    Object.assign(this, { rt: runtime, consensus, l1, authority: authorityKeypair, cfg, vaultKey });
    this.db = runtime.store.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bridge_addr(payment_id TEXT PRIMARY KEY, l2_address TEXT NOT NULL, integrated TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bridge_payout(exit_id TEXT PRIMARY KEY, l1_txid TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bridge_nft_link(l1_key TEXT PRIMARY KEY, l2_address TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bridge_nft_done(l1_mint_id TEXT PRIMARY KEY, l2_mint_id TEXT NOT NULL);
    `);
  }

  #submitAuthority(instruction) {
    const tx = {
      feePayer: this.authority.address, recentBlockhash: this.rt.store.get(`blockhash/${this.rt.slot}`),
      instructions: [instruction], signatures: {},
    };
    tx.signatures[this.authority.address] = sign(this.authority, Runtime.message(tx)).toString('base64');
    return this.rt.submit(tx);
  }

  // ----- L1 -> L2 -----
  async depositAddress(l2Address) {
    if (!isAddress(l2Address)) throw new Error('bad L2 address');
    const row = this.db.prepare('SELECT * FROM bridge_addr WHERE l2_address = ?').get(l2Address);
    if (row) return { paymentId: row.payment_id, l1Address: row.integrated };
    const paymentId = crypto.randomBytes(8).toString('hex');
    const integrated = await this.l1.makeIntegratedAddress(paymentId);
    this.db.prepare('INSERT INTO bridge_addr(payment_id, l2_address, integrated) VALUES(?, ?, ?)').run(paymentId, l2Address, integrated);
    return { paymentId, l1Address: integrated };
  }

  /** Credits confirmed L1 deposits. Idempotent: the L2 program rejects an L1 txid it has already credited. */
  async pollDeposits() {
    const credited = [];
    for (const d of await this.l1.getDeposits(this.cfg.bridgeConfirmations)) {
      const row = this.db.prepare('SELECT l2_address FROM bridge_addr WHERE payment_id = ?').get(d.paymentId);
      if (!row || this.rt.store.get(`bridge/dep/${d.txid}`)) continue;
      try {
        this.#submitAuthority({ program: PROGRAMS.BRIDGE, type: 'bridge_deposit', args: { l1Txid: d.txid, to: row.l2_address, amount: d.amount } });
        credited.push({ l1Txid: d.txid, to: row.l2_address, amount: d.amount });
      } catch (e) {
        if (!/already/.test(e.message)) throw e;
      }
    }
    return credited;
  }

  // ----- L2 -> L1 -----
  pendingExits() {
    return this.rt.store.list('bridge/exit/').map(([, v]) => v)
      .filter((x) => !this.db.prepare('SELECT 1 FROM bridge_payout WHERE exit_id = ?').get(x.exitId));
  }
  /** Pays out exits whose epoch has been anchored on L1. */
  async processExits() {
    const done = [];
    const anchored = this.consensus.lastAnchoredEpoch();
    for (const x of this.pendingExits()) {
      if (x.epoch > anchored) continue;
      let res;
      if (x.kind === 'num') {
        res = await this.l1.bridgeExit({ exitId: x.exitId, epoch: x.epoch, amount: x.amount, destination: x.l1Address });
      } else {
        res = await this.l1.transferNft({ mintId: x.l1MintId, from: this.vaultKey, to: x.l1Owner });
      }
      this.db.prepare('INSERT INTO bridge_payout(exit_id, l1_txid, json) VALUES(?, ?, ?)').run(x.exitId, res.txid, JSON.stringify({ ...x, ...res }));
      done.push({ exitId: x.exitId, l1Txid: res.txid, kind: x.kind });
    }
    return done;
  }
  payouts() { return this.db.prepare('SELECT json FROM bridge_payout').all().map((r) => JSON.parse(r.json)); }

  // ----- L1 NFT <-> L2 receipt -----
  /** Prototype binding: the L1 sender key registers which L2 address receives its mirrored NFT. */
  linkL1Key(l1Key, l2Address) {
    if (!isAddress(l2Address)) throw new Error('bad L2 address');
    this.db.prepare('INSERT OR REPLACE INTO bridge_nft_link(l1_key, l2_address) VALUES(?, ?)').run(l1Key, l2Address);
  }
  async pollNftDeposits() {
    const minted = [];
    for (const n of await this.l1.getNftsByOwner(this.vaultKey)) {
      if (this.db.prepare('SELECT 1 FROM bridge_nft_done WHERE l1_mint_id = ?').get(n.mintId)) continue;
      const full = await this.l1.getNft(n.mintId);
      const link = this.db.prepare('SELECT l2_address FROM bridge_nft_link WHERE l1_key = ?').get(full?.prevOwner ?? '');
      if (!link) continue;
      this.#submitAuthority({
        program: PROGRAMS.BRIDGE, type: 'bridge_nft_deposit',
        args: { l1MintId: n.mintId, to: link.l2_address, metadataUri: `l1nft://${n.mintId}`, name: `L1 NFT ${n.mintId.slice(0, 8)}` },
      });
      this.db.prepare('INSERT INTO bridge_nft_done(l1_mint_id, l2_mint_id) VALUES(?, ?)').run(n.mintId, 'pending');
      minted.push(n.mintId);
    }
    return minted;
  }

  async tick() {
    const out = { deposits: await this.pollDeposits(), exits: await this.processExits() };
    if (this.vaultKey) { out.nfts = await this.pollNftDeposits(); }
    return out;
  }
  status() {
    const s = this.rt.bridgeState();
    return {
      deposited: s.deposited, withdrawn: s.withdrawn, backing: (BigInt(s.deposited) - BigInt(s.withdrawn)).toString(),
      pendingExits: this.pendingExits().length, authority: this.authority.address, lastAnchoredEpoch: this.consensus.lastAnchoredEpoch(),
    };
  }
}
export { canonical };
