// Assembles a full experimental L2 node (runtime + hybrid consensus + stratum + bridge + RPC).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { generateKeypair, keypairFromSecret } from './crypto.js';
import { Runtime } from './runtime.js';
import { HybridConsensus } from './consensus.js';
import { StratumServer } from './stratum.js';
import { Bridge } from './bridge.js';
import { L2Server } from './rpc.js';
import { MockL1, RpcL1Client } from './l1.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function loadKeys(file) {
  if (file) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { admin: keypairFromSecret(Buffer.from(j.admin, 'hex')), bridge: keypairFromSecret(Buffer.from(j.bridge, 'hex')) };
    } catch { /* generate below */ }
  }
  const keys = { admin: generateKeypair(), bridge: generateKeypair() };
  if (file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ admin: keys.admin.secret.toString('hex'), bridge: keys.bridge.secret.toString('hex') }), { mode: 0o600 });
  }
  return keys;
}

export async function createNode(overrides = {}, { keysFile = null, vaultKey = null, l1 = null, listen = true, serveUi = true } = {}) {
  const cfg = loadConfig(overrides);
  const keys = loadKeys(keysFile);
  const runtime = new Runtime(cfg, { treasury: keys.admin.address, bridgeAuthority: keys.bridge.address });
  if (!l1) {
    l1 = process.env.L1_MODE === 'rpc'
      ? new RpcL1Client({ daemonUrl: cfg.l1RpcUrl, walletUrl: cfg.l1WalletRpcUrl })
      : new MockL1({ authority: keys.bridge.address });
  }
  const consensus = new HybridConsensus({ runtime, l1, cfg });
  const stratum = new StratumServer({ consensus, cfg });
  const bridge = new Bridge({ runtime, consensus, l1, authorityKeypair: keys.bridge, cfg });
  bridge.vaultKey = vaultKey ?? process.env.L1_VAULT_PUBKEY ?? null;
  const rpc = new L2Server({
    runtime, consensus, bridge, stratum, cfg, gameAuthority: keys.admin,
    staticDir: serveUi ? path.join(here, 'ui') : null,
  });
  if (listen) { await stratum.listen(); await rpc.listen(); }
  return {
    cfg, keys, runtime, consensus, stratum, bridge, rpc, l1,
    async close() { consensus.stop(); await rpc.close(); await stratum.close(); runtime.close(); },
  };
}
