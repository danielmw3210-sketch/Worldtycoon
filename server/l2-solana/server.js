// Experimental L2 node entrypoint. Never binds 48080-48083 (live production) or 3334.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createNode } from './node.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.NUMISTACOIN_TESTNET_DIR ?? path.join(here, 'data');
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const node = await createNode({ faucet: process.env.L2_FAUCET === 'true' }, {
  keysFile: process.env.L2_KEYS_FILE ?? path.join(dataDir, 'keys.json'),
  vaultKey: process.env.L1_VAULT_PUBKEY ?? null,
});
node.consensus.start();
setInterval(() => node.bridge.tick().catch((e) => console.error('[bridge]', e.message)), 3000);
node.consensus.on('anchored', (a) => console.log(`[anchor] epoch ${a.epoch} root ${a.stateRoot.slice(0, 16)}… L1 tx ${a.txid.slice(0, 16)}…`));
node.consensus.on('error', (e) => console.error('[consensus]', e.message));
console.log(`L2 slots every ${node.cfg.slotMs}ms | RPC http://${node.cfg.host}:${node.rpc.port} | stratum+tcp://0.0.0.0:${node.stratum.port}`);
console.log(`admin (earns ${node.cfg.adminBlockReward} atomic L2-NUM/block): ${node.keys.admin.address}`);
console.log(`L1 mode: ${process.env.L1_MODE === 'rpc' ? 'daemon ' + node.cfg.l1RpcUrl : 'in-process mock'}`);
