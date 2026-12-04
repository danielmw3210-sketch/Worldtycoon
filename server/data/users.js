/**
 * Game accounts.
 *
 * Accounts are a game-layer identity mapped 1:1 to a Numista username. They do
 * not hold wallet files: the custodial issuer wallet signs all asset operations
 * for these usernames (see chainAdapter / chainLedger).
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { CONFIG } from '../config.js';
import { dataPath } from './dataPaths.js';

const USERS_FILE = process.env.NUMISTA_USERS_FILE || dataPath('users.json');

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
const configuredSessionSecret = process.env.NUMISTA_SESSION_SECRET;
const configuredAdminPassword = process.env.NUMISTA_ADMIN_PASSWORD || '';

if (process.env.NODE_ENV === 'production' && !configuredSessionSecret) {
  throw new Error('NUMISTA_SESSION_SECRET must be set in production');
}

if (CONFIG.CHAIN.MODE === 'live' && configuredAdminPassword === 'password123') {
  throw new Error('NUMISTA_ADMIN_PASSWORD must not be password123 in live mode');
}

const SESSION_SECRET = configuredSessionSecret || crypto.randomBytes(32).toString('hex');

class UserManager {
  constructor() {
    this.users = new Map();
    this._load();

    if (this.users.size === 0) {
      this._seedDefaults();
    }
    this._ensureConfiguredAdmin();
    if (this.users.size) this.save();
  }

  _load() {
    try {
      if (!fs.existsSync(USERS_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
      let repaired = false;
      (raw.users || []).forEach(user => {
        if (!user?.username) return;
        const username = user.username.toLowerCase();
        const admin = user.role === 'admin' && this.isConfiguredAdmin(username);
        const insecureLivePassword = CONFIG.CHAIN.MODE === 'live' && user.password === 'password123';
        if (!user.wallet || typeof user.wallet !== 'object' || !Array.isArray(user.wallet.transfers)) repaired = true;
        if (typeof user.receiveAddress === 'string') repaired = true;
        this.users.set(username, {
          username,
          password: admin
            ? configuredAdminPassword
            : typeof user.password === 'string' && user.password && !insecureLivePassword
              ? user.password
              : crypto.randomBytes(32).toString('hex'),
          role: admin ? 'admin' : user.role === 'institution' ? 'institution' : 'user',
          createdAt: user.createdAt || new Date().toISOString(),
          // Older account files may contain `wallet: null`; always repair the
          // record in memory so subsequent saves persist a usable wallet shape.
          wallet: user.wallet && typeof user.wallet === 'object'
            ? { ...this._emptyWallet(), ...user.wallet, transfers: Array.isArray(user.wallet.transfers) ? user.wallet.transfers : [] }
            : this._emptyWallet(),
          receiveAddress: this._normalizeReceiveAddress(user.receiveAddress),
          miningAddress: this._normalizeMiningAddress(user.miningAddress),
          chainIdentity: ['pending', 'registered', 'failed'].includes(user.chainIdentity)
            ? user.chainIdentity
            : 'unregistered',
          peggedBalances: {
            sNUM: Math.max(0, Number(user.peggedBalances?.sNUM) || 0),
            gNUM: Math.max(0, Number(user.peggedBalances?.gNUM) || 0)
          },
          identityReceipt: user.identityReceipt && typeof user.identityReceipt === 'object'
            ? { ...user.identityReceipt }
            : null
        });
      });
      if (repaired) this.save();
    } catch (err) {
      console.warn('[users] Could not load accounts:', err.message);
    }
  }

  _emptyWallet() {
    return {
      balance: 0,
      unlockedBalance: 0,
      pendingBalance: 0,
      lockedBalance: 0,
      transfers: []
    };
  }

  _normalizeReceiveAddress(value) {
    if (typeof value === 'string' && value.trim()) {
      // Legacy files stored only the address. Retain it as the primary address.
      return { address: value.trim(), accountIndex: 0, addressIndex: 0 };
    }
    if (!value || typeof value !== 'object' || !value.address) return null;
    return {
      address: String(value.address),
      accountIndex: Number.isInteger(value.accountIndex) ? value.accountIndex : 0,
      addressIndex: Number.isInteger(value.addressIndex) ? value.addressIndex : 0
    };
  }

  _normalizeMiningAddress(value) {
    const address = typeof value === 'string' ? value.trim() : '';
    return /^S[1-9A-HJ-NP-Za-km-z]{49,119}$/.test(address) ? address : null;
  }

  _seedDefaults() {
    // Public treasury that receives deed payments. Not a login account.
    this.users.set('crown_treasury', {
      username: 'crown_treasury',
      password: crypto.randomBytes(18).toString('hex'),
      role: 'institution',
      createdAt: new Date().toISOString(),
      wallet: this._emptyWallet(),
      peggedBalances: { sNUM: 0, gNUM: 0 }
    });
  }

  _ensureConfiguredAdmin() {
    if (!configuredAdminPassword.trim()) return;
    const username = CONFIG.ADMIN_USERS[0] || 'danie';
    const admin = this.users.get(username);
    if (admin) {
      admin.password = configuredAdminPassword;
      admin.role = 'admin';
      return;
    }
    this.users.set(username, {
      username,
      password: configuredAdminPassword,
      role: 'admin',
      createdAt: new Date().toISOString(),
      wallet: this._emptyWallet(),
      peggedBalances: { sNUM: 0, gNUM: 0 }
    });
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true });
      fs.writeFileSync(USERS_FILE, JSON.stringify({
        savedAt: new Date().toISOString(),
        users: [...this.users.values()]
      }, null, 2), { encoding: 'utf8', mode: 0o600 });
      if (process.platform !== 'win32') fs.chmodSync(USERS_FILE, 0o600);
    } catch (err) {
      console.warn('[users] Could not save accounts:', err.message);
    }
  }

  register({ username, password }) {
    const cleanUser = String(username || '').trim().toLowerCase();

    if (!USERNAME_RE.test(cleanUser)) {
      throw new Error('Username must be 3–32 characters using letters, digits, dot, dash or underscore');
    }
    if (this.users.has(cleanUser)) {
      throw new Error(`Username '@${cleanUser}' is already registered`);
    }
    if (typeof password !== 'string' || !password.trim()) {
      throw new Error('A non-empty password is required');
    }
    if (CONFIG.CHAIN.MODE === 'live' && password === 'password123') {
      throw new Error('password123 is not allowed in live mode');
    }

    const isConfiguredAdmin = CONFIG.ADMIN_USERS.includes(cleanUser);
    if (isConfiguredAdmin && configuredAdminPassword && password !== configuredAdminPassword) {
      throw new Error('Use NUMISTA_ADMIN_PASSWORD to create the configured administrator account');
    }

    const record = {
      username: cleanUser,
      password,
      role: isConfiguredAdmin && Boolean(configuredAdminPassword) ? 'admin' : 'user',
      createdAt: new Date().toISOString(),
      wallet: this._emptyWallet(),
      receiveAddress: null,
      miningAddress: null,
      chainIdentity: 'unregistered',
      peggedBalances: { sNUM: 0, gNUM: 0 },
      identityReceipt: null
    };

    this.users.set(cleanUser, record);
    this.save();

    return {
      username: record.username,
      role: this.getRole(record.username),
      token: this.issueToken(record.username)
    };
  }

  login({ username, password }) {
    const cleanUser = String(username || '').trim().toLowerCase();
    const user = this.users.get(cleanUser);
    if (!user) throw new Error('User not found. Please create an account.');
    if (user.role === 'institution') throw new Error('This account is not a login account');
    if (user.password !== password) throw new Error('Invalid password');

    return {
      username: user.username,
      role: this.getRole(user.username),
      token: this.issueToken(user.username)
    };
  }

  issueToken(username) {
    const payload = Buffer.from(JSON.stringify({
      u: String(username).toLowerCase(),
      t: Date.now()
    })).toString('base64url');
    const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  verifyToken(token) {
    try {
      const [payload, sig] = String(token || '').split('.');
      if (!payload || !sig) return null;
      const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return this.getUser(data.u);
    } catch {
      return null;
    }
  }

  isAdmin(username) {
    const user = this.getUser(username);
    return this.isConfiguredAdmin(username) && user?.role === 'admin';
  }

  isConfiguredAdmin(username) {
    const cleanUser = String(username || '').trim().toLowerCase();
    return Boolean(configuredAdminPassword) && CONFIG.ADMIN_USERS.includes(cleanUser);
  }

  getRole(username) {
    const user = this.getUser(username);
    if (this.isAdmin(username)) return 'admin';
    return user?.role === 'institution' ? 'institution' : 'user';
  }

  getUser(username) {
    if (!username) return null;
    return this.users.get(String(username).trim().toLowerCase()) || null;
  }

  setReceiveAddress(username, receiveAddress) {
    const user = this.getUser(username);
    if (!user) throw new Error('User not found');
    if (!user.receiveAddress) {
      user.receiveAddress = typeof receiveAddress === 'string'
        ? { address: receiveAddress, accountIndex: 0, addressIndex: 0 }
        : this._normalizeReceiveAddress(receiveAddress);
      if (!user.receiveAddress) throw new Error('A valid receive address is required');
      this.save();
    }
    return user.receiveAddress;
  }

  setMiningAddress(username, address) {
    const user = this.getUser(username);
    if (!user) throw new Error('User not found');
    const miningAddress = this._normalizeMiningAddress(address);
    if (!miningAddress) throw new Error('Enter a valid Numista primary address starting with S.');
    user.miningAddress = miningAddress;
    this.save();
    return miningAddress;
  }

  setChainIdentity(username, status) {
    const user = this.getUser(username);
    if (!user) return null;
    if (!['unregistered', 'pending', 'registered', 'failed'].includes(status)) {
      throw new Error('Invalid chain identity status');
    }

    user.chainIdentity = status;
    this.save();
    return user;
  }

  setPeggedBalances(username, balances) {
    const user = this.getUser(username);
    if (!user) return null;
    user.peggedBalances = {
      sNUM: Math.max(0, Number(balances?.sNUM) || 0),
      gNUM: Math.max(0, Number(balances?.gNUM) || 0)
    };
    this.save();
    return user.peggedBalances;
  }

  findByAddressIndex(accountIndex, addressIndex) {
    for (const user of this.users.values()) {
      const addr = user.receiveAddress;
      if (!addr) continue;
      if (addr.accountIndex === Number(accountIndex) && addr.addressIndex === Number(addressIndex)) {
        return user;
      }
    }
    return null;
  }

  findByAddress(address) {
    const value = String(address || '').trim();
    if (!value) return null;
    for (const user of this.users.values()) {
      if (user.receiveAddress?.address === value) return user;
    }
    return null;
  }

  allUsernames() {
    return [...this.users.keys()];
  }
}

export const userManager = new UserManager();
