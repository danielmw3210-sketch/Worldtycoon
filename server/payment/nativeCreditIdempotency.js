function assertDatabase(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new Error('Durable native credit idempotency requires the SQLite database');
  }
}

function normalizeHashes(txHashes) {
  if (!Array.isArray(txHashes)) throw new Error('Native credit transaction hashes must be an array');
  return [...new Set(txHashes.map(hash => String(hash || '').trim().toLowerCase()))]
    .map(hash => {
      if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Native credit transaction hash is invalid');
      return hash;
    });
}

export function ensureNativeCreditClaimsTable(db) {
  assertDatabase(db);
  db.exec(`CREATE TABLE IF NOT EXISTS native_credit_claims (
    account_index INTEGER NOT NULL,
    tx_hash TEXT NOT NULL,
    username TEXT NOT NULL,
    claimed_at TEXT NOT NULL,
    PRIMARY KEY (account_index, tx_hash)
  )`);
}

export function findUnclaimedNativeCreditTransactions(db, accountIndex, txHashes) {
  ensureNativeCreditClaimsTable(db);
  const account = Number(accountIndex);
  if (!Number.isInteger(account) || account < 0) throw new Error('Native credit account index is invalid');
  const hashes = normalizeHashes(txHashes);
  const exists = db.prepare(
    'SELECT 1 FROM native_credit_claims WHERE account_index = ? AND tx_hash = ?'
  );
  return hashes.filter(hash => !exists.get(account, hash));
}

export function claimNativeCreditTransactions(db, username, accountIndex, txHashes) {
  ensureNativeCreditClaimsTable(db);
  const account = Number(accountIndex);
  const user = String(username || '').trim().toLowerCase();
  if (!user) throw new Error('Username is required for native credit idempotency');
  if (!Number.isInteger(account) || account < 0) throw new Error('Native credit account index is invalid');
  const hashes = normalizeHashes(txHashes);
  if (!hashes.length) return [];

  db.exec('BEGIN IMMEDIATE');
  try {
    const insert = db.prepare(
      'INSERT OR IGNORE INTO native_credit_claims (account_index, tx_hash, username, claimed_at) VALUES (?, ?, ?, ?)'
    );
    const claimed = [];
    const timestamp = new Date().toISOString();
    for (const hash of hashes) {
      if (Number(insert.run(account, hash, user, timestamp).changes) > 0) claimed.push(hash);
    }
    db.exec('COMMIT');
    return claimed;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function releaseNativeCreditTransactions(db, accountIndex, txHashes) {
  ensureNativeCreditClaimsTable(db);
  const account = Number(accountIndex);
  if (!Number.isInteger(account) || account < 0) throw new Error('Native credit account index is invalid');
  const hashes = normalizeHashes(txHashes);
  if (!hashes.length) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    const remove = db.prepare(
      'DELETE FROM native_credit_claims WHERE account_index = ? AND tx_hash = ?'
    );
    for (const hash of hashes) remove.run(account, hash);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
