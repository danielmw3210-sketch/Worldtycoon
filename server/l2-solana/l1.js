// L1 access. `MockL1` mirrors the consensus rules of src/cryptonote_basic/nft_ledger.cpp so the L2 can be
// tested without a built daemon. `RpcL1Client` talks to the experimental daemon (58081) and a
// monero-wallet-rpc holding the bridge vault.
import crypto from 'node:crypto';

export class L1Error extends Error {}

export class MockL1 {
  constructor({ authority = 'bridge-authority' } = {}) {
    this.height = 100;
    this.authority = authority;
    this.anchors = [];
    this.exits = new Map();
    this.shielded = new Map(); // L1 address -> atomic units (RingCT amounts are hidden on a real chain)
    this.vault = 0n;
    this.deposits = [];
    this.nfts = new Map();
    this.nftEvents = [];
    this.nextTx = 1;
  }
  #txid(tag) { return crypto.createHash('sha256').update(`${tag}:${this.nextTx++}`).digest('hex'); }
  mine(n = 1) { this.height += n; }

  // ----- wallet side (test helpers) -----
  fund(l1Address, amount) { this.shielded.set(l1Address, (this.shielded.get(l1Address) ?? 0n) + BigInt(amount)); }
  shieldedBalance(l1Address) { return this.shielded.get(l1Address) ?? 0n; }
  /** A user pays the vault's integrated address (payment id identifies the L2 recipient). */
  sendToVault(from, paymentId, amount) {
    amount = BigInt(amount);
    if (this.shieldedBalance(from) < amount) throw new L1Error('insufficient shielded balance');
    this.shielded.set(from, this.shieldedBalance(from) - amount);
    this.vault += amount;
    const dep = { txid: this.#txid('dep'), paymentId, amount, height: this.height, index: 0 };
    this.deposits.push(dep);
    this.mine(1);
    return dep.txid;
  }

  // ----- bridge-facing API (same surface as RpcL1Client) -----
  async getHeight() { return this.height; }
  async makeIntegratedAddress(paymentId) { return `UGint_${paymentId}`; }
  async getDeposits(minConfirmations) {
    return this.deposits.filter((d) => this.height - d.height >= minConfirmations)
      .map((d) => ({ ...d, amount: d.amount.toString(), confirmations: this.height - d.height }));
  }
  async anchorStateRoot({ stateRoot, prevRoot, epoch, slot, checkpointHash }) {
    const tip = this.anchors.at(-1);
    if (!tip) {
      if (prevRoot && !/^0+$/.test(prevRoot)) throw new L1Error('first anchor must have a zero prev_root');
    } else {
      if (prevRoot !== tip.stateRoot) throw new L1Error('prev_root does not match anchor tip');
      if (epoch !== tip.epoch + 1) throw new L1Error('epoch must increase by one');
      if (slot <= tip.slot) throw new L1Error('slot must increase');
    }
    const a = { txid: this.#txid('anchor'), stateRoot, prevRoot, epoch, slot, checkpointHash, authority: this.authority, height: this.height };
    this.anchors.push(a);
    this.mine(1);
    return a;
  }
  async getAnchorTip() { return this.anchors.at(-1) ?? null; }
  async bridgeExit({ exitId, epoch, amount, destination }) {
    amount = BigInt(amount);
    if (this.exits.has(exitId)) throw new L1Error('exit_id already used');
    if (!this.anchors.some((a) => a.epoch >= epoch)) throw new L1Error('exit epoch is not anchored on L1');
    if (this.vault < amount) throw new L1Error('vault underfunded');
    this.vault -= amount;
    this.fund(destination, amount); // RingCT + stealth payout on a real chain
    const rec = { txid: this.#txid('exit'), exitId, epoch, amount: amount.toString(), destination, height: this.height };
    this.exits.set(exitId, rec);
    this.mine(1);
    return rec;
  }

  // ----- NFT (L1 hardfork ledger) -----
  mintL1Nft(mintId, owner, extra = {}) { this.nfts.set(mintId, { mintId, owner, sequence: 0, ...extra }); }
  async getNft(mintId) { return this.nfts.get(mintId) ?? null; }
  async transferNft({ mintId, from, to }) {
    const n = this.nfts.get(mintId);
    if (!n || n.owner !== from) throw new L1Error('L1 NFT not owned by sender');
    n.prevOwner = from; n.owner = to; n.sequence += 1;
    this.nftEvents.push({ mintId, from, to, txid: this.#txid('nft') });
    this.mine(1);
    return this.nftEvents.at(-1);
  }
  async getNftsByOwner(owner) { return [...this.nfts.values()].filter((n) => n.owner === owner); }
}

export class RpcL1Client {
  constructor({ daemonUrl, walletUrl, vaultPubkey }) { Object.assign(this, { daemonUrl, walletUrl, vaultPubkey }); }
  async #call(url, method, params = {}) {
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: '0', method, params }),
    });
    const j = await res.json();
    if (j.error) throw new L1Error(`${method}: ${j.error.message}`);
    return j.result;
  }
  async getHeight() { return (await this.#call(this.daemonUrl, 'get_block_count')).count; }
  async makeIntegratedAddress(paymentId) {
    return (await this.#call(this.walletUrl, 'make_integrated_address', { payment_id: paymentId })).integrated_address;
  }
  async getDeposits(minConfirmations) {
    const r = await this.#call(this.walletUrl, 'get_transfers', { in: true, pool: false, account_index: 0 });
    return (r.in ?? []).filter((t) => t.confirmations >= minConfirmations && t.payment_id && !/^0+$/.test(t.payment_id))
      .map((t) => ({ txid: t.txid, paymentId: t.payment_id, amount: String(t.amount), confirmations: t.confirmations, index: 0 }));
  }
  async anchorStateRoot({ stateRoot, prevRoot, epoch, slot, checkpointHash }) {
    const r = await this.#call(this.walletUrl, 'l2_anchor_state_root', {
      state_root: stateRoot, prev_root: prevRoot, l2_epoch: epoch, l2_slot: slot, checkpoint_hash: checkpointHash,
    });
    return { txid: r.tx_hash, stateRoot, prevRoot, epoch, slot, checkpointHash };
  }
  async getAnchorTip() {
    const r = await this.#call(this.daemonUrl, 'get_l2_anchor');
    return r.found ? { stateRoot: r.state_root, epoch: r.l2_epoch, slot: r.l2_slot } : null;
  }
  async bridgeExit({ exitId, epoch, amount, destination }) {
    const r = await this.#call(this.walletUrl, 'l2_bridge_exit', { exit_id: exitId, l2_epoch: epoch, amount: Number(amount), destination });
    return { txid: r.tx_hash, exitId, epoch, amount: String(amount), destination };
  }
  async getNft(mintId) {
    const r = await this.#call(this.daemonUrl, 'get_nft_mint', { mint_id: mintId });
    return r.found ? { mintId, owner: r.owner_pubkey, sequence: r.sequence } : null;
  }
  async transferNft({ mintId, to }) {
    const r = await this.#call(this.walletUrl, 'transfer_nft', { mint_id: mintId, to_pubkey: to });
    return { txid: r.tx_hash };
  }
  async getNftsByOwner(owner) {
    const r = await this.#call(this.daemonUrl, 'get_nfts_by_owner', { owner_pubkey: owner });
    return (r.mint_ids ?? []).map((mintId) => ({ mintId, owner }));
  }
}
