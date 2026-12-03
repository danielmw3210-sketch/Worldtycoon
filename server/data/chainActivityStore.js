import { randomUUID } from 'node:crypto';

const TRANSACTION_STATUSES = new Set(['pending', 'confirmed', 'credited', 'failed']);

function requireDatabase(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new Error('Chain activity storage requires SQLite');
  }
}

function normalizeAtomic(value, { allowNegative = false } = {}) {
  const raw = typeof value === 'bigint' ? value.toString() : String(value ?? '');
  const pattern = allowNegative ? /^-?\d+$/ : /^\d+$/;
  if (!pattern.test(raw)) throw new Error('Atomic amount must be an integer string');
  return BigInt(raw).toString();
}

export function numToAtomic(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) throw new Error('NUM amount is invalid');
  const negative = amount < 0;
  const [whole, fraction = ''] = Math.abs(amount).toFixed(12).split('.');
  const atomic = BigInt(whole) * 1_000_000_000_000n + BigInt(fraction);
  return `${negative && atomic !== 0n ? '-' : ''}${atomic}`;
}

function normalizeTimestamp(value) {
  if (typeof value === 'number') return new Date(value * 1000).toISOString();
  const parsed = new Date(value || Date.now());
  if (Number.isNaN(parsed.getTime())) throw new Error('Activity timestamp is invalid');
  return parsed.toISOString();
}

export class ChainActivityStore {
  constructor(db) {
    this.db = db || null;
    if (!this.db) return;
    requireDatabase(this.db);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chain_blocks (
        height INTEGER PRIMARY KEY,
        block_hash TEXT NOT NULL,
        timestamp INTEGER,
        difficulty TEXT,
        miner_tag TEXT,
        reward_atomic TEXT NOT NULL,
        scanned_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chain_transactions (
        txid TEXT PRIMARY KEY,
        direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
        subaddr_index INTEGER,
        from_address TEXT,
        to_address TEXT,
        user_id TEXT,
        amount_atomic TEXT NOT NULL,
        confirmations INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'credited', 'failed')),
        block_height INTEGER,
        created_at TEXT NOT NULL,
        credited_at TEXT
      );
      CREATE TABLE IF NOT EXISTS ledger_entries (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        delta_atomic TEXT NOT NULL,
        reason TEXT NOT NULL,
        ref_txid TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (reason, ref_txid)
      );
      CREATE INDEX IF NOT EXISTS chain_transactions_user_time
        ON chain_transactions(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS chain_transactions_status_direction
        ON chain_transactions(status, direction);
      CREATE INDEX IF NOT EXISTS ledger_entries_user_time
        ON ledger_entries(user_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS chain_activity_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS atomic_swaps (
        swap_id TEXT PRIMARY KEY,
        nonce TEXT NOT NULL UNIQUE,
        swap_type TEXT NOT NULL,
        asset_key TEXT NOT NULL,
        seller TEXT NOT NULL,
        buyer TEXT,
        amount_atomic TEXT,
        state TEXT NOT NULL CHECK (state IN ('pending', 'locked', 'completed', 'expired', 'refunded')),
        expires_at TEXT,
        job_id TEXT UNIQUE,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS atomic_swaps_active_asset
        ON atomic_swaps(asset_key) WHERE state IN ('pending', 'locked');
      CREATE TABLE IF NOT EXISTS atomic_swap_nonces (
        nonce TEXT PRIMARY KEY,
        swap_id TEXT NOT NULL,
        job_id TEXT UNIQUE,
        operation TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS atomic_swap_settlements (
        job_id TEXT NOT NULL,
        phase TEXT NOT NULL CHECK (phase IN ('confirmed', 'reverted')),
        swap_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(job_id, phase)
      );
    `);
    const nonceColumns = this.db.prepare('PRAGMA table_info(atomic_swap_nonces)').all();
    if (!nonceColumns.some(column => column.name === 'payload_json')) {
      this.db.exec("ALTER TABLE atomic_swap_nonces ADD COLUMN payload_json TEXT NOT NULL DEFAULT '{}'");
    }
  }

  createAtomicSwap({ swapId, nonce, swapType, assetKey, seller, buyer = null, amountAtomic = null, expiresAt = null, payload = {} }) {
    requireDatabase(this.db);
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO atomic_swaps
       (swap_id, nonce, swap_type, asset_key, seller, buyer, amount_atomic, state,
        expires_at, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`
    ).run(
      String(swapId),
      String(nonce),
      String(swapType),
      String(assetKey),
      String(seller).toLowerCase(),
      buyer ? String(buyer).toLowerCase() : null,
      amountAtomic == null ? null : normalizeAtomic(amountAtomic),
      expiresAt ? normalizeTimestamp(expiresAt) : null,
      JSON.stringify(payload),
      now,
      now
    );
    this.recordSwapNonce({ nonce, swapId, operation: 'create' });
    return this.transitionAtomicSwap(swapId, 'pending', 'locked');
  }

  transitionAtomicSwap(swapId, expectedState, nextState, {
    buyer = undefined,
    amountAtomic = undefined,
    jobId = undefined,
    payload = undefined
  } = {}) {
    requireDatabase(this.db);
    const allowed = {
      pending: new Set(['locked', 'expired', 'refunded']),
      locked: new Set(['completed', 'expired', 'refunded']),
      completed: new Set(),
      expired: new Set(),
      refunded: new Set()
    };
    if (!allowed[expectedState]?.has(nextState)) {
      throw new Error(`Invalid atomic swap transition: ${expectedState} -> ${nextState}`);
    }
    const current = this.db.prepare('SELECT payload_json FROM atomic_swaps WHERE swap_id = ? AND state = ?')
      .get(String(swapId), expectedState);
    if (!current) throw new Error(`Atomic swap ${swapId} is not in ${expectedState} state`);
    const updates = {
      buyer: buyer === undefined ? null : String(buyer).toLowerCase(),
      amount: amountAtomic === undefined ? null : normalizeAtomic(amountAtomic),
      job: jobId === undefined ? null : String(jobId),
      payload: payload === undefined ? current.payload_json : JSON.stringify(payload),
      now: new Date().toISOString()
    };
    const result = this.db.prepare(
      `UPDATE atomic_swaps SET
         state = ?,
         buyer = CASE WHEN ? = 1 THEN buyer ELSE ? END,
         amount_atomic = CASE WHEN ? = 1 THEN amount_atomic ELSE ? END,
         job_id = CASE WHEN ? = 1 THEN job_id ELSE ? END,
         payload_json = ?,
         updated_at = ?
       WHERE swap_id = ? AND state = ?`
    ).run(
      nextState,
      buyer === undefined ? 1 : 0, updates.buyer,
      amountAtomic === undefined ? 1 : 0, updates.amount,
      jobId === undefined ? 1 : 0, updates.job,
      updates.payload,
      updates.now,
      String(swapId),
      expectedState
    );
    if (Number(result.changes) !== 1) throw new Error(`Atomic swap ${swapId} changed concurrently`);
    return this.getAtomicSwap(swapId);
  }

  confirmAtomicSwapBid(swapId, { buyer, amountAtomic, jobId }) {
    requireDatabase(this.db);
    const result = this.db.prepare(
      `UPDATE atomic_swaps SET buyer = ?, amount_atomic = ?, job_id = ?, updated_at = ?
       WHERE swap_id = ? AND state = 'locked'`
    ).run(
      String(buyer).toLowerCase(),
      normalizeAtomic(amountAtomic),
      String(jobId),
      new Date().toISOString(),
      String(swapId)
    );
    if (Number(result.changes) !== 1) throw new Error(`Atomic swap ${swapId} is not locked`);
  }

  clearAtomicSwapJob(swapId, jobId) {
    requireDatabase(this.db);
    this.db.prepare(
      `UPDATE atomic_swaps SET job_id = NULL, updated_at = ?
       WHERE swap_id = ? AND state = 'locked' AND job_id = ?`
    ).run(new Date().toISOString(), String(swapId), String(jobId));
  }

  hasAtomicSwapSettlement(jobId, phase) {
    requireDatabase(this.db);
    return Boolean(this.db.prepare(
      'SELECT 1 FROM atomic_swap_settlements WHERE job_id = ? AND phase = ?'
    ).get(String(jobId), String(phase)));
  }

  recordAtomicSwapSettlement({ jobId, phase, swapId }) {
    requireDatabase(this.db);
    this.db.prepare(
      `INSERT INTO atomic_swap_settlements(job_id, phase, swap_id, created_at)
       VALUES (?, ?, ?, ?)`
    ).run(String(jobId), String(phase), String(swapId || ''), new Date().toISOString());
  }

  recordSwapNonce({ nonce, swapId, jobId = null, operation, payload = {} }) {
    requireDatabase(this.db);
    this.db.prepare(
      `INSERT INTO atomic_swap_nonces(nonce, swap_id, job_id, operation, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      String(nonce),
      String(swapId),
      jobId ? String(jobId) : null,
      String(operation),
      JSON.stringify(payload),
      new Date().toISOString()
    );
  }

  updateLockedAtomicSwap(swapId, {
    nonce,
    operation,
    buyer,
    amountAtomic,
    jobId,
    payload,
    confirmBuyer = true
  }) {
    requireDatabase(this.db);
    this.recordSwapNonce({
      nonce,
      swapId,
      jobId,
      operation,
      payload: { buyer, amountAtomic, ...(payload || {}) }
    });
    const result = this.db.prepare(
      `UPDATE atomic_swaps SET
       buyer = CASE WHEN ? = 1 THEN ? ELSE buyer END,
       amount_atomic = CASE WHEN ? = 1 THEN ? ELSE amount_atomic END,
       job_id = ?,
       payload_json = ?, updated_at = ? WHERE swap_id = ? AND state = 'locked'`
    ).run(
      confirmBuyer ? 1 : 0,
      buyer ? String(buyer).toLowerCase() : null,
      confirmBuyer ? 1 : 0,
      amountAtomic == null ? null : normalizeAtomic(amountAtomic),
      String(jobId),
      JSON.stringify(payload || {}),
      new Date().toISOString(),
      String(swapId)
    );
    if (Number(result.changes) !== 1) throw new Error(`Atomic swap ${swapId} is not locked`);
    return this.getAtomicSwap(swapId);
  }

  getAtomicSwap(swapId) {
    requireDatabase(this.db);
    const row = this.db.prepare('SELECT * FROM atomic_swaps WHERE swap_id = ?').get(String(swapId));
    if (!row) return null;
    return {
      ...row,
      payload: JSON.parse(row.payload_json)
    };
  }

  getActiveAtomicSwapByAsset(assetKey) {
    requireDatabase(this.db);
    const row = this.db.prepare(
      `SELECT swap_id FROM atomic_swaps
       WHERE asset_key = ? AND state IN ('pending', 'locked')`
    ).get(String(assetKey));
    return row ? this.getAtomicSwap(row.swap_id) : null;
  }

  listTransactionsForUser(username, limit = 50) {
    requireDatabase(this.db);
    const count = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 50)));
    return this.db.prepare(
      `SELECT txid, direction, amount_atomic, status, confirmations, created_at, credited_at
       FROM chain_transactions
       WHERE lower(user_id) = ? AND direction = 'in'
       ORDER BY created_at DESC LIMIT ?`
    ).all(String(username || '').trim().toLowerCase(), count);
  }

  listAtomicSwapsForUser(username, limit = 50) {
    requireDatabase(this.db);
    const count = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 50)));
    return this.db.prepare(
      `SELECT swap_id, swap_type, asset_key, seller, buyer, amount_atomic, state,
              expires_at, created_at, updated_at, payload_json
       FROM atomic_swaps
       WHERE lower(seller) = ? OR lower(buyer) = ?
       ORDER BY updated_at DESC LIMIT ?`
    ).all(String(username || '').trim().toLowerCase(), String(username || '').trim().toLowerCase(), count)
      .map(({ payload_json, ...row }) => ({
        ...row,
        payload: JSON.parse(payload_json)
      }));
  }

  getNextBlockHeight() {
    requireDatabase(this.db);
    const row = this.db.prepare(
      "SELECT value FROM chain_activity_state WHERE key = 'next_block_height'"
    ).get();
    return Math.max(0, Number(row?.value) || 0);
  }

  setNextBlockHeight(height) {
    requireDatabase(this.db);
    if (!Number.isInteger(height) || height < 0) throw new Error('Block height is invalid');
    this.db.prepare(
      `INSERT INTO chain_activity_state(key, value) VALUES('next_block_height', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(String(height));
  }

  upsertBlock({ height, blockHash, timestamp, difficulty, minerTag = null, rewardAtomic = '0' }) {
    requireDatabase(this.db);
    if (!Number.isInteger(Number(height)) || Number(height) < 0) throw new Error('Block height is invalid');
    if (!/^[a-f0-9]{64}$/i.test(String(blockHash || ''))) throw new Error('Block hash is invalid');
    this.db.prepare(
      `INSERT INTO chain_blocks
       (height, block_hash, timestamp, difficulty, miner_tag, reward_atomic, scanned_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(height) DO UPDATE SET
         block_hash = excluded.block_hash,
         timestamp = excluded.timestamp,
         difficulty = excluded.difficulty,
         miner_tag = excluded.miner_tag,
         reward_atomic = excluded.reward_atomic,
         scanned_at = excluded.scanned_at`
    ).run(
      Number(height),
      String(blockHash).toLowerCase(),
      Number.isFinite(Number(timestamp)) ? Number(timestamp) : null,
      difficulty == null ? null : String(difficulty),
      minerTag ? String(minerTag).slice(0, 120) : null,
      normalizeAtomic(rewardAtomic),
      new Date().toISOString()
    );
  }

  upsertTransaction(transaction) {
    requireDatabase(this.db);
    const txid = String(transaction?.txid || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(txid)) throw new Error('Transaction ID is invalid');
    if (!['in', 'out'].includes(transaction.direction)) throw new Error('Transaction direction is invalid');
    if (!TRANSACTION_STATUSES.has(transaction.status)) throw new Error('Transaction status is invalid');
    const confirmations = Math.max(0, Math.trunc(Number(transaction.confirmations) || 0));
    const subaddrIndex = Number.isInteger(Number(transaction.subaddrIndex))
      ? Number(transaction.subaddrIndex)
      : null;
    this.db.prepare(
      `INSERT INTO chain_transactions
       (txid, direction, subaddr_index, from_address, to_address, user_id,
        amount_atomic, confirmations, status, block_height, created_at, credited_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(txid) DO UPDATE SET
         direction = excluded.direction,
         subaddr_index = excluded.subaddr_index,
         from_address = COALESCE(excluded.from_address, chain_transactions.from_address),
         to_address = COALESCE(excluded.to_address, chain_transactions.to_address),
         user_id = COALESCE(excluded.user_id, chain_transactions.user_id),
         amount_atomic = excluded.amount_atomic,
         confirmations = MAX(chain_transactions.confirmations, excluded.confirmations),
         status = CASE
           WHEN chain_transactions.status = 'credited' THEN 'credited'
           WHEN chain_transactions.status = 'failed' THEN 'failed'
           WHEN excluded.status = 'credited' THEN 'credited'
           WHEN excluded.status = 'failed' THEN 'failed'
           WHEN excluded.status = 'confirmed' THEN 'confirmed'
           ELSE chain_transactions.status
         END,
         block_height = COALESCE(excluded.block_height, chain_transactions.block_height),
         created_at = MIN(chain_transactions.created_at, excluded.created_at)`
    ).run(
      txid,
      transaction.direction,
      subaddrIndex,
      transaction.fromAddress || null,
      transaction.toAddress || null,
      transaction.userId || null,
      normalizeAtomic(transaction.amountAtomic),
      confirmations,
      transaction.status,
      Number.isInteger(Number(transaction.blockHeight)) ? Number(transaction.blockHeight) : null,
      normalizeTimestamp(transaction.createdAt)
    );
  }

  hasLedgerEntry(reason, refTxid) {
    requireDatabase(this.db);
    return Boolean(this.db.prepare(
      'SELECT 1 FROM ledger_entries WHERE reason = ? AND ref_txid = ?'
    ).get(String(reason), String(refTxid)));
  }

  insertLedgerEntry({ userId, deltaAtomic, reason, refTxid }) {
    requireDatabase(this.db);
    const user = String(userId || '').trim().toLowerCase();
    const entryReason = String(reason || '').trim();
    const reference = String(refTxid || '').trim().toLowerCase();
    if (!user || !entryReason || !reference) throw new Error('Ledger entry identity is incomplete');
    const result = this.db.prepare(
      `INSERT OR IGNORE INTO ledger_entries
       (id, user_id, delta_atomic, reason, ref_txid, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(randomUUID(), user, normalizeAtomic(deltaAtomic, { allowNegative: true }), entryReason, reference, new Date().toISOString());
    return Number(result.changes) > 0;
  }

  markTransactionsCredited(txids, userId = null) {
    requireDatabase(this.db);
    const ids = [...new Set((txids || []).map(txid => String(txid || '').trim().toLowerCase()))]
      .filter(txid => /^[a-f0-9]{64}$/.test(txid));
    if (!ids.length) return 0;
    const update = this.db.prepare(
      `UPDATE chain_transactions
       SET status = 'credited', credited_at = COALESCE(credited_at, ?)
       WHERE txid = ? AND status != 'failed' AND (? IS NULL OR user_id = ?)`
    );
    const timestamp = new Date().toISOString();
    let updated = 0;
    for (const txid of ids) {
      updated += Number(update.run(timestamp, txid, userId, userId).changes);
    }
    return updated;
  }

  getMinerActivity(limit = 20) {
    requireDatabase(this.db);
    const count = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 20)));
    const blocks = this.db.prepare(
      `SELECT height, block_hash AS hash, timestamp, difficulty, miner_tag AS minerTag, reward_atomic AS rewardAtomic
       FROM chain_blocks ORDER BY height DESC LIMIT ?`
    ).all(count);
    const minerSummary = this.db.prepare(
      `SELECT COALESCE(NULLIF(miner_tag, ''), 'external/unknown') AS minerTag,
              COUNT(*) AS blockCount, MAX(height) AS latestHeight
       FROM chain_blocks GROUP BY COALESCE(NULLIF(miner_tag, ''), 'external/unknown')
       ORDER BY latestHeight DESC LIMIT ?`
    ).all(count);
    const transactionCounts = this.db.prepare(
      `SELECT direction, status, COUNT(*) AS count
       FROM chain_transactions GROUP BY direction, status`
    ).all();
    const totals = {
      incomingConfirmed: 0,
      incomingCredited: 0,
      outgoingConfirmed: 0,
      outgoingCredited: 0
    };
    for (const row of transactionCounts) {
      if (row.direction === 'in' && ['confirmed', 'credited'].includes(row.status)) {
        totals.incomingConfirmed += Number(row.count);
      }
      if (row.direction === 'in' && row.status === 'credited') totals.incomingCredited += Number(row.count);
      if (row.direction === 'out' && ['confirmed', 'credited'].includes(row.status)) {
        totals.outgoingConfirmed += Number(row.count);
      }
      if (row.direction === 'out' && row.status === 'credited') totals.outgoingCredited += Number(row.count);
    }
    const minerCounts = this.db.prepare(
      `SELECT
         SUM(CASE WHEN miner_tag LIKE '@%' THEN 1 ELSE 0 END) AS registered,
         SUM(CASE WHEN miner_tag IS NULL OR miner_tag NOT LIKE '@%' THEN 1 ELSE 0 END) AS external
       FROM chain_blocks`
    ).get();
    return {
      blocks,
      miners: minerSummary,
      minerCounts: {
        registered: Number(minerCounts?.registered) || 0,
        externalOrUnknown: Number(minerCounts?.external) || 0
      },
      transactions: totals,
      asOf: new Date().toISOString()
    };
  }
}
