// HTTP surface on 58899: Solana-style JSON-RPC (POST /), explorer + bridge + staking REST (/api/l2/*),
// the Worldtycoon Fast-L2 game API (/api/l2/game/*, or any /api/* call carrying `X-Game-Layer: l2`),
// and a minimal RFC6455 WebSocket (/ws) for slot subscriptions.
import http from 'node:http';
import crypto from 'node:crypto';
import { isAddress } from './crypto.js';
import { Runtime, PROGRAMS } from './runtime.js';
import { buildTx, ix } from './tx.js';
import { gameQueries } from './game.js';

const CORS = {
  'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,x-game-layer',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));

/** `X-Game-Layer: l2` routing: maps an existing Worldtycoon /api/<x> call onto /api/l2/game/<x>. */
export function routeGameLayer(req) {
  const url = req.url ?? '';
  if (String(req.headers?.['x-game-layer'] ?? '').toLowerCase() === 'l2' && url.startsWith('/api/') && !url.startsWith('/api/l2/')) {
    req.url = `/api/l2/game/${url.slice('/api/'.length)}`;
  }
  return req;
}

export class L2Server {
  constructor({ runtime, consensus, bridge, stratum, cfg, gameAuthority, staticDir = null }) {
    Object.assign(this, { rt: runtime, consensus, bridge, stratum, cfg, gameAuthority, staticDir });
    this.ws = new Set();
    this.server = http.createServer((req, res) => this.#handle(req, res).catch((e) => this.#error(res, e)));
    this.server.on('upgrade', (req, sock) => this.#upgrade(req, sock));
    runtime.listeners.add((block) => this.#broadcast({ method: 'slotNotification', params: { slot: block.slot, epoch: block.epoch, hash: block.hash, txCount: block.txCount } }));
  }
  listen() {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.cfg.rpcPort, this.cfg.host, () => { this.port = this.server.address().port; resolve(this.port); });
    });
  }
  close() { for (const s of this.ws) s.destroy(); this.server.closeAllConnections?.(); return new Promise((r) => this.server.close(r)); }

  #error(res, e) {
    if (res.headersSent) return;
    res.writeHead(e.status ?? 400, { 'content-type': 'application/json', ...CORS });
    res.end(json({ error: e.message }));
  }
  #reply(res, status, body) { res.writeHead(status, { 'content-type': 'application/json', ...CORS }); res.end(json(body)); }
  async #body(req) {
    const chunks = [];
    let n = 0;
    for await (const c of req) { n += c.length; if (n > 262144) throw Object.assign(new Error('body too large'), { status: 413 }); chunks.push(c); }
    const t = Buffer.concat(chunks).toString();
    return t ? JSON.parse(t) : {};
  }

  waitForTx(hash, timeoutMs = 5000) {
    return new Promise((resolve) => {
      const existing = this.rt.getTx(hash);
      if (existing) return resolve(existing);
      const t = setTimeout(() => { this.rt.listeners.delete(l); resolve(null); }, timeoutMs);
      const l = () => { const r = this.rt.getTx(hash); if (r) { clearTimeout(t); this.rt.listeners.delete(l); resolve(r); } };
      this.rt.listeners.add(l);
    });
  }

  /** Relay: the game authority signs and pays the fee for an action on behalf of a player. */
  async #relay(program, type, args, wait) {
    if (!this.gameAuthority) throw new Error('game relay disabled');
    const tx = buildTx({
      feePayer: this.gameAuthority, instructions: [ix(program, type, args)],
      recentBlockhash: this.rt.store.get(`blockhash/${this.rt.slot}`),
    });
    const hash = this.rt.submit(tx);
    if (!wait) return { signature: hash };
    const r = await this.waitForTx(hash);
    if (!r) return { signature: hash, status: 'pending' };
    return { signature: hash, status: r.err ? 'failed' : 'finalized', err: r.err, slot: r.slot, events: r.events };
  }

  async #handle(req, res) {
    routeGameLayer(req);
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const q = url.searchParams;
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }

    if (req.method === 'POST' && p === '/') return this.#jsonRpc(req, res);
    if (p === '/health') return this.#reply(res, 200, { ok: true, slot: this.rt.slot });

    if (p.startsWith('/api/l2/game/')) return this.#game(req, res, p.slice('/api/l2/game/'.length), q);
    if (p.startsWith('/api/l2/')) return this.#rest(req, res, p.slice('/api/l2/'.length), q);

    if (this.staticDir && req.method === 'GET') return this.#static(res, p);
    return this.#reply(res, 404, { error: 'not found' });
  }

  async #static(res, p) {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const rel = p === '/' ? 'index.html' : p.slice(1);
    const file = path.resolve(this.staticDir, rel);
    if (!file.startsWith(path.resolve(this.staticDir))) return this.#reply(res, 403, { error: 'forbidden' });
    try {
      const data = await fs.readFile(file);
      const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] ?? 'application/octet-stream';
      res.writeHead(200, { 'content-type': type, ...CORS });
      res.end(data);
    } catch { this.#reply(res, 404, { error: 'not found' }); }
  }

  // ---------- Solana-style JSON-RPC ----------
  async #jsonRpc(req, res) {
    const msg = await this.#body(req);
    const run = async (m) => {
      try { return { jsonrpc: '2.0', id: m.id ?? null, result: await this.#rpcMethod(m.method, m.params ?? []) }; }
      catch (e) { return { jsonrpc: '2.0', id: m.id ?? null, error: { code: -32000, message: e.message } }; }
    };
    this.#reply(res, 200, Array.isArray(msg) ? await Promise.all(msg.map(run)) : await run(msg));
  }
  async #rpcMethod(method, params) {
    const rt = this.rt;
    switch (method) {
      case 'getHealth': return 'ok';
      case 'getSlot': case 'getBlockHeight': return rt.slot;
      case 'getEpochInfo': return { epoch: rt.epoch, slotIndex: rt.slot % this.cfg.slotsPerEpoch, slotsInEpoch: this.cfg.slotsPerEpoch, absoluteSlot: rt.slot };
      case 'getLatestBlockhash': return { blockhash: rt.store.get(`blockhash/${rt.slot}`), slot: rt.slot };
      case 'getBlock': return rt.getBlock(params[0]);
      case 'getBalance': return { value: rt.bal(params[0]).toString() };
      case 'getAccountInfo': return rt.account(params[0]);
      case 'getTokenAccountsByOwner': return rt.account(params[0]).tokens;
      case 'getTransaction': return rt.getTx(params[0]);
      case 'sendTransaction': return rt.submit(params[0]);
      case 'getVoteAccounts': return { current: rt.validators() };
      case 'getStateRoot': return rt.stateRoot();
      case 'getNft': return rt.getNft(params[0]);
      case 'requestAirdrop': {
        if (!this.cfg.faucet) throw new Error('faucet disabled');
        return this.#airdrop(params[0], params[1]);
      }
      default: throw new Error(`method not found: ${method}`);
    }
  }
  #airdrop(to, amount) {
    if (!isAddress(to)) throw new Error('bad address');
    const amt = BigInt(amount);
    if (amt > 1000n * 10n ** 12n) throw new Error('airdrop too large');
    // Dev faucet credits unbacked L2-NUM. It is tracked as emission so it can never be bridged out.
    this.rt.reward(to, amt, 'faucet');
    return { to, amount: amt.toString() };
  }

  // ---------- explorer / staking / bridge REST ----------
  async #rest(req, res, route, q) {
    const rt = this.rt;
    const seg = route.split('/').filter(Boolean);
    const send = (b) => this.#reply(res, 200, b);
    const notFound = () => this.#reply(res, 404, { error: 'not found' });

    if (req.method === 'POST') {
      const body = await this.#body(req);
      if (route === 'tx') {
        const hash = rt.submit(body.tx ?? body);
        return send(q.get('wait') ? { signature: hash, result: await this.waitForTx(hash) } : { signature: hash });
      }
      if (route === 'airdrop') {
        if (!this.cfg.faucet) return this.#reply(res, 403, { error: 'faucet disabled' });
        return send(this.#airdrop(body.address, body.amount));
      }
      if (route === 'consensus/attest') return send(this.consensus.attest(body));
      if (route === 'bridge/poll') return send(await this.bridge.tick());
      return notFound();
    }

    switch (seg[0]) {
      case 'status': return send({
        slot: rt.slot, epoch: rt.epoch, slotMs: this.cfg.slotMs, slotsPerEpoch: this.cfg.slotsPerEpoch, stateRoot: rt.stateRoot(),
        admin: rt.chain.treasury, adminBlockReward: this.cfg.adminBlockReward.toString(),
        playerSlotRewardAtomic: this.cfg.playerSlotReward.toString(),
        tipHash: rt.chain.tipHash, validators: this.consensus.eligibleValidators().length, mempool: rt.mempool.size,
        rewardSplitBps: this.cfg.rewardSplitBps, lastAnchoredEpoch: this.consensus.lastAnchoredEpoch(),
        faucetEnabled: this.cfg.faucet,
        ports: { rpc: this.port, stratum: this.stratum?.port },
      });
      case 'blocks': return send(rt.getBlocks(Math.min(Number(q.get('limit') ?? 20), 100), q.get('before') ? Number(q.get('before')) : Infinity));
      case 'block': return rt.getBlock(Number(seg[1])) ? send(rt.getBlock(Number(seg[1]))) : notFound();
      case 'tx': return rt.getTx(seg[1]) ? send(rt.getTx(seg[1])) : notFound();
      case 'address':
        if (seg[2] === 'nfts') return send(rt.nftsByOwner(seg[1]));
        if (seg[2] === 'txs') return send(rt.getTxsByAddress(seg[1]).map((h) => rt.getTx(h)));
        return send({ ...rt.account(seg[1]), delegations: rt.delegationsOf(seg[1]) });
      case 'nft': return rt.getNft(seg[1]) ? send(rt.getNft(seg[1])) : notFound();
      case 'collections': return send(rt.collections());
      case 'collection': return rt.getCollection(seg[1]) ? send(rt.getCollection(seg[1])) : notFound();
      case 'validators': return send(rt.validators().map((v) => ({
        ...v, delegations: rt.delegations(v.address).length, eligible: BigInt(v.active) >= this.cfg.minValidatorStake,
      })).sort((a, b) => (BigInt(b.active) > BigInt(a.active) ? 1 : -1)));
      case 'provers': return send(this.stratum ? this.stratum.provers() : []);
      case 'checkpoints': return send(this.consensus.checkpoints());
      case 'anchors': return send(this.consensus.anchors());
      case 'supply': return send({ total: rt.totalSupply().toString(), ...rt.bridgeState() });
      case 'blockhash': return send({ blockhash: rt.store.get(`blockhash/${rt.slot}`), slot: rt.slot });
      case 'state-proof': return send({ root: rt.stateRoot(), accountsProof: rt.stateProof(q.get('key')) });
      case 'bridge':
        if (seg[1] === 'status') return send(this.bridge.status());
        if (seg[1] === 'deposit-address') return send(await this.bridge.depositAddress(q.get('address')));
        if (seg[1] === 'exits') return send(rt.store.list('bridge/exit/').map(([, v]) => v));
        if (seg[1] === 'payouts') return send(this.bridge.payouts());
        return notFound();
      default: return notFound();
    }
  }

  // ---------- Worldtycoon Fast-L2 game API ----------
  async #game(req, res, route, q) {
    const rt = this.rt;
    const seg = route.split('/').filter(Boolean);
    const send = (b) => this.#reply(res, 200, b);
    const wait = q.get('wait') !== '0';

    if (req.method === 'POST') {
      const body = await this.#body(req);
      if (body.tx) { // player-signed transaction
        const hash = rt.submit(body.tx);
        return send(wait ? { signature: hash, result: await this.waitForTx(hash) } : { signature: hash });
      }
      if (route === 'register') return send(await this.#relay(PROGRAMS.GAME, 'register', { player: body.player, name: body.name }, wait));
      if (route === 'mint-nft') {
        return send(await this.#relay(PROGRAMS.GAME, 'mintAssetNft', { owner: body.owner, name: body.name, metadataUri: body.metadataUri, attributes: body.attributes }, wait));
      }
      // Any other path is a Worldtycoon gameplay action (e.g. plots/buy, guilds/create, market/list).
      return send(await this.#relay(PROGRAMS.GAME, 'action', {
        player: body.player, action: route, payload: body.payload ?? null,
        patch: body.patch ?? [], transfers: body.transfers ?? [], nftSwaps: body.nftSwaps ?? [],
      }, wait));
    }

    switch (seg[0]) {
      case 'players': return send(gameQueries.players(rt));
      case 'player': return gameQueries.player(rt, seg[1]) ? send({ ...gameQueries.player(rt, seg[1]), account: rt.account(seg[1]) }) : this.#reply(res, 404, { error: 'not registered' });
      case 'namespaces': return send(gameQueries.namespaces(rt));
      case 'docs': return seg[2] ? send(gameQueries.doc(rt, seg[1], seg[2])) : send(gameQueries.docs(rt, seg[1], q.get('owner')));
      case 'actions': return send(gameQueries.actions(rt, seg[1], Number(q.get('limit') ?? 50)));
      default: return this.#reply(res, 404, { error: 'not found' });
    }
  }

  // ---------- WebSocket (slotSubscribe) ----------
  #upgrade(req, sock) {
    if (new URL(req.url, 'http://x').pathname !== '/ws') return sock.destroy();
    const key = req.headers['sec-websocket-key'];
    if (!key) return sock.destroy();
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    this.ws.add(sock);
    sock.on('close', () => this.ws.delete(sock));
    sock.on('error', () => {});
    sock.on('data', (buf) => {
      const op = buf[0] & 0x0f;
      if (op === 0x8) return sock.end();
      if (op !== 0x1) return undefined;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
      const mask = buf.subarray(off, off + 4);
      const data = Buffer.from(buf.subarray(off + 4, off + 4 + len).map((b, i) => b ^ mask[i % 4]));
      try {
        const m = JSON.parse(data.toString());
        if (m.method === 'slotSubscribe') this.#frame(sock, { jsonrpc: '2.0', id: m.id, result: 1 });
      } catch { /* ignore */ }
      return undefined;
    });
  }
  #frame(sock, obj) {
    const data = Buffer.from(json(obj));
    const head = data.length < 126 ? Buffer.from([0x81, data.length]) : Buffer.from([0x81, 126, data.length >> 8, data.length & 255]);
    if (!sock.destroyed) sock.write(Buffer.concat([head, data]));
  }
  #broadcast(obj) { for (const s of this.ws) this.#frame(s, obj); }
}
export { Runtime };
