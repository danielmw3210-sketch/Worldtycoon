import { createHmac } from 'node:crypto';
import { keypairFromSecret } from '../l2-solana/crypto.js';
import { buildTx, ix } from '../l2-solana/tx.js';
import { PROGRAMS } from '../l2-solana/runtime.js';

const PLAYER_SECRET_ENV = 'L2_PLAYER_SECRET';

export class L2Client {
  constructor({
    rpcUrl = process.env.L2_RPC_URL || 'http://127.0.0.1:58899',
    playerSecret = process.env[PLAYER_SECRET_ENV],
    fetchImpl = fetch
  } = {}) {
    let parsed;
    try {
      parsed = new URL(rpcUrl);
    } catch {
      throw new Error('L2_RPC_URL must be an HTTP(S) URL');
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
        parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new Error('L2_RPC_URL must be an HTTP(S) origin without credentials, path, query, or fragment');
    }
    this.baseUrl = parsed.toString().replace(/\/+$/, '');
    this.playerSecret = playerSecret;
    this.fetchImpl = fetchImpl;
    this.playerJobs = new Map();
  }

  playerAddress(username) {
    return this.keypair(username).address;
  }

  keypair(username) {
    if (!this.playerSecret) {
      const error = new Error(`${PLAYER_SECRET_ENV} is required to create an L2 player address`);
      error.status = 503;
      throw error;
    }
    if (String(this.playerSecret).length < 32) {
      const error = new Error(`${PLAYER_SECRET_ENV} must contain at least 32 characters`);
      error.status = 503;
      throw error;
    }
    const name = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,32}$/.test(name)) {
      throw new Error('Invalid Worldtycoon username for L2 registration');
    }
    const seed = createHmac('sha256', this.playerSecret)
      .update(`worldtycoon:l2-player:v1:${name}`)
      .digest();
    return keypairFromSecret(seed);
  }

  async request(path, { method = 'GET', body } = {}) {
    let response;
    try {
      response = await this.fetchImpl(new URL(path, `${this.baseUrl}/`), {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(5000)
      });
    } catch (cause) {
      const error = new Error(`L2 node is unavailable at ${this.baseUrl}`);
      error.status = 503;
      error.cause = cause;
      throw error;
    }

    let data;
    try {
      data = await response.json();
    } catch (cause) {
      const error = new Error(`L2 node returned invalid JSON (HTTP ${response.status})`);
      error.status = 502;
      error.cause = cause;
      throw error;
    }
    if (!response.ok) {
      const error = new Error(data?.error || `L2 node request failed (HTTP ${response.status})`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  ensureRegistered(username) {
    const address = this.playerAddress(username);
    const inFlight = this.playerJobs.get(address);
    if (inFlight) return inFlight;
    const job = this.#ensureRegistered(username, address).finally(() => {
      if (this.playerJobs.get(address) === job) this.playerJobs.delete(address);
    });
    this.playerJobs.set(address, job);
    return job;
  }

  async #ensureRegistered(username, address) {
    let player;
    try {
      player = await this.request(`/api/l2/game/player/${encodeURIComponent(address)}`);
    } catch (error) {
      if (error.status !== 404) throw error;
    }

    if (!player) {
      const registration = await this.request('/api/l2/game/register', {
        method: 'POST',
        body: { player: address, name: username }
      });
      if (registration.status === 'failed') {
        try {
          player = await this.request(`/api/l2/game/player/${encodeURIComponent(address)}`);
        } catch (error) {
          if (error.status !== 404) throw error;
        }
        if (!player) throw new Error(registration.err || 'L2 player registration failed');
      }
      if (!player) player = await this.request(`/api/l2/game/player/${encodeURIComponent(address)}`);
    }

    const [account, balance] = await Promise.all([
      this.request(`/api/l2/address/${encodeURIComponent(address)}`),
      this.request('/', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'getBalance', params: [address] } })
    ]);
    return {
      address,
      player: player.player || player,
      balanceAtomic: String(balance?.result?.value ?? '0'),
      slotRewards: String(account.slotRewards ?? '0'),
      tokens: account.tokens || []
    };
  }

  async gameAction(username, action, payload, patch, transfers = [], nftSwaps = []) {
    const { address } = await this.ensureRegistered(username);
    return this.request(`/api/l2/game/${action}`, {
      method: 'POST',
      body: { player: address, action, payload, patch, transfers, nftSwaps }
    });
  }

  async submitPlayerTransaction(username, instructions, additionalSignerNames = []) {
    const player = this.keypair(username);
    const additionalSigners = additionalSignerNames.map(name => this.keypair(name));
    const latest = await this.request('/', {
      method: 'POST',
      body: { jsonrpc: '2.0', id: 1, method: 'getLatestBlockhash', params: [] }
    });
    const recentBlockhash = latest?.result?.blockhash;
    if (!recentBlockhash) throw new Error('L2 node did not return a recent blockhash');
    const tx = buildTx({
      feePayer: player,
      signers: additionalSigners,
      instructions: instructions.map(instruction => ix(instruction.program, instruction.type, instruction.args)),
      recentBlockhash
    });
    const response = await this.request('/api/l2/game/tx?wait=1', {
      method: 'POST',
      body: { tx }
    });
    if (response.result?.err) throw new Error(response.result.err);
    return response;
  }

  async stake(username, type, args) {
    const player = this.keypair(username);
    if (type === 'stake_deposit') args.validator = player.address;
    if (type === 'stake_delegate' || type === 'stake_unstake' || type === 'stake_withdraw') {
      args.delegator = player.address;
    }
    return this.submitPlayerTransaction(username, [{ program: PROGRAMS.STAKE, type, args }]);
  }
}
