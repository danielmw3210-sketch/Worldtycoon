// Placeholder GPU PoW ("kawpow-lite"): double SHA-256 over header + nonce.
// It is a pluggable verifier, NOT real KawPow/Ethash: real GPU miners cannot mine against it.
// Swap `powHash` for a KawPow verifier (e.g. via a native addon) without touching consensus.
import { sha256d, u64le } from './crypto.js';

const MAX = (1n << 256n) - 1n;

export const POW_ALGO = 'kawpow-lite/sha256d';

export function powHash(headerHex, nonceHex) {
  return sha256d(Buffer.from(headerHex, 'hex'), Buffer.from(nonceHex.padStart(16, '0'), 'hex'));
}
/** A hash meets `difficulty` when hash * difficulty <= 2^256 - 1 (expected `difficulty` attempts). */
export function meetsDifficulty(hash, difficulty) {
  return BigInt('0x' + hash.toString('hex')) * BigInt(difficulty) <= MAX;
}
export function checkShare(headerHex, nonceHex, difficulty) {
  if (!/^[0-9a-f]{1,16}$/i.test(nonceHex)) return { valid: false };
  const hash = powHash(headerHex, nonceHex);
  return { valid: meetsDifficulty(hash, difficulty), hash: hash.toString('hex') };
}
/** CPU reference solver used by the tests and the demo miner. */
export function solve(headerHex, difficulty, start = 0) {
  for (let n = start; n < start + 50_000_000; n++) {
    const nonceHex = u64le(n).toString('hex');
    if (meetsDifficulty(powHash(headerHex, nonceHex), difficulty)) return nonceHex;
  }
  return null;
}
