// GPU prover Stratum endpoint (JSON-lines over TCP), stratum+tcp://0.0.0.0:3335.
//   -> {"id":1,"method":"mining.subscribe","params":["agent/1.0"]}
//   -> {"id":2,"method":"mining.authorize","params":["numL2_<addr>.rig1","x"]}
//   <- {"method":"mining.set_target","params":[shareDifficulty]}
//   <- {"method":"mining.notify","params":[jobId, header, epoch, sealDifficulty, algo]}
//   -> {"id":3,"method":"mining.submit","params":["numL2_<addr>.rig1", jobId, nonceHex]}
// The PoW is the placeholder in pow.js; the wire protocol is what a KawPow pool front-end would reuse.
import net from 'node:net';
import { isAddress } from './crypto.js';

export class StratumServer {
  constructor({ consensus, cfg }) {
    this.consensus = consensus;
    this.cfg = cfg;
    this.clients = new Set();
    this.stats = new Map(); // prover address -> { accepted, rejected, workers:Set, lastSeen }
    this.server = net.createServer((sock) => this.#onConnection(sock));
    consensus.on('job', (job) => this.broadcastJob(job));
  }
  listen() {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.cfg.stratumPort, this.cfg.stratumHost, () => { this.port = this.server.address().port; resolve(this.port); });
    });
  }
  close() { for (const c of this.clients) c.sock.destroy(); return new Promise((r) => this.server.close(r)); }

  #send(client, msg) { if (!client.sock.destroyed) client.sock.write(JSON.stringify(msg) + '\n'); }
  #notify(client, job) {
    this.#send(client, { id: null, method: 'mining.set_target', params: [job.shareDifficulty] });
    this.#send(client, { id: null, method: 'mining.notify', params: [job.jobId, job.header, job.epoch, job.sealDifficulty, job.algo] });
  }
  broadcastJob(job) { if (job) for (const c of this.clients) if (c.address) this.#notify(c, job); }

  #stat(addr, worker) {
    if (!this.stats.has(addr)) this.stats.set(addr, { address: addr, accepted: 0, rejected: 0, sealed: 0, workers: new Set(), lastSeen: 0 });
    const s = this.stats.get(addr);
    if (worker) s.workers.add(worker);
    s.lastSeen = Date.now();
    return s;
  }
  provers() {
    return [...this.stats.values()].map((s) => ({ ...s, workers: [...s.workers] })).sort((a, b) => b.accepted - a.accepted);
  }

  #onConnection(sock) {
    const client = { sock, address: null, worker: null };
    this.clients.add(client);
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (d) => {
      buf += d;
      if (buf.length > 65536) return sock.destroy();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this.#handle(client, line);
      }
    });
    sock.on('close', () => this.clients.delete(client));
    sock.on('error', () => {});
  }

  #handle(client, line) {
    let m;
    try { m = JSON.parse(line); } catch { return this.#send(client, { id: null, result: null, error: [20, 'bad json'] }); }
    const reply = (result, error = null) => this.#send(client, { id: m.id ?? null, result, error });
    switch (m.method) {
      case 'mining.subscribe': return reply([[['mining.notify', 'numl2']], 'extranonce', 8]);
      case 'mining.authorize': {
        const [user] = m.params ?? [];
        const [addr, worker = 'default'] = String(user).split('.');
        if (!isAddress(addr)) return reply(false, [24, 'worker must be numL2_<address>[.worker]']);
        client.address = addr;
        client.worker = worker;
        this.#stat(addr, worker);
        reply(true);
        const job = this.consensus.currentJob();
        if (job) this.#notify(client, job);
        return undefined;
      }
      case 'mining.submit': {
        if (!client.address) return reply(false, [24, 'unauthorized']);
        const [, jobId, nonce] = m.params ?? [];
        const r = this.consensus.submitShare({ jobId, nonce: String(nonce), prover: client.address });
        const s = this.#stat(client.address, client.worker);
        if (r.accepted) { s.accepted += 1; if (r.sealed) s.sealed += 1; } else s.rejected += 1;
        return reply(r.accepted, r.accepted ? null : [23, r.error]);
      }
      default: return reply(null, [20, `unknown method ${m.method}`]);
    }
  }
}
