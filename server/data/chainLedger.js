import { mintQueue } from '../numista/mintQueue.js';
import { CURRENCY_ASSET_TYPE, toUnits } from '../data/deedRegistry.js';
/**
 * Chain ledger
 * ─────────────────────────────────────────────────────────────────────────────
 * The chain is the source of truth for balances; this ledger is the game-side
 * index and mirror:
 *
 *   chainSettled – confirmed on-chain NUM asset balance (minus locked spends)
 *   pending      – incoming mints waiting for confirmations
 *   locked       – outgoing spends reserved by an in-flight job
 *
 * Only confirmed chain balances are spendable. Pending and locked movements
 * remain separate until their chain jobs confirm or revert.
 */

import fs from 'fs';
import path from 'path';
import { CONFIG } from '../config.js';
import { dataPath } from './dataPaths.js';
import { NUM_ASSET_ID, fromUnits, normalizeNum } from '../data/deedRegistry.js';
import { userManager } from '../data/users.js';
import { numToAtomic } from './chainActivityStore.js';

function round(n, places = 6) {
  return +(Number(n) || 0).toFixed(places);
}

class ChainLedger {
  constructor({ adapter = null, file } = {}) {
    this.adapter = adapter;
    this.database = null;
    this.inDatabaseTransaction = false;
    this.file = file || process.env.NUMISTA_LEDGER_FILE || dataPath('ledgerState.json');
    this.state = {
      bootstrapped: false,
      balances: {},
      peggedBalances: {},
      bridgeTransactions: {},
      usernames: {},
      nativeDepositTxs: {},
      txs: []
    };
    this.load();
  }

  configure({ adapter, database }) {
    if (adapter) this.adapter = adapter;
    if (database && database !== this.database) this.attachDatabase(database);
  }

  /* ---- persistence ---- */

  attachDatabase(database) {
    this.database = database;
    database.exec('PRAGMA busy_timeout = 5000');
    database.exec(`CREATE TABLE IF NOT EXISTS chain_balances (
      username TEXT PRIMARY KEY,
      chain_settled REAL NOT NULL,
      pending REAL NOT NULL,
      locked REAL NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pegged_balances (
      username TEXT PRIMARY KEY,
      silver_units INTEGER NOT NULL DEFAULT 0,
      gold_units INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crown_bridge_transactions (
      job_id TEXT PRIMARY KEY,
      serial TEXT NOT NULL,
      username TEXT NOT NULL,
      asset TEXT NOT NULL CHECK (asset IN ('sNUM', 'gNUM')),
      amount_units INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('reserved', 'completed', 'refunded', 'credited')),
      updated_at TEXT NOT NULL
    )`);
    const rows = database.prepare('SELECT username, chain_settled FROM chain_balances').all();
    if (!rows.length) {
      const insert = database.prepare(
        'INSERT OR IGNORE INTO chain_balances (username, chain_settled, pending, locked, updated_at) VALUES (?, ?, ?, ?, ?)'
      );
      const timestamp = new Date().toISOString();
      for (const [username, balance] of Object.entries(this.state.balances)) {
        insert.run(username, Number(balance.chainSettled) || 0, 0, 0, timestamp);
      }
    } else {
      const insert = database.prepare(
        'INSERT OR IGNORE INTO chain_balances (username, chain_settled, pending, locked, updated_at) VALUES (?, ?, 0, 0, ?)'
      );
      const timestamp = new Date().toISOString();
      for (const [username, balance] of Object.entries(this.state.balances)) {
        insert.run(username, Number(balance.chainSettled) || 0, timestamp);
      }
      database.exec('UPDATE chain_balances SET pending = 0, locked = 0');
      const persistedRows = database.prepare('SELECT username, chain_settled FROM chain_balances').all();
      for (const row of persistedRows) {
        this.state.balances[row.username] = {
          chainSettled: normalizeNum(Number(row.chain_settled) || 0),
          pending: 0,
          locked: 0
        };
      }
    }
    const peggedRows = database.prepare('SELECT username, silver_units, gold_units FROM pegged_balances').all();
    for (const row of peggedRows) {
      this.state.peggedBalances[row.username] = {
        sNUM: Number(row.silver_units) / 1000,
        gNUM: Number(row.gold_units) / 1000
      };
      userManager.setPeggedBalances(row.username, this.state.peggedBalances[row.username]);
    }
    this.state.bridgeTransactions = {};
    for (const row of database.prepare('SELECT * FROM crown_bridge_transactions').all()) {
      this.state.bridgeTransactions[row.job_id] = {
        jobId: row.job_id,
        serial: row.serial,
        username: row.username,
        asset: row.asset,
        amount: Number(row.amount_units) / 1000,
        state: row.state,
        updatedAt: row.updated_at
      };
    }
  }

  reloadBalancesFromDatabase() {
    if (!this.database) return;
    const rows = this.database.prepare(
      'SELECT username, chain_settled, pending, locked FROM chain_balances'
    ).all();
    for (const row of rows) {
      this.state.balances[row.username] = {
        chainSettled: normalizeNum(Number(row.chain_settled) || 0),
        pending: normalizeNum(Number(row.pending) || 0),
        locked: normalizeNum(Number(row.locked) || 0)
      };
    }
  }

  withDatabaseTransaction(callback) {
    if (!this.database) throw new Error('Durable wallet transfers require the SQLite database');
    const before = structuredClone(this.state);
    this.database.exec('BEGIN IMMEDIATE');
    this.inDatabaseTransaction = true;
    try {
      this.reloadBalancesFromDatabase();
      const result = callback();
      this.database.exec('COMMIT');
      this.inDatabaseTransaction = false;
      this.saveToFile();
      for (const username of Object.keys(this.state.balances)) this.syncWallet(username);
      return result;
    } catch (error) {
      this.database.exec('ROLLBACK');
      this.state = before;
      this.inDatabaseTransaction = false;
      for (const username of Object.keys(this.state.balances)) this.syncWallet(username);
      throw error;
    }
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) return;
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const balances = raw.balances || {};
      Object.values(balances).forEach(balance => {
        balance.chainSettled = normalizeNum(Number(balance.chainSettled) || 0);
        balance.pending = normalizeNum(Number(balance.pending) || 0);
        balance.locked = 0; balance.pending = 0;
        delete balance.localDelta;
      });
      this.state = {
        bootstrapped: !!raw.bootstrapped,
        balances,
        peggedBalances: raw.peggedBalances && typeof raw.peggedBalances === 'object' ? raw.peggedBalances : {},
        bridgeTransactions: raw.bridgeTransactions && typeof raw.bridgeTransactions === 'object' ? raw.bridgeTransactions : {},
        usernames: raw.usernames || {},
        nativeDepositTxs: raw.nativeDepositTxs || {},
        lastTreasuryHeight: Number(raw.lastTreasuryHeight) || 0,
        txs: Array.isArray(raw.txs) ? raw.txs : []
      };
      for (const [username, balance] of Object.entries(this.state.peggedBalances)) {
        balance.sNUM = Math.max(0, Math.round(Number(balance.sNUM) * 1000) / 1000);
        balance.gNUM = Math.max(0, Math.round(Number(balance.gNUM) * 1000) / 1000);
        userManager.setPeggedBalances(username, balance);
      }
    } catch (err) {
      console.warn('[ledger] Could not load ledger:', err.message);
    }
  }

  save() {
    try {
      this.state.peggedBalances ||= {};
      if (this.database) {
        const put = this.database.prepare(
          `INSERT INTO chain_balances (username, chain_settled, pending, locked, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(username) DO UPDATE SET
             chain_settled = excluded.chain_settled,
             pending = excluded.pending,
             locked = excluded.locked,
             updated_at = excluded.updated_at`
        );
        const timestamp = new Date().toISOString();
        for (const [username, balance] of Object.entries(this.state.balances)) {
          put.run(username, balance.chainSettled, balance.pending, balance.locked, timestamp);
        }
        const putPegged = this.database.prepare(
          `INSERT INTO pegged_balances (username, silver_units, gold_units, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(username) DO UPDATE SET
             silver_units = excluded.silver_units,
             gold_units = excluded.gold_units,
             updated_at = excluded.updated_at`
        );
        for (const [username, balance] of Object.entries(this.state.peggedBalances)) {
          putPegged.run(username, Math.round(balance.sNUM * 1000), Math.round(balance.gNUM * 1000), timestamp);
        }
      }
      if (this.inDatabaseTransaction) return;
      this.saveToFile();
    } catch (err) {
      if (this.inDatabaseTransaction) throw err;
      console.warn('[ledger] Could not save ledger:', err.message);
    }
  }

  saveToFile() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({
        savedAt: new Date().toISOString(),
        ...this.state
      }), 'utf8');
      return true;
    } catch (err) {
      console.warn('[ledger] Could not save ledger:', err.message);
      return false;
    }
  }

  /* ---- accounts ---- */

  ensure(username) {
    const key = String(username || '').trim().toLowerCase();
    if (!key) throw new Error('Username is required');
    if (!this.state.balances[key]) {
      this.state.balances[key] = {
        chainSettled: 0,
        pending: 0,
        locked: 0
      };
    }
    return this.state.balances[key];
  }

  getBalance(username) {
    const rec = this.ensure(username);
    const settled = round(Math.max(0, rec.chainSettled));
    return {
      username: String(username).toLowerCase(),
      settled,
      pending: round(rec.pending),
      locked: round(rec.locked),
      available: settled,
      total: round(settled + rec.pending)
    };
  }

  getPeggedBalance(username) {
    const key = String(username || '').trim().toLowerCase();
    const balance = this.state.peggedBalances[key] || { sNUM: 0, gNUM: 0 };
    return { sNUM: Number(balance.sNUM) || 0, gNUM: Number(balance.gNUM) || 0 };
  }

  getPeggedSupply() {
    return Object.values(this.state.peggedBalances).reduce((total, balance) => ({
      sNUM: total.sNUM + (Number(balance.sNUM) || 0),
      gNUM: total.gNUM + (Number(balance.gNUM) || 0)
    }), { sNUM: 0, gNUM: 0 });
  }

  creditPegged(username, asset, amount) {
    return this._movePegged(username, asset, amount, 1);
  }

  debitPegged(username, asset, amount) {
    return this._movePegged(username, asset, amount, -1);
  }

  transferPegged(from, to, asset, amount) {
    const sender = String(from || '').trim().toLowerCase();
    const recipient = String(to || '').trim().toLowerCase();
    if (!sender || !recipient || sender === recipient) throw new Error('Choose a different valid recipient');
    const value = this._validatePegged(asset, amount);
    const senderBalance = this.state.peggedBalances[sender] || { sNUM: 0, gNUM: 0 };
    if (Number(senderBalance[asset]) < value) throw new Error(`Insufficient ${asset} balance`);
    const before = structuredClone(this.state.peggedBalances);
    this.state.peggedBalances[sender] = { ...senderBalance, [asset]: Math.round((senderBalance[asset] - value) * 1000) / 1000 };
    const recipientBalance = this.state.peggedBalances[recipient] || { sNUM: 0, gNUM: 0 };
    this.state.peggedBalances[recipient] = { ...recipientBalance, [asset]: Math.round(((Number(recipientBalance[asset]) || 0) + value) * 1000) / 1000 };
    try {
      this._savePegged([sender, recipient]);
    } catch (err) {
      this.state.peggedBalances = before;
      throw err;
    }
    return { from: sender, to: recipient, asset, amount: value };
  }

  _validatePegged(asset, amount) {
    if (!['sNUM', 'gNUM'].includes(asset)) throw new Error('Asset must be sNUM or gNUM');
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0 || Math.abs(value * 1000 - Math.round(value * 1000)) > 1e-8) {
      throw new Error('Amount must be positive and use at most three decimal places');
    }
    return Math.round(value * 1000) / 1000;
  }

  _movePegged(username, asset, amount, direction) {
    const key = String(username || '').trim().toLowerCase();
    if (!key) throw new Error('Username is required');
    const value = this._validatePegged(asset, amount);
    const balance = this.state.peggedBalances[key] || { sNUM: 0, gNUM: 0 };
    const next = Math.round(((Number(balance[asset]) || 0) + direction * value) * 1000) / 1000;
    if (next < 0) throw new Error(`Insufficient ${asset} balance`);
    const before = this.state.peggedBalances[key];
    this.state.peggedBalances[key] = { ...balance, [asset]: next };
    try {
      this._savePegged([key]);
    } catch (err) {
      if (before) this.state.peggedBalances[key] = before;
      else delete this.state.peggedBalances[key];
      throw err;
    }
    return this.getPeggedBalance(key);
  }

  _savePegged(usernames) {
    if (this.database) {
      this.database.exec('BEGIN IMMEDIATE');
      try {
        const put = this.database.prepare(
          `INSERT INTO pegged_balances (username, silver_units, gold_units, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(username) DO UPDATE SET
             silver_units = excluded.silver_units,
             gold_units = excluded.gold_units,
             updated_at = excluded.updated_at`
        );
        const updatedAt = new Date().toISOString();
        for (const username of usernames) {
          const balance = this.state.peggedBalances[username] || { sNUM: 0, gNUM: 0 };
          put.run(username, Math.round(balance.sNUM * 1000), Math.round(balance.gNUM * 1000), updatedAt);
        }
        this.database.exec('COMMIT');
      } catch (err) {
        this.database.exec('ROLLBACK');
        throw err;
      }
    }
    this.saveToFile();
    for (const username of usernames) {
      userManager.setPeggedBalances(username, this.state.peggedBalances[username] || { sNUM: 0, gNUM: 0 });
    }
  }

  getCrownBridgeTransaction(jobId) {
    const id = String(jobId || '');
    if (!id) return null;
    if (this.database) {
      const row = this.database.prepare('SELECT * FROM crown_bridge_transactions WHERE job_id = ?').get(id);
      if (!row) return null;
      return {
        jobId: row.job_id,
        serial: row.serial,
        username: row.username,
        asset: row.asset,
        amount: Number(row.amount_units) / 1000,
        state: row.state,
        updatedAt: row.updated_at
      };
    }
    return this.state.bridgeTransactions?.[id] || null;
  }

  _applyCrownBridgeTransaction({ jobId, serial, username, asset, amount, nextState, balanceDelta }) {
    const id = String(jobId || '');
    const key = String(username || '').trim().toLowerCase();
    const value = this._validatePegged(asset, amount);
    if (!id || !serial || !key) throw new Error('Invalid Crown Coin bridge transaction');
    const amountUnits = Math.round(value * 1000);
    const now = new Date().toISOString();
    let result;
    let updatedPeggedBalance = null;

    if (this.database) {
      this.database.exec('BEGIN IMMEDIATE');
      try {
        const existing = this.database.prepare(
          'SELECT * FROM crown_bridge_transactions WHERE job_id = ?'
        ).get(id);
        if (existing) {
          result = {
            jobId: existing.job_id,
            serial: existing.serial,
            username: existing.username,
            asset: existing.asset,
            amount: Number(existing.amount_units) / 1000,
            state: existing.state,
            updatedAt: existing.updated_at
          };
          if (existing.serial !== serial || existing.username !== key || existing.asset !== asset ||
              Number(existing.amount_units) !== amountUnits) {
            throw new Error('Crown Coin bridge job does not match its persisted transaction');
          }
          if (existing.state === nextState) {
            this.database.exec('COMMIT');
            return result;
          }
          if (['completed', 'refunded', 'credited'].includes(existing.state)) {
            throw new Error(`Crown Coin bridge transaction is already ${existing.state}`);
          }
          if (existing.state !== 'reserved' || nextState === 'reserved' || nextState === 'credited') {
            throw new Error(`Invalid Crown Coin bridge transition from ${existing.state} to ${nextState}`);
          }
        } else if (nextState !== 'reserved' && nextState !== 'credited' &&
            !(balanceDelta === 0 && ['completed', 'refunded'].includes(nextState))) {
          throw new Error('Crown Coin bridge reservation was not found');
        }

        if (balanceDelta) {
          const row = this.database.prepare(
            'SELECT silver_units, gold_units FROM pegged_balances WHERE username = ?'
          ).get(key);
          const currentUnits = Number(row?.[asset === 'sNUM' ? 'silver_units' : 'gold_units']) || 0;
          const updatedUnits = currentUnits + balanceDelta * amountUnits;
          if (updatedUnits < 0) throw new Error(`Insufficient ${asset} balance`);
          const silverUnits = asset === 'sNUM' ? updatedUnits : Number(row?.silver_units) || 0;
          const goldUnits = asset === 'gNUM' ? updatedUnits : Number(row?.gold_units) || 0;
          this.database.prepare(
            `INSERT INTO pegged_balances (username, silver_units, gold_units, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(username) DO UPDATE SET
               silver_units = excluded.silver_units,
               gold_units = excluded.gold_units,
               updated_at = excluded.updated_at`
          ).run(key, silverUnits, goldUnits, now);
          updatedPeggedBalance = { sNUM: silverUnits / 1000, gNUM: goldUnits / 1000 };
        }

        if (!existing) {
          this.database.prepare(
            `INSERT INTO crown_bridge_transactions
             (job_id, serial, username, asset, amount_units, state, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).run(id, serial, key, asset, amountUnits, nextState, now);
        } else {
          this.database.prepare(
            'UPDATE crown_bridge_transactions SET state = ?, updated_at = ? WHERE job_id = ?'
          ).run(nextState, now, id);
        }
        this.database.exec('COMMIT');
        result = { jobId: id, serial, username: key, asset, amount: value, state: nextState, updatedAt: now };
      } catch (error) {
        this.database.exec('ROLLBACK');
        throw error;
      }
    } else {
      const transactions = this.state.bridgeTransactions || (this.state.bridgeTransactions = {});
      const existing = transactions[id];
      if (existing) {
        if (existing.serial !== serial || existing.username !== key || existing.asset !== asset ||
            Number(existing.amount) !== value) {
          throw new Error('Crown Coin bridge job does not match its persisted transaction');
        }
        if (existing.state === nextState) return existing;
        if (['completed', 'refunded', 'credited'].includes(existing.state)) {
          throw new Error(`Crown Coin bridge transaction is already ${existing.state}`);
        }
        if (existing.state !== 'reserved' || nextState === 'reserved' || nextState === 'credited') {
          throw new Error(`Invalid Crown Coin bridge transition from ${existing.state} to ${nextState}`);
        }
      } else if (!['reserved', 'credited'].includes(nextState) &&
          !(balanceDelta === 0 && ['completed', 'refunded'].includes(nextState))) {
        throw new Error('Crown Coin bridge reservation was not found');
      }
      const previousBalance = structuredClone(this.state.peggedBalances[key]);
      const previousTransaction = existing ? { ...existing } : null;
      const balance = this.state.peggedBalances[key] || { sNUM: 0, gNUM: 0 };
      const updated = Math.round(((Number(balance[asset]) || 0) + balanceDelta * value) * 1000) / 1000;
      if (updated < 0) throw new Error(`Insufficient ${asset} balance`);
      this.state.peggedBalances[key] = { ...balance, [asset]: updated };
      result = { jobId: id, serial, username: key, asset, amount: value, state: nextState, updatedAt: now };
      transactions[id] = result;
      if (!this.saveToFile()) {
        if (previousBalance) this.state.peggedBalances[key] = previousBalance;
        else delete this.state.peggedBalances[key];
        if (previousTransaction) transactions[id] = previousTransaction;
        else delete transactions[id];
        throw new Error('Could not persist Crown Coin bridge transaction');
      }
    }

    if (this.database) {
      if (updatedPeggedBalance) this.state.peggedBalances[key] = updatedPeggedBalance;
      (this.state.bridgeTransactions ||= {})[id] = result;
      this.saveToFile();
    }
    userManager.setPeggedBalances(key, this.state.peggedBalances[key] || { sNUM: 0, gNUM: 0 });
    return result;
  }

  reserveCrownCoinWithdrawal(jobId, serial, username, asset, amount) {
    return this._applyCrownBridgeTransaction({
      jobId, serial, username, asset, amount, nextState: 'reserved', balanceDelta: -1
    });
  }

  creditCrownCoinMelt(jobId, serial, username, asset, amount) {
    return this._applyCrownBridgeTransaction({
      jobId, serial, username, asset, amount, nextState: 'credited', balanceDelta: 1
    });
  }

  completeCrownCoinWithdrawal(jobId, serial, username, asset, amount) {
    return this._applyCrownBridgeTransaction({
      jobId, serial, username, asset, amount, nextState: 'completed', balanceDelta: 0
    });
  }

  refundCrownCoinWithdrawal(jobId, serial, username, asset, amount) {
    return this._applyCrownBridgeTransaction({
      jobId, serial, username, asset, amount, nextState: 'refunded', balanceDelta: 1
    });
  }

  adoptPreDebitedCrownCoinWithdrawal(jobId, serial, username, asset, amount, state = 'reserved') {
    return this._applyCrownBridgeTransaction({
      jobId, serial, username, asset, amount, nextState: state, balanceDelta: 0
    });
  }

  adoptPreCreditedCrownCoinMelt(jobId, serial, username, asset, amount) {
    return this._applyCrownBridgeTransaction({
      jobId, serial, username, asset, amount, nextState: 'credited', balanceDelta: 0
    });
  }

  /* ---- chain-backed movements ---- */

  lock(username, amount) {
    const rec = this.ensure(username);
    const requested = normalizeNum(Number(amount));
    if (!(requested > 0)) throw new Error('Amount to lock must be greater than zero');
    if (rec.chainSettled < requested) throw new Error('Insufficient available NUM balance');
    const value = requested;
    rec.chainSettled = round(rec.chainSettled - value);
    rec.locked = round(rec.locked + value);
    this.syncWallet(username);
    this.save();
    return value;
  }

  restoreLock(username, amount) {
    const rec = this.ensure(username);
    const value = round(Number(amount) || 0);
    if (value <= 0) return 0;
    rec.locked = round(rec.locked + value);
    this.syncWallet(username);
    this.save();
    return value;
  }

  /** A locked spend was confirmed on-chain: the funds are gone. */
  settleSpend(username, amount) {
    const rec = this.ensure(username);
    const value = normalizeNum(Math.min(Number(amount) || 0, rec.locked));
    rec.locked = round(rec.locked - value);
    this.syncWallet(username);
    this.save();
    return value;
  }

  /** A locked spend failed: return the reservation to the spendable balance. */
  unlock(username, amount) {
    const rec = this.ensure(username);
    const value = normalizeNum(Math.min(Number(amount) || 0, rec.locked));
    rec.locked = round(rec.locked - value);
    rec.chainSettled = round(rec.chainSettled + value);
    this.syncWallet(username);
    this.save();
    return value;
  }

  addPending(username, amount) {
    const rec = this.ensure(username);
    rec.pending = round(rec.pending + normalizeNum(Number(amount) || 0));
    this.syncWallet(username);
    this.save();
  }

  settlePending(username, amount) {
    const rec = this.ensure(username);
    const value = normalizeNum(Math.min(Number(amount) || 0, rec.pending));
    rec.pending = round(rec.pending - value);
    rec.chainSettled = round(rec.chainSettled + value);
    this.syncWallet(username);
    this.save();
    return value;
  }

  dropPending(username, amount) {
    const rec = this.ensure(username);
    rec.pending = round(Math.max(0, rec.pending - normalizeNum(Number(amount) || 0)));
    this.syncWallet(username);
    this.save();
  }

  /** Credit a confirmed on-chain balance (e.g. recipient of a transfer). */
  receiveChain(username, amount) {
    const rec = this.ensure(username);
    rec.chainSettled = round(rec.chainSettled + normalizeNum(Number(amount) || 0));
    this.syncWallet(username);
    this.save();
  }

  /* ---- tx index ---- */

  _record({ username, amount = 0, type, description, txHash = null, height = null, status = 'local', jobId = null, plotId = null, assetId = null, direction = null }) {
    const tx = {
      id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      username: username ? String(username).toLowerCase() : null,
      amount: round(amount),
      type: type || (amount >= 0 ? 'credit' : 'debit'),
      direction: direction || (amount >= 0 ? 'in' : 'out'),
      description: description || '',
      txHash,
      height,
      status,
      jobId,
      plotId,
      assetId,
      timestamp: new Date().toISOString()
    };
    this.state.txs.unshift(tx);
    this.state.txs = this.state.txs.slice(0, 2000);
    if (tx.username) this.syncWallet(tx.username);
    return tx;
  }

  recordChainMove({
    username,
    amount,
    type,
    description,
    txHash,
    height,
    status = 'confirmed',
    jobId,
    plotId,
    assetId,
    direction
  }) {
    const tx = this._record({
      username,
      amount,
      type,
      description,
      txHash,
      height,
      status,
      jobId,
      plotId,
      assetId,
      direction
    });
    if (this.database && tx.username && tx.status === 'confirmed') {
      const refTxid = String(txHash || jobId || tx.id).toLowerCase();
      const reason = `chain_move:${tx.type}:${tx.username}`;
      this.database.prepare(
        `INSERT OR IGNORE INTO ledger_entries
         (id, user_id, delta_atomic, reason, ref_txid, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        tx.id,
        tx.username,
        numToAtomic(tx.amount),
        reason,
        refTxid,
        tx.timestamp
      );
    }
    this.save();
    return tx;
  }

  updateTransactionStatus(txHash, status, height = null) {
    let updated = false;
    for (const tx of this.state.txs) {
      if (tx.txHash !== txHash || tx.status !== 'pending') continue;
      tx.status = status;
      if (height != null) tx.height = height;
      if (tx.username) this.syncWallet(tx.username);
      updated = true;
    }
    if (updated) this.save();
    return updated;
  }

  hasNativeDepositTx(txHash) {
    return Boolean(this.state.nativeDepositTxs?.[String(txHash || '').toLowerCase()]);
  }

  markNativeDepositTxs(txHashes, jobId) {
    this.state.nativeDepositTxs ||= {};
    let changed = false;
    for (const value of txHashes || []) {
      const txHash = String(value || '').trim().toLowerCase();
      if (!txHash || this.hasNativeDepositTx(txHash)) continue;
      this.state.nativeDepositTxs[txHash] = { jobId, creditedAt: new Date().toISOString() };
      changed = true;
    }
    if (changed) this.save();
    return changed;
  }

  listFor(username, limit = 50) {
    const key = String(username || '').toLowerCase();
    return this.state.txs.filter(t => t.username === key).slice(0, limit);
  }

  adminSummary() {
    const balances = Object.values(this.state.balances || {});
    const totalInGame = balances.reduce((sum, balance) =>
      sum + Math.max(0, Number(balance.chainSettled) || 0), 0);
    const minedInGame = (this.state.txs || [])
      .filter(tx => tx.type === 'mining' && tx.status !== 'reverted')
      .reduce((sum, tx) => sum + Math.max(0, Number(tx.amount) || 0), 0);
    return {
      totalInGame,
      minedInGame,
      accountCount: balances.length,
      transactionCount: (this.state.txs || []).length
    };
  }

  /* ---- username registry ---- */

  getUsernameRecord(username) {
    return this.state.usernames[String(username || '').toLowerCase()] || null;
  }

  markUsernameRegistered(username, { key = null, jobId = null } = {}) {
    const clean = String(username || '').toLowerCase();
    this.state.usernames[clean] = {
      username: clean,
      key,
      jobId,
      registeredAt: new Date().toISOString()
    };
    this.save();
    return this.state.usernames[clean];
  }

  /* ---- mirroring & reconciliation ---- */

  syncWallet(username) {
    const user = userManager.getUser(username);
    if (!user) return;
    const balance = this.getBalance(username);
    user.wallet.balance = balance.available;
    user.wallet.unlockedBalance = balance.available;
    user.wallet.pendingBalance = balance.pending;
    user.wallet.lockedBalance = balance.locked;
    user.wallet.transfers = this.listFor(balance.username, 50).map(t => ({
      id: t.id,
      amount: t.amount,
      type: t.type,
      description: t.description,
      txHash: t.txHash,
      timestamp: t.timestamp,
      height: t.height,
      status: t.status
    }));
  }

  /**
   * Seed the ledger from simulated genesis balances once. Live mode never seeds:
   * balances are read from the node instead.
   */
  async bootstrap() {
    if (!this.adapter) return;
    const caps = await this.adapter.capabilities();

    if (caps.mode === 'live' || caps.mode === 'simulate') {
      const usernames = new Set([
        ...userManager.allUsernames(),
        CONFIG.CHAIN.TREASURY_USERNAME
      ]);
      for (const username of usernames) {
        if (this.getUsernameRecord(username)) continue;
        const record = await this.adapter.getUsernameKey(username);
        if (record) this.markUsernameRegistered(username, { key: record.key || null });
      }
    }

    if (!this.state.bootstrapped && caps.mode === 'simulate') {
      for (const username of Object.keys(CONFIG.SIM.GENESIS_BALANCES)) {
        const units = await this.adapter.getAssetBalance(NUM_ASSET_ID, username);
        const rec = this.ensure(username);
        const onChain = fromUnits(units);
        rec.chainSettled = round(onChain - rec.locked);
        this.syncWallet(username);
      }
    }

    if (caps.mode === 'live') {
      await this.reconcile();
    }

    this.state.bootstrapped = true;
    this.save();
  }

  /**
   * Reconcile mirrors against the chain. Chain truth wins: locked spends and
   * pending mints are not yet in the confirmed balance, so they are excluded.
   */
  async reconcile() {
    if (!this.adapter) return { checked: 0, mismatches: [] };
    const caps = await this.adapter.capabilities();
    if (caps.mode !== 'live' && caps.mode !== 'simulate') return { checked: 0, mismatches: [] };

    const usernames = new Set([
      ...Object.keys(this.state.balances),
      ...Object.keys(this.state.usernames),
      ...userManager.allUsernames()
    ]);
    const inFlightUsernames = new Set();
    const addInFlightUsername = value => {
      const username = String(value || '').trim().replace(/^@/, '').toLowerCase();
      if (username) inFlightUsernames.add(username);
    };
    for (const job of mintQueue.listActive()) {
      addInFlightUsername(job.username);
      addInFlightUsername(job.snapshot?.from);
      addInFlightUsername(job.snapshot?.to);
      for (const step of job.steps || []) {
        addInFlightUsername(step.operation?.from);
        addInFlightUsername(step.operation?.to);
        addInFlightUsername(step.operation?.recipient);
      }
    }

    const mismatches = [];
    for (const username of usernames) {
      if (inFlightUsernames.has(username)) continue;
      const rec = this.ensure(username);
      // In-flight movements are not yet reflected as confirmed chain balance.
      // Reconcile against live chain truth
      try {
        const units = await this.adapter.getAssetBalance(NUM_ASSET_ID, username);
        const onChain = round(fromUnits(units));
        const expected = round(onChain - rec.locked);
        if (Math.abs(expected - rec.chainSettled) > 0.0005) {
          mismatches.push({
            username,
            db: rec.chainSettled,
            chain: expected,
            locked: rec.locked
          });
          rec.chainSettled = expected;
          this.syncWallet(username);
        }
      } catch { /* node hiccup: keep the mirror */ }
    }

    if (mismatches.length) {
      console.warn(`[ledger] Reconciled ${mismatches.length} balance mismatch(es)`);
      this.save();
    }
    // Mint per-block Crown Treasury NUM reward as new blocks settle
    const blockRate = Number(CONFIG.ECONOMY.TREASURY_BLOCK_REWARD_NUM) || 0;
    if (caps.mode === 'live' && blockRate > 0) {
      try {
        const tip = await this.adapter.getHeight();
        const settledHeight = Math.max(0, tip - (Number(CONFIG.CHAIN.CONFIRMATIONS) || 10));
        if (!this.state.lastTreasuryHeight) {
          this.state.lastTreasuryHeight = settledHeight;
          this.save();
        } else if (settledHeight > this.state.lastTreasuryHeight) {
          const treasuryUser = CONFIG.CHAIN.TREASURY_USERNAME;
          const activeTreasuryJob = mintQueue.jobs.some(j => j.type === 'treasury_block_reward');
          const assetExists = await this.adapter.getAsset(NUM_ASSET_ID);
          const treasuryRegistered = this.getUsernameRecord(treasuryUser) || await this.adapter.getUsernameKey(treasuryUser);
          if (!activeTreasuryJob && assetExists && treasuryRegistered) {
            const fromHeight = this.state.lastTreasuryHeight + 1;
            const blocksMined = settledHeight - this.state.lastTreasuryHeight;
            const reward = round(blocksMined * blockRate);
            if (reward > 0) {
              this.state.lastTreasuryHeight = settledHeight;
              this.addPending(treasuryUser, reward);
              this.save();
              mintQueue.enqueue({
                type: 'treasury_block_reward',
                username: treasuryUser,
                assetId: NUM_ASSET_ID,
                snapshot: { amount: reward, fromHeight, toHeight: settledHeight, blocksMined },
                meta: { name: `Crown Treasury block reward (#${fromHeight}-#${settledHeight})` },
                steps: [{
                  key: 'mint',
                  label: `Mint ${reward} NUM block reward (${blocksMined} block(s)) to @${treasuryUser}`,
                  operation: {
                    kind: 'mint',
                    assetId: NUM_ASSET_ID,
                    assetType: CURRENCY_ASSET_TYPE,
                    recipient: treasuryUser,
                    amountUnits: toUnits(reward)
                  }
                }]
              });
            }
          }
        }
      } catch (err) {
        console.warn('[ledger] Treasury block reward check failed:', err.message);
      }
    }

    return { checked: usernames.size, mismatches };
  }

  summary() {
    const balances = Object.keys(this.state.balances).map(username => this.getBalance(username));
    return {
      accounts: balances.length,
      pending: round(balances.reduce((s, b) => s + b.pending, 0)),
      locked: round(balances.reduce((s, b) => s + b.locked, 0)),
      txs: this.state.txs.length
    };
  }
}

export const chainLedger = new ChainLedger();
export { ChainLedger };
