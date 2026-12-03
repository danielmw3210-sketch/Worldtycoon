import { CONFIG } from '../config.js';

function atomicAmount(value) {
  if (typeof value === 'bigint') return value.toString();
  const text = String(value ?? '');
  if (/^\d+$/.test(text)) return BigInt(text).toString();
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error('Wallet RPC returned an invalid atomic amount');
  return String(number);
}

function usernameFromAccountLabel(label) {
  const value = String(label || '');
  const atIndex = value.indexOf('@');
  if (atIndex < 0) return null;
  const hashIndex = value.lastIndexOf('#');
  const username = value.slice(atIndex + 1, hashIndex > atIndex ? hashIndex : undefined)
    .trim()
    .toLowerCase();
  return /^[a-z0-9_]{2,24}$/.test(username) ? username : null;
}

function minerTagFromHeader(header, userManager) {
  const rawTag = String(header.miner_tag || header.miner || '').trim().slice(0, 120);
  if (!rawTag) return null;
  const username = rawTag.replace(/^@/, '').toLowerCase();
  return userManager.getUser(username) ? `@${username}` : `external:${rawTag}`;
}

export class ChainActivityScanner {
  constructor({
    activityStore,
    rpc,
    userManager,
    onConfirmedDeposit = null,
    confirmationCount = CONFIG.CHAIN.CONFIRMATIONS,
    blockBatchSize = 25,
    intervalMs = 15_000,
    logger = console
  }) {
    this.activityStore = activityStore;
    this.rpc = rpc;
    this.userManager = userManager;
    this.onConfirmedDeposit = onConfirmedDeposit;
    this.confirmationCount = Math.max(1, Number(confirmationCount) || 1);
    this.blockBatchSize = Math.max(1, Math.min(100, Math.trunc(Number(blockBatchSize) || 25)));
    this.intervalMs = Math.max(1000, Number(intervalMs) || 15_000);
    this.logger = logger;
    this.running = false;
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.scanOnce().catch(error => this.logger.warn(`[chain-activity] Scan failed: ${error.message}`));
    }, this.intervalMs);
    if (this.timer.unref) this.timer.unref();
    setTimeout(() => {
      this.scanOnce().catch(error => this.logger.warn(`[chain-activity] Initial scan failed: ${error.message}`));
    }, 0).unref?.();
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async _tipHeight() {
    const last = await this.rpc.getLastBlockHeader();
    const height = Number(last?.block_header?.height);
    if (Number.isInteger(height) && height >= 0) return height;
    const fallback = await this.rpc.getHeight();
    const chainHeight = Number(fallback?.height ?? fallback);
    if (!Number.isInteger(chainHeight) || chainHeight <= 0) return -1;
    return chainHeight - 1;
  }

  async _scanBlocks() {
    const tip = await this._tipHeight();
    if (tip < 0) return;
    let height = this.activityStore.getNextBlockHeight();
    const end = Math.min(tip, height + this.blockBatchSize - 1);
    while (height <= end) {
      const response = await this.rpc.getBlockHeaderByHeight(height);
      const header = response?.block_header;
      if (!header || Number(header.height) !== height || !header.hash) {
        throw new Error(`Daemon did not return block header ${height}`);
      }
      this.activityStore.upsertBlock({
        height,
        blockHash: header.hash,
        timestamp: header.timestamp,
        difficulty: header.difficulty,
        minerTag: minerTagFromHeader(header, this.userManager),
        rewardAtomic: header.reward ?? '0'
      });
      height += 1;
      this.activityStore.setNextBlockHeight(height);
    }
  }

  async _scanWalletTransfers() {
    const accounts = await this.rpc._walletRpc('get_accounts', {});
    const subaccounts = Array.isArray(accounts?.subaddress_accounts) ? accounts.subaddress_accounts : [];
    const depositAccounts = new Map();

    for (const account of subaccounts) {
      const accountIndex = Number(account.account_index);
      if (!Number.isInteger(accountIndex) || accountIndex < 0) continue;
      const username = usernameFromAccountLabel(account.label);
      const userId = username && this.userManager.getUser(username) ? username : null;
      const result = await this.rpc._walletRpc('get_transfers', {
        in: true,
        out: true,
        pending: true,
        pool: true,
        account_index: accountIndex
      });
      const categorized = [
        ...(result.in || []).map(transfer => ({ transfer, direction: 'in' })),
        ...(result.out || []).map(transfer => ({ transfer, direction: 'out' })),
        ...(result.pending || []).map(transfer => ({ transfer, direction: 'out' })),
        ...(result.pool || []).map(transfer => ({ transfer, direction: 'out' })),
        ...(result.failed || []).map(transfer => ({
          transfer: { ...transfer, failed: true },
          direction: 'out'
        }))
      ];

      for (const { transfer, direction } of categorized) {
        const txid = String(transfer.txid || '').toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(txid)) continue;
        const confirmations = Math.max(0, Number(transfer.confirmations) || 0);
        const status = transfer.failed
          ? 'failed'
          : confirmations >= this.confirmationCount ? 'confirmed' : 'pending';
        const subaddrIndex = Number(transfer.subaddr_index?.minor);
        const destinations = Array.isArray(transfer.destinations) ? transfer.destinations : [];
        this.activityStore.upsertTransaction({
          txid,
          direction,
          subaddrIndex,
          fromAddress: direction === 'out' ? account.base_address || null : transfer.from_address || null,
          toAddress: direction === 'in'
            ? transfer.address || account.base_address || null
            : destinations[0]?.address || transfer.address || null,
          userId,
          amountAtomic: atomicAmount(transfer.amount),
          confirmations,
          status,
          blockHeight: Number(transfer.height ?? transfer.block_height),
          createdAt: transfer.timestamp
        });

        if (direction === 'in' && status === 'confirmed' && userId) {
          depositAccounts.set(accountIndex, { username: userId, accountIndex, subaddrIndex });
        } else if (direction === 'in' && status === 'confirmed' && !userId) {
          this.logger.info(`[chain-activity] Observed external incoming transaction ${txid.slice(0, 12)}…`);
        }
      }
    }

    for (const account of depositAccounts.values()) {
      if (!this.onConfirmedDeposit) continue;
      try {
        await this.onConfirmedDeposit(account);
      } catch (error) {
        this.logger.warn(`[chain-activity] Deposit processing deferred for @${account.username}: ${error.message}`);
      }
    }
  }

  async scanOnce() {
    if (this.running || !this.activityStore?.db) return;
    this.running = true;
    try {
      await this._scanBlocks();
      await this._scanWalletTransfers();
    } finally {
      this.running = false;
    }
  }
}
