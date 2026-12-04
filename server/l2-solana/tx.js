// Client-side helpers: build and sign L2 transactions.
import { sign } from './crypto.js';
import { Runtime } from './runtime.js';

export const ix = (program, type, args) => ({ program, type, args });

export function buildTx({ feePayer, signers, instructions, recentBlockhash }) {
  const tx = { feePayer: feePayer.address, recentBlockhash, instructions, signatures: {} };
  const msg = Runtime.message(tx);
  for (const kp of new Set([feePayer, ...(signers ?? [])])) tx.signatures[kp.address] = sign(kp, msg).toString('base64');
  return tx;
}
