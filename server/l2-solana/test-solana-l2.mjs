// End-to-end test for the experimental Solana-style L2 (no live ports: ephemeral ports, in-memory DBs, mock L1).
//   node server/l2-solana/test-solana-l2.mjs
import net from 'node:net';
import assert from 'node:assert/strict';
import { createNode } from './node.js';
import { generateKeypair, keypairFromSecret, sign, verifyMerkleProof, sha256hex } from './crypto.js';
import { Runtime, PROGRAMS, NATIVE } from './runtime.js';
import { buildTx, ix } from './tx.js';
import { meetsDifficulty, powHash } from './pow.js';
import { attestationMessage } from './consensus.js';
import { u64le } from './crypto.js';

const NUM = 10n ** 12n;
let passed = 0;
const ok = (name) => { passed += 1; console.log(`  ok  ${name}`); };
const until = async (fn, ms = 20000, what = 'condition') => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

const node = await createNode({
  rpcPort: 0, stratumPort: 0, host: '127.0.0.1', stratumHost: '127.0.0.1',
  dbPath: ':memory:', gameDbPath: ':memory:',
  slotMs: 100, slotsPerEpoch: 8, minValidatorStake: 1n * NUM, unstakeCooldownEpochs: 2,
  powShareDifficulty: 4n, powSealDifficulty: 32n, bridgeConfirmations: 2, faucet: false,
}, { serveUi: false });
const { runtime: rt, l1, rpc, bridge, consensus, stratum } = node;
const base = `http://127.0.0.1:${rpc.port}`;
const api = async (path, opts = {}) => {
  const r = await fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers ?? {}) } });
  return r.json();
};
const post = (path, body, headers) => api(path, { method: 'POST', body: JSON.stringify(body), headers });

const send = async (kps, instructions) => {
  const tx = buildTx({ feePayer: kps[0], signers: kps.slice(1), instructions, recentBlockhash: rt.store.get(`blockhash/${rt.slot}`) });
  const hash = rt.submit(tx);
  return rpc.waitForTx(hash, 8000);
};
const sendOk = async (kps, instructions) => {
  const r = await send(kps, instructions);
  assert.ok(r, 'tx was not included');
  assert.equal(r.err, null, `tx failed: ${r.err}`);
  return r;
};

const admin = node.keys.admin;
const [user, v1, v2, creator, buyer, player2, miner] = Array.from({ length: 7 }, generateKeypair);
const userL1 = 'UGuser' + 'a'.repeat(60);
const freshStealth = 'UGfresh' + 'b'.repeat(60);

console.log('Experimental Solana-style L2 end-to-end test');
console.log(`  ports: rpc=${rpc.port} stratum=${stratum.port} (production 48080-48083 untouched)`);
consensus.start();

// ---------- 0. config safety, 1s default slots, admin reward ----------
{
  const { loadConfig, DEFAULTS } = await import('./config.js');
  assert.throws(() => loadConfig({ rpcPort: 48081 }), /production/);
  assert.throws(() => loadConfig({ l1RpcUrl: 'http://127.0.0.1:48082/json_rpc' }), /production/);
  assert.equal(DEFAULTS.slotMs, 1000);
  assert.equal(DEFAULTS.adminBlockReward, 10n * NUM);
  assert.equal(DEFAULTS.playerSlotReward, 100_000_000n);
  const restored = keypairFromSecret(admin.secret);
  assert.equal(restored.address, admin.address, 'persisted Ed25519 seed restores its L2 address');
  assert.equal(sign(restored, 'key restore check').toString('hex'), sign(admin, 'key restore check').toString('hex'));
  ok('refuses production ports; default slot time is 1s');

  await until(() => rt.slot >= 3, 5000, 'first slots');
  for (let s = 1; s <= 3; s++) {
    const ev = rt.getBlock(s).systemEvents.filter((e) => e.to === admin.address && e.reason.startsWith('admin-block-reward'));
    assert.equal(ev.length, 1);
    assert.equal(ev[0].amount, (10n * NUM).toString());
  }
  ok('admin earns 10 NUM in every block');
}

// ---------- 1. shielded L1 -> transparent L2 deposit ----------
{
  l1.fund(userL1, 500n * NUM);
  const { paymentId, l1Address } = await bridge.depositAddress(user.address);
  assert.match(l1Address, /^UGint_/);
  l1.sendToVault(userL1, paymentId, 100n * NUM);
  assert.equal((await bridge.pollDeposits()).length, 0, 'not confirmed yet');
  l1.mine(3);
  const credited = await bridge.pollDeposits();
  assert.equal(credited.length, 1);
  await until(() => rt.bal(user.address) === 100n * NUM, 8000, 'deposit credit');
  assert.equal((await bridge.pollDeposits()).length, 0, 'replay is idempotent');
  assert.equal(rt.bridgeState().deposited, (100n * NUM).toString());
  assert.equal(l1.vault, 100n * NUM);
  ok('L1 shielded deposit -> 1:1 transparent L2-NUM (idempotent, confirmation-gated)');
}

// ---------- 2. PoS staking ----------
{
  await until(() => rt.bal(admin.address) >= 90n * NUM, 20000, 'admin funds');
  const fund = (to, n) => ix(PROGRAMS.TOKEN, 'transfer', { mint: NATIVE, from: admin.address, to: to.address, amount: (n * NUM).toString() });
  await sendOk([admin], [fund(v1, 21n), fund(v2, 11n), fund(buyer, 30n), fund(creator, 5n), fund(player2, 2n)]);
  await sendOk([v1], [ix(PROGRAMS.STAKE, 'stake_deposit', { validator: v1.address, amount: (20n * NUM).toString(), commissionBps: 1000 })]);
  await sendOk([v2], [ix(PROGRAMS.STAKE, 'stake_deposit', { validator: v2.address, amount: (10n * NUM).toString(), commissionBps: 0 })]);
  await sendOk([user], [ix(PROGRAMS.STAKE, 'stake_delegate', { delegator: user.address, validator: v1.address, amount: (5n * NUM).toString() })]);
  const vals = await api('/api/l2/validators');
  assert.equal(vals[0].address, v1.address);
  assert.equal(vals[0].active, (25n * NUM).toString());
  assert.equal(vals[1].active, (10n * NUM).toString());
  const low = await send([creator], [ix(PROGRAMS.STAKE, 'stake_deposit', { validator: creator.address, amount: '1000', commissionBps: 0 })]);
  assert.match(low.err, /self-stake/);
  // slot leaders are stake-weighted validators
  await until(() => rt.getBlocks(10).some((b) => b.leader), 8000, 'validator-led slot');
  assert.ok(rt.getBlocks(10).filter((b) => b.leader).every((b) => [v1.address, v2.address].includes(b.leader)));
  const un = await sendOk([user], [ix(PROGRAMS.STAKE, 'stake_unstake', { delegator: user.address, validator: v1.address, amount: (2n * NUM).toString() })]);
  assert.ok(un);
  const early = await send([user], [ix(PROGRAMS.STAKE, 'stake_withdraw', { delegator: user.address, validator: v1.address })]);
  assert.match(early.err, /cooldown/);
  ok('PoS: stake_deposit / stake_delegate / stake_unstake (cooldown enforced), stake-weighted leaders');
}

// ---------- 3. Fast-L2 Worldtycoon game (isolated world) ----------
{
  assert.notEqual(rt.game, rt.store);
  const r0 = rt.stateRoot();
  rt.game.put('doc/zz/zz', { x: 1 });
  const r1 = rt.stateRoot();
  rt.game.del('doc/zz/zz');
  assert.notEqual(r0, r1, 'game world is committed in the L2 state root');
  assert.equal(rt.stateRoot(), r0);

  const reg = await post('/api/l2/game/register', { player: user.address, name: 'Ada' });
  assert.equal(reg.status, 'finalized', JSON.stringify(reg));
  await post('/api/l2/game/register', { player: player2.address, name: 'Bob' });
  const buy = await post('/api/l2/game/plots/buy', {
    player: user.address, payload: { x: 3, y: 4 }, patch: [{ ns: 'plots', id: '3:4', doc: { x: 3, y: 4, level: 1 } }],
  });
  assert.equal(buy.status, 'finalized', JSON.stringify(buy));
  // existing Worldtycoon route + `X-Game-Layer: l2` header is routed to the L2 engine
  const guild = await post('/api/guilds/create', {
    player: user.address, patch: [{ ns: 'guilds', id: 'iron', doc: { name: 'Iron Legion' } }],
  }, { 'x-game-layer': 'l2' });
  assert.equal(guild.status, 'finalized', JSON.stringify(guild));
  const plots = await api(`/api/l2/game/docs/plots?owner=${user.address}`);
  assert.equal(plots.length, 1);
  assert.equal(plots[0].owner, user.address);
  const acts = await api(`/api/l2/game/actions/${user.address}`);
  assert.deepEqual(acts.map((a) => a.action).sort(), ['guilds/create', 'plots/buy']);

  const steal = await send([player2], [ix(PROGRAMS.GAME, 'action', {
    player: player2.address, action: 'plots/steal', patch: [{ ns: 'plots', id: '3:4', doc: { x: 3, y: 4, level: 99 } }],
  })]);
  assert.match(steal.err, /not the owner/);
  assert.equal((await api('/api/l2/game/docs/plots/3:4')).level, 1);
  const transferOwner = await post('/api/l2/game/plots/transfer', {
    player: user.address,
    patch: [{ ns: 'plots', id: '3:4', doc: { x: 3, y: 4, level: 1, owner: player2.address } }],
  });
  assert.equal(transferOwner.status, 'finalized', JSON.stringify(transferOwner));
  assert.equal((await api('/api/l2/game/docs/plots/3:4')).owner, player2.address);
  const formerOwnerWrite = await send([user], [ix(PROGRAMS.GAME, 'action', {
    player: user.address, action: 'plots/former-owner-write',
    patch: [{ ns: 'plots', id: '3:4', doc: { x: 3, y: 4, level: 99, owner: player2.address } }],
  })]);
  assert.match(formerOwnerWrite.err, /not the owner/);
  assert.equal((await api('/api/l2/game/docs/plots/3:4')).level, 1);
  const newOwnerWrite = await send([player2], [ix(PROGRAMS.GAME, 'action', {
    player: player2.address, action: 'plots/new-owner-write',
    patch: [{ ns: 'plots', id: '3:4', doc: { x: 3, y: 4, level: 2, owner: player2.address } }],
  })]);
  assert.equal(newOwnerWrite.err, null);
  assert.equal((await api('/api/l2/game/docs/plots/3:4')).level, 2);

  const coin = await post('/api/l2/game/mint-nft', {
    owner: user.address, name: 'Numista Coin', attributes: { numistaCatalogId: 'N#12345', metal: 'silver', weightG: 12, year: 1921, grade: 'MS-63' },
  });
  assert.equal(coin.status, 'finalized', JSON.stringify(coin));
  const nfts = await api(`/api/l2/address/${user.address}/nfts`);
  assert.equal(nfts.find((n) => n.attributes.numistaCatalogId === 'N#12345').collectionId, rt.gameCollectionId);
  ok('Fast L2 mode: register/plot/guild actions via /api/l2/game/*, independent document ownership and transferred plot ownership');
}

// ---------- 4. Metaplex-style NFT with royalties ----------
let l1NftMint;
{
  await sendOk([creator], [ix(PROGRAMS.NFT, 'createCollection', {
    creator: creator.address, name: 'Roman Denarii', symbol: 'DEN', royaltyBps: 1000, maxSupply: 2, nonce: 1,
  })]);
  const colId = sha256hex('col', creator.address, '1');
  const col = await api(`/api/l2/collection/${colId}`);
  assert.equal(col.royaltyBps, 1000);
  const seller = user;
  const mintArgs = { collectionId: colId, serial: 0, owner: seller.address, metadataUri: 'ipfs://denarius', attributes: { metal: 'silver', year: 100 } };
  const bad = await send([seller], [ix(PROGRAMS.NFT, 'mint', mintArgs)]);
  assert.match(bad.err, /missing signature/, 'only the mint authority may mint');
  await sendOk([creator], [ix(PROGRAMS.NFT, 'mint', mintArgs)]);
  const dup = await send([creator], [ix(PROGRAMS.NFT, 'mint', mintArgs)]);
  assert.match(dup.err, /serial must equal/);
  const mintId = sha256hex('mint', colId, '0', '0');
  assert.equal((await api(`/api/l2/nft/${mintId}`)).owner, seller.address);
  const cBefore = rt.bal(creator.address);
  const sBefore = rt.bal(seller.address);
  const price = 10n * NUM;
  await sendOk([buyer, seller], [ix(PROGRAMS.NFT, 'swap', { mintId, seller: seller.address, buyer: buyer.address, price: price.toString() })]);
  assert.equal(rt.bal(creator.address) - cBefore, 1n * NUM, 'creator royalty = 10% of price');
  const nft = await api(`/api/l2/nft/${mintId}`);
  assert.equal(nft.owner, buyer.address);
  assert.equal(nft.provenance.at(-1).royalty, (1n * NUM).toString());
  assert.ok(rt.bal(seller.address) - sBefore >= 9n * NUM - 10n ** 7n);
  const stolen = await send([seller], [ix(PROGRAMS.NFT, 'transfer', { mintId, from: seller.address, to: seller.address })]);
  assert.match(stolen.err, /not the NFT owner/);
  ok('Metaplex NFT: collection, authority-gated mint, duplicate rejection, atomic swap with 10% creator royalty');
  l1NftMint = 'l1nft' + 'c'.repeat(59);
}

// ---------- 5. GPU PoW checkpoint (stratum) + PoS finality + rewards + NFT drop + L1 anchor ----------
class Miner {
  constructor(address) {
    this.address = address;
    this.jobs = [];
    this.buf = '';
    this.sock = net.connect(stratum.port, '127.0.0.1');
    this.sock.setEncoding('utf8');
    this.sock.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const m = JSON.parse(this.buf.slice(0, i));
        this.buf = this.buf.slice(i + 1);
        if (m.method === 'mining.set_target') this.shareDiff = BigInt(m.params[0]);
        if (m.method === 'mining.notify') this.jobs.push({ jobId: m.params[0], header: m.params[1], epoch: m.params[2], sealDiff: BigInt(m.params[3]) });
      }
    });
    this.sock.write(JSON.stringify({ id: 1, method: 'mining.subscribe', params: ['test/1.0'] }) + '\n');
    this.sock.write(JSON.stringify({ id: 2, method: 'mining.authorize', params: [`${address}.rig1`, 'x'] }) + '\n');
  }
  async mine(epoch) {
    const job = await until(() => this.jobs.find((j) => j.epoch === epoch), 20000, `stratum job for epoch ${epoch}`);
    let n = 0;
    let shares = 0;
    for (;;) {
      const nonce = u64le(n++).toString('hex');
      const h = powHash(job.header, nonce);
      if (!meetsDifficulty(h, this.shareDiff)) continue;
      this.sock.write(JSON.stringify({ id: 100 + n, method: 'mining.submit', params: [`${this.address}.rig1`, job.jobId, nonce] }) + '\n');
      shares++;
      if (meetsDifficulty(h, job.sealDiff)) return { shares, nonce };
    }
  }
}
const finalizeEpoch = async (e) => {
  const cp = await until(() => consensus.checkpoints().find((c) => c.epoch === e && c.status !== 'sealing') ?? consensus.anchors().find((a) => a.l2Epoch === e), 20000, `seal of epoch ${e}`);
  if (cp.status === 'sealed') {
    for (const v of [v1, v2]) {
      const r = await post('/api/l2/consensus/attest', { validator: v.address, epoch: e, signature: sign(v, attestationMessage(cp.header)).toString('base64') });
      // v1 alone (25/35 of stake) can already reach the 2/3 threshold; later attestations are moot.
      if (!r.accepted) assert.match(r.error, /not awaiting/);
    }
  }
  await until(() => consensus.anchors().some((a) => a.l2Epoch === e), 20000, `anchor of epoch ${e}`);
};
let epoch0;
{
  const m = new Miner(miner.address);
  const forged = await post('/api/l2/consensus/attest', { validator: v1.address, epoch: 0, signature: Buffer.alloc(64).toString('base64') });
  assert.equal(forged.accepted, false);

  const minerBefore = rt.bal(miner.address);
  const r = await m.mine(0);
  assert.ok(r.shares >= 1);
  await finalizeEpoch(0);
  epoch0 = consensus.anchors().find((a) => a.l2Epoch === 0);
  const cp0 = consensus.checkpoints().find((c) => c.epoch === 0) ?? null;
  assert.equal(cp0, null, 'finalized checkpoint leaves the queue');

  // NFT drop to the winning GPU prover with provenance
  const drops = (await api(`/api/l2/address/${miner.address}/nfts`)).filter((n) => n.attributes.kind === 'proof-of-gpu-work');
  assert.equal(drops.length, 1);
  assert.ok(['Common', 'Rare', 'Epic', 'Legendary'].includes(drops[0].attributes.rarity));
  assert.equal(drops[0].collectionId, rt.dropCollectionId);
  assert.equal(drops[0].attributes.epoch, 0);
  assert.ok(rt.bal(miner.address) >= minerBefore + node.cfg.sealBonus, 'sealer earns the seal bonus');
  assert.equal(stratum.provers()[0].address, miner.address);
  ok('GPU PoW: Stratum shares seal the checkpoint; prover gets L2-NUM + Proof-of-GPU-Work NFT drop');

  // L1 state-root anchor
  assert.equal(l1.anchors.length, 1);
  assert.equal(l1.anchors[0].stateRoot, epoch0.stateRoot);
  assert.equal(l1.anchors[0].prevRoot, '0'.repeat(64));
  assert.equal(rt.getBlock(epoch0.slot).stateRoot, epoch0.stateRoot, 'anchored root equals the L2 block state root');
  assert.equal(await api('/api/l2/anchors').then((a) => a[0].txid), l1.anchors[0].txid);
  const proof = rt.stateProof('bridge/state');
  assert.ok(proof && verifyMerkleProof(proof, rt.store.rawAll() && (await import('./crypto.js')).merkleRoot(rt.store.rawAll()).toString('hex')));
  ok('Merkle state root (accounts + game world) anchored to L1 with hash-chain linkage');
}

// ---------- 6. L1 NFT bridge + L2 -> shielded L1 withdrawal ----------
{
  node.bridge.vaultKey = 'VAULT_PUBKEY';
  const l1Owner = 'l1owner-key';
  l1.mintL1Nft(l1NftMint, l1Owner);
  await l1.transferNft({ mintId: l1NftMint, from: l1Owner, to: 'VAULT_PUBKEY' });
  bridge.linkL1Key(l1Owner, user.address);
  assert.deepEqual(await bridge.pollNftDeposits(), [l1NftMint]);
  const receiptId = sha256hex('l1nft', l1NftMint);
  await until(() => rt.getNft(receiptId)?.owner === user.address, 8000, 'NFT receipt mint');
  assert.equal(rt.getNft(receiptId).collectionId, rt.receiptCollectionId);

  const burnArgs = { from: user.address, amount: (30n * NUM).toString(), l1Address: freshStealth, nonce: 7 };
  await sendOk([user], [ix(PROGRAMS.BRIDGE, 'bridge_withdraw', burnArgs)]);
  const dupExit = await send([user], [ix(PROGRAMS.BRIDGE, 'bridge_withdraw', burnArgs)]);
  assert.match(dupExit.err, /duplicate exit/);
  const tooMuch = await send([user], [ix(PROGRAMS.BRIDGE, 'bridge_withdraw', { ...burnArgs, amount: (1000n * NUM).toString(), nonce: 8 })]);
  assert.match(tooMuch.err, /vault backing|insufficient/);
  await sendOk([user], [ix(PROGRAMS.BRIDGE, 'bridge_nft_withdraw', { from: user.address, mintId: receiptId, l1Owner: 'l1owner-key' })]);
  const exitEpoch = Math.max(...(await api('/api/l2/bridge/exits')).map((x) => x.epoch));
  assert.ok(exitEpoch >= 1, 'exit happened after epoch 0 was anchored');

  // not payable before its epoch is anchored on L1
  assert.equal((await bridge.processExits()).length, 0);
  assert.equal(l1.shieldedBalance(freshStealth), 0n);

  const m = new Miner(miner.address);
  for (let e = 1; e <= exitEpoch; e++) { await m.mine(e); await finalizeEpoch(e); }
  const paid = await bridge.processExits();
  assert.equal(paid.length, 2);
  assert.equal(l1.shieldedBalance(freshStealth), 30n * NUM, 'RingCT payout to the fresh stealth address');
  assert.equal(l1.vault, 70n * NUM);
  assert.equal((await l1.getNft(l1NftMint)).owner, l1Owner, 'locked L1 NFT released to its owner');
  assert.equal((await bridge.processExits()).length, 0, 'no double payout');
  await assert.rejects(() => l1.bridgeExit({ exitId: [...l1.exits.keys()][0], epoch: 0, amount: 1n, destination: 'x' }), /already used/);
  assert.equal(l1.anchors.length, exitEpoch + 1);
  for (let i = 1; i < l1.anchors.length; i++) assert.equal(l1.anchors[i].prevRoot, l1.anchors[i - 1].stateRoot);
  assert.equal(bridge.status().pendingExits, 0);
  ok('L2 -> shielded L1: burn + exit gated on L1 anchor, single payout, NFT lock/release, exit-id replay rejected');
}

// ---------- 7. reward split + conservation, unstake cooldown, Solana JSON-RPC, WS ----------
{
  const anchors = consensus.anchors();
  assert.ok(anchors.length >= 2);
  // supply conservation: balances (incl. stake pool) == deposits - withdrawn + emitted + faucet(0)
  const st = rt.bridgeState();
  assert.equal(rt.totalSupply(), BigInt(st.deposited) - BigInt(st.withdrawn) + BigInt(st.emitted));
  ok('supply conservation: balances = deposited - withdrawn + emitted ');

  const unstaked = await until(async () => {
    if (rt.epoch < 2 + 0) return null;
    const r = await send([user], [ix(PROGRAMS.STAKE, 'stake_withdraw', { delegator: user.address, validator: v1.address })]);
    return r.err === null ? r : null;
  }, 20000, 'unstake cooldown');
  assert.equal(unstaked.err, null);
  ok('unstake cooldown elapses and stake can be withdrawn');

  const rpcCall = (method, params = []) => post('/', { jsonrpc: '2.0', id: 1, method, params }).then((j) => j.result);
  assert.ok((await rpcCall('getSlot')) > 0);
  assert.equal((await rpcCall('getEpochInfo')).slotsInEpoch, 8);
  assert.equal(BigInt((await rpcCall('getBalance', [creator.address])).value) > 0n, true);
  assert.equal((await rpcCall('getVoteAccounts')).current.length, 2);
  assert.equal(await rpcCall('getHealth'), 'ok');
  const status = await api('/api/l2/status');
  assert.equal(status.rewardSplitBps.pos, 5000);
  assert.equal(status.rewardSplitBps.pow, 5000);
  assert.equal(status.playerSlotRewardAtomic, '100000000');

  // Verify 0.0001 L2-NUM (100_000_000 atomic) per-slot drip for registered players and immediate spendability
  const slotPlayerA = generateKeypair();
  const slotPlayerB = generateKeypair();
  await post('/api/l2/game/register', { player: slotPlayerA.address, name: 'SlotAlice' });
  await post('/api/l2/game/register', { player: slotPlayerB.address, name: 'SlotBob' });
  const a0 = await api(`/api/l2/address/${slotPlayerA.address}`);
  const b0 = await api(`/api/l2/address/${slotPlayerB.address}`);
  const startSlot = rt.slot;
  await until(() => rt.slot >= startSlot + 12, 8000, '12 slots for player slot rewards');
  const endSlot = rt.slot;
  const a1 = await api(`/api/l2/address/${slotPlayerA.address}`);
  const b1 = await api(`/api/l2/address/${slotPlayerB.address}`);
  const aDelta = BigInt(a1.slotRewards) - BigInt(a0.slotRewards);
  const bDelta = BigInt(b1.slotRewards) - BigInt(b0.slotRewards);
  assert.ok(aDelta >= 12n * 100_000_000n && aDelta === BigInt(endSlot - startSlot) * 100_000_000n || aDelta >= 12n * 100_000_000n);
  assert.ok(bDelta >= 12n * 100_000_000n);
  assert.equal(BigInt(a1.lamports), BigInt(a1.slotRewards));
  assert.equal(BigInt(b1.lamports), BigInt(b1.slotRewards));
  // Spend slot-earned L2-NUM directly via System transfer (txFee 1_000_000 + transfer 50_000_000 <= 1_200_000_000)
  await sendOk([slotPlayerA], [ix(PROGRAMS.SYSTEM, 'transfer', { from: slotPlayerA.address, to: slotPlayerB.address, amount: '50000000' })]);
  assert.ok(rt.bal(slotPlayerB.address) >= BigInt(b1.lamports) + 50_000_000n);
  ok('registered L2 players earn 0.0001 L2-NUM (100_000_000 atomic) per slot and can spend it immediately');

  const key = Buffer.from('dGhlIHNhbXBsZSBub25jZQ==', 'base64').toString('base64');
  const frames = await new Promise((resolve, reject) => {
    const s = net.connect(rpc.port, '127.0.0.1');
    let data = Buffer.alloc(0);
    s.write(`GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    s.on('data', (d) => { data = Buffer.concat([data, d]); if (data.toString().includes('slotNotification')) { s.destroy(); resolve(data.toString()); } });
    s.on('error', reject);
    setTimeout(() => reject(new Error('no ws frame')), 5000);
  });
  assert.match(frames, /101 Switching Protocols/);
  ok('Solana-style JSON-RPC and WebSocket slot notifications');
}

consensus.stop();
await node.close();
console.log(`\nAll ${passed} test groups passed.`);
process.exit(0);
