import crypto from 'node:crypto';

export const sha256 = (...parts) => {
  const h = crypto.createHash('sha256');
  for (const p of parts) h.update(typeof p === "number" || typeof p === "bigint" ? String(p) : p);
  return h.digest();
};
export const sha256hex = (...parts) => sha256(...parts).toString('hex');
export const sha256d = (...parts) => sha256(sha256(...parts));

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58encode(buf) {
  let n = BigInt('0x' + (buf.toString('hex') || '0'));
  let out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b === 0) out = '1' + out; else break; }
  return out;
}
export function b58decode(str) {
  let n = 0n;
  for (const c of str) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error('invalid base58');
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  let buf = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  let zeros = 0;
  for (const c of str) { if (c === '1') zeros++; else break; }
  return Buffer.concat([Buffer.alloc(zeros), buf]);
}

export const ADDR_PREFIX = 'numL2_';
export const toAddress = (pub) => ADDR_PREFIX + b58encode(pub);
export function fromAddress(addr) {
  if (typeof addr !== 'string' || !addr.startsWith(ADDR_PREFIX)) throw new Error(`bad L2 address: ${addr}`);
  const buf = b58decode(addr.slice(ADDR_PREFIX.length));
  if (buf.length !== 32) throw new Error(`bad L2 address length: ${addr}`);
  return buf;
}
export const isAddress = (addr) => { try { fromAddress(addr); return true; } catch { return false; } };

// Program Derived Address: hash-derived, has no private key; only the owning program may move its funds.
export function derivePda(programId, seeds) {
  const h = sha256(Buffer.from('numL2PDA'), Buffer.from(programId), ...seeds.map((s) => Buffer.from(String(s))));
  return toAddress(h);
}

export function generateKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const secret = Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url');
  return keypairFromSecret(secret, pub);
}
export function keypairFromSecret(secret, pub) {
  if (secret.length !== 32) throw new Error('Ed25519 secret must be 32 bytes');
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), secret]),
    format: 'der',
    type: 'pkcs8',
  });
  const derivedPub = Buffer.from(crypto.createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url');
  if (pub && !pub.equals(derivedPub)) throw new Error('Ed25519 public key does not match secret');
  pub ??= derivedPub;
  return { pubkey: pub, secret, address: toAddress(pub), privateKey };
}
export const sign = (kp, msg) => crypto.sign(null, Buffer.from(msg), kp.privateKey);
export function verify(address, msg, sig) {
  try {
    const x = fromAddress(address).toString('base64url');
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
    return crypto.verify(null, Buffer.from(msg), key, Buffer.from(sig, 'base64'));
  } catch { return false; }
}

// Deterministic JSON (sorted keys, bigint-safe) used for signing and hashing.
export function canonical(v) {
  if (typeof v === 'bigint') return JSON.stringify(v.toString());
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  }
  return JSON.stringify(v ?? null);
}

// ---- Merkle tree over (key, value) leaves ----
const leafHash = (k, v) => sha256(Buffer.from([0]), Buffer.from(k), Buffer.from([0]), Buffer.from(v));
const nodeHash = (l, r) => sha256(Buffer.from([1]), l, r);

export function merkleRoot(entries) {
  if (!entries.length) return sha256(Buffer.alloc(0));
  let level = entries.map(([k, v]) => leafHash(k, v));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(nodeHash(level[i], level[i + 1] ?? level[i]));
    level = next;
  }
  return level[0];
}

export function merkleProof(entries, key) {
  let idx = entries.findIndex(([k]) => k === key);
  if (idx < 0) return null;
  const value = entries[idx][1];
  let level = entries.map(([k, v]) => leafHash(k, v));
  const path = [];
  while (level.length > 1) {
    const sibling = idx ^ 1;
    path.push({ hash: (level[sibling] ?? level[idx]).toString('hex'), left: sibling < idx });
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(nodeHash(level[i], level[i + 1] ?? level[i]));
    level = next;
    idx = Math.floor(idx / 2);
  }
  return { key, value, path };
}

export function verifyMerkleProof(proof, rootHex) {
  let h = leafHash(proof.key, proof.value);
  for (const step of proof.path) {
    const s = Buffer.from(step.hash, 'hex');
    h = step.left ? nodeHash(s, h) : nodeHash(h, s);
  }
  return h.toString('hex') === rootHex;
}

export const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
