import { CONFIG } from '../config.js';
import { mintQueue } from '../numista/mintQueue.js';
import { chainLedger } from './chainLedger.js';
import { TREASURY, REQUIRED_CONFIRMATIONS } from './gameRules.js';
import { NUM_ASSET_ID, CURRENCY_ASSET_TYPE, DEED_ASSET_TYPE, deedAssetId, fromUnits, normalizeNum, toUnits } from './deedRegistry.js';

export class EconomyMethods {
  _userBank(username) {
    const clean = String(username || '').toLowerCase();
    if (!this.userBanks[clean]) {
      this.userBanks[clean] = {
        depositedNum: 0,
        apy: CONFIG.ECONOMY.BANK_BASE_APY,
        accruedInterest: 0,
        lastInterestCalc: Date.now()
      };
    }
    return this.userBanks[clean];
  }

  getBankInfo(username) {
    const clean = String(username || '').toLowerCase();
    const bank = this._userBank(clean);
    const pendingWithdraw = this._activeJobs('bank_withdraw', job => job.snapshot?.username === clean)
      .reduce((sum, job) => sum + Number(job.snapshot?.amount || 0), 0);
    const pendingDeposit = this._activeJobs('bank_deposit', job => job.snapshot?.from === clean)
      .reduce((sum, job) => sum + Number(job.snapshot?.amount || 0), 0);
    return {
      ...bank,
      pendingDeposit,
      pendingWithdraw,
      availableToWithdraw: Math.max(0, bank.depositedNum - pendingWithdraw)
    };
  }

  _enqueueNumTransfer({ type, from, to, amount, description, snapshot = {}, meta = {}, extraSteps = [], idempotencyKey = null }) {
    if (idempotencyKey) {
      const existing = [...mintQueue.jobs, ...mintQueue.history].find(job => job.idempotencyKey === idempotencyKey);
      if (existing) return existing;
    }
    const value = normalizeNum(Number(amount || 0));
    if (!from || !to || from === to) throw new Error('Invalid on-chain transfer parties');
    if (!(value > 0)) throw new Error('Invalid transfer amount');
    if (chainLedger.getBalance(from).available < value) throw new Error('Insufficient blockchain balance');

    const registrationSteps = this._registrationSteps([from, to, snapshot.previousBidder]);
    chainLedger.lock(from, value);
    try {
      const job = mintQueue.enqueue({
        type,
        username: from,
        assetId: NUM_ASSET_ID,
        requiredConfirmations: REQUIRED_CONFIRMATIONS,
        snapshot: { ...snapshot, amount: value, from, to },
        meta: { name: description, ...meta },
        idempotencyKey,
        steps: [...registrationSteps, {
          key: 'transfer',
          label: description,
          operation: {
          accountIndex: 0,
          kind: 'transfer',
            assetId: NUM_ASSET_ID,
            assetType: CURRENCY_ASSET_TYPE,
            from,
            to,
            amountUnits: toUnits(value)
          },
          compensate: {
            kind: 'transfer',
            assetId: NUM_ASSET_ID,
            assetType: CURRENCY_ASSET_TYPE,
            from: to,
            to: from,
            amountUnits: toUnits(value)
          }
        }, ...extraSteps]
      });
      return job;
    } catch (err) {
      chainLedger.unlock(from, value);
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      throw err;
    }
  }

  _enqueueMarketplaceSale({
    type,
    from,
    to,
    grossAmount,
    sellerAmount,
    taxAmount,
    category,
    assetRef,
    plotId = null,
    auctionId = null,
    atomicSwapId = null,
    extraSnapshot = {}
  }) {
    const rawGross = Number(grossAmount);
    const rawSellerNet = Number(sellerAmount);
    const rawTax = Number(taxAmount);
    if (!from || !to || from === to || !Number.isFinite(rawGross) || !(rawGross > 0) ||
        !Number.isFinite(rawSellerNet) || rawSellerNet < 0 ||
        !Number.isFinite(rawTax) || rawTax < 0 ||
        Math.abs(rawGross - rawSellerNet - rawTax) > 0.0001) {
      throw new Error('Invalid marketplace transaction amounts');
    }
    const grossUnits = toUnits(rawGross);
    const taxUnits = toUnits(rawTax);
    if (grossUnits <= 0 || taxUnits > grossUnits) throw new Error('Invalid marketplace transaction amounts');
    const gross = fromUnits(grossUnits);
    const tax = fromUnits(taxUnits);
    const sellerNet = fromUnits(grossUnits - taxUnits);
    if (chainLedger.getBalance(from).available < gross) {
      throw new Error('Insufficient blockchain balance');
    }

    const registrationSteps = this._registrationSteps([from, to, TREASURY]);
    const steps = [...registrationSteps];
    const transferStep = (key, label, assetId, assetType, sender, recipient, amountUnits) => ({
      key,
      label,
      operation: { accountIndex: 0, kind: 'transfer', assetId, assetType, from: sender, to: recipient, amountUnits },
      compensate: { accountIndex: 0, kind: 'transfer', assetId, assetType, from: recipient, to: sender, amountUnits }
    });

    if (sellerNet > 0) {
      steps.push(transferStep('seller_payment', `Pay @${to} for ${assetRef}`, NUM_ASSET_ID, CURRENCY_ASSET_TYPE, from, to, toUnits(sellerNet)));
    }
    if (tax > 0) {
      steps.push(transferStep('market_tax', 'Pay marketplace tax', NUM_ASSET_ID, CURRENCY_ASSET_TYPE, from, TREASURY, toUnits(tax)));
    }
    if (category === 'Land Plot') {
      const assetId = deedAssetId(plotId || assetRef);
      steps.push(transferStep('asset_transfer', `Transfer deed ${assetRef} to @${from}`, assetId, DEED_ASSET_TYPE, to, from, 1));
    } else if (category === 'Crown Coin') {
      const coin = this.mintLedger.flatMap(batch => batch.coins || [batch]).find(item => item.serial === assetRef);
      if (!coin || coin.status !== 'owned' || String(coin.owner || '').toLowerCase() !== String(to).toLowerCase()) {
        throw new Error('Crown Coin is no longer available for this sale');
      }
      steps.push(transferStep('asset_transfer', `Transfer Crown Coin ${assetRef} to @${from}`, coin.assetId, DEED_ASSET_TYPE, to, from, 1));
    }

    chainLedger.lock(from, gross);
    try {
      return mintQueue.enqueue({
        type,
        username: from,
        plotId,
        assetId: category === 'Land Plot' ? deedAssetId(plotId || assetRef) : NUM_ASSET_ID,
        requiredConfirmations: REQUIRED_CONFIRMATIONS,
        snapshot: {
          ...extraSnapshot,
          from,
          to,
          amount: gross,
          sellerAmount: sellerNet,
          taxAmount: tax,
          category,
          assetRef,
          plotId,
          auctionId,
          atomicSwapId
        },
        meta: { name: `Marketplace sale: ${assetRef}` },
        steps
      });
    } catch (err) {
      chainLedger.unlock(from, gross);
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      throw err;
    }
  }

  _registrationSteps(usernames) {
    const unique = [...new Set(usernames.filter(Boolean).map(name => String(name).toLowerCase()))];
    const missing = unique.filter(name => !chainLedger.getUsernameRecord(name));
    const alreadyPending = missing.find(name => this.pendingUsernameRegistrations.has(name));
    if (alreadyPending) throw new Error(`On-chain username registration for @${alreadyPending} is already pending`);

    return missing.map(username => {
      this.pendingUsernameRegistrations.add(username);
      return {
        key: `register_${username}`,
        label: `Register @${username} on-chain`,
        operation: {
          accountIndex: 0,
          kind: 'register_username',
          username,
          key: CONFIG.CHAIN.ISSUER_PUBLIC_KEY
        },
        compensate: null
      };
    });
  }

  _recordRegistrations(job) {
    job.steps
      .filter(step => step.operation?.kind === 'register_username')
      .forEach(step => {
        this.pendingUsernameRegistrations.delete(step.operation.username);
        if (step.status === 'confirmed') {
          chainLedger.markUsernameRegistered(step.operation.username, {
            key: step.operation.key,
            jobId: job.id
          });
        }
      });
  }

  _activeJobs(type, matches) {
    return [...mintQueue.jobs, ...mintQueue.history].filter(job =>
      job.type === type &&
      !job.gameApplied &&
      !['confirmed', 'reverted', 'failed'].includes(job.status) &&
      matches(job)
    );
  }

  bankDeposit(amount, username) {
    const value = normalizeNum(Number(amount));
    if (value <= 0) throw new Error("Invalid deposit amount");
    const clean = String(username || '').toLowerCase();
    const bank = this._userBank(clean);
    const job = this._enqueueNumTransfer({
      type: 'bank_deposit',
      from: clean,
      to: TREASURY,
      amount: value,
      description: `Deposit ${value} NUM to Numista Bank Vault`
    });
    return { ...bank, pending: true, job: mintQueue.publicJob(job) };
  }

  bankWithdraw(amount, username) {
    const value = normalizeNum(Number(amount));
    if (value <= 0) throw new Error("Invalid withdraw amount");
    const clean = String(username || '').toLowerCase();
    const bank = this._userBank(clean);
    const pending = this._activeJobs('bank_withdraw', job => job.snapshot?.username === clean)
      .reduce((sum, job) => sum + Number(job.snapshot?.amount || 0), 0);
    if (bank.depositedNum - pending < value) throw new Error("Withdraw exceeds deposited funds");

    const job = this._enqueueNumTransfer({
      type: 'bank_withdraw',
      from: TREASURY,
      to: clean,
      amount: value,
      description: `Withdraw ${value} NUM from Numista Bank Vault`,
      snapshot: { username: clean }
    });
    return { ...bank, pending: true, job: mintQueue.publicJob(job) };
  }

  bankClaimInterest(username) {
    const clean = String(username || '').toLowerCase();
    const bank = this._userBank(clean);
    if (this._activeJobs('bank_interest', job => job.snapshot?.username === clean).length) {
      throw new Error('An interest claim is already pending');
    }
    const accrued = bank.accruedInterest;
    if (accrued <= 0.0001) throw new Error("No interest to claim yet");

    const amount = normalizeNum(accrued);
    bank.accruedInterest = +Math.max(0, accrued - amount).toFixed(6);
    let job;
    try {
      job = this._enqueueNumTransfer({
        type: 'bank_interest',
        from: TREASURY,
        to: clean,
        amount,
        description: `Pay ${amount.toLocaleString()} NUM bank interest`,
        snapshot: { username: clean, accruedBefore: accrued }
      });
    } catch (err) {
      bank.accruedInterest = accrued;
      throw err;
    }
    chainLedger.addPending(clean, amount);

    return {
      claimed: amount,
      pending: true,
      job: mintQueue.publicJob(job),
      bank
    };
  }

  async placeBid(auctionId, bidAmount, username) {
    await this.sweepExpiredAuctions();
    const auc = this.auctions.find(a => a.id === auctionId);
    if (!auc || auc.status !== 'active' || Date.now() >= new Date(auc.endsAt).getTime()) throw new Error("This auction listing has expired");
    if (String(auc.seller || '').replace(/^@/, '').toLowerCase() === String(username || '').replace(/^@/, '').toLowerCase()) {
      throw new Error('You cannot bid on your own listing');
    }
    const seller = String(auc.seller || '').replace(/^@/, '').toLowerCase();
    if (!(await this._ownsMarketplaceAsset(auc.category, auc.assetRef, seller))) {
      throw new Error('The seller no longer holds this auction asset');
    }
    bidAmount = normalizeNum(Number(bidAmount));
    if (!(bidAmount > auc.currentBid)) {
      throw new Error(`Bid must exceed current highest bid (${auc.currentBid} NUM)`);
    }

    const clean = String(username || '').toLowerCase();
    const previousBid = Number(auc.currentBid) || 0;
    const previousBidder = auc.highestBidder;
    const transferAmount = previousBidder === clean ? bidAmount - previousBid : bidAmount;
    const refundAmount = previousBidder && previousBidder !== clean ? previousBid : 0;
    const refundSteps = refundAmount > 0 ? [{
      key: 'refund_previous_bid',
      label: `Refund ${refundAmount} NUM to @${previousBidder}`,
      operation: {
          accountIndex: 0,
          kind: 'transfer',
        assetId: NUM_ASSET_ID,
        assetType: CURRENCY_ASSET_TYPE,
        from: TREASURY,
        to: previousBidder,
        amountUnits: toUnits(refundAmount)
      },
      compensate: {
        kind: 'transfer',
        assetId: NUM_ASSET_ID,
        assetType: CURRENCY_ASSET_TYPE,
        from: previousBidder,
        to: TREASURY,
        amountUnits: toUnits(refundAmount)
      }
    }] : [];

    if (auc.pendingBidJobId || this._activeJobs('auction_bid', job => job.snapshot?.auctionId === auc.id).length) {
      throw new Error('Another bid is still confirming for this auction');
    }
    if (refundAmount > 0 && chainLedger.getBalance(TREASURY).available < refundAmount) {
      throw new Error('The previous on-chain escrow is not available for refund');
    }
    const job = this._runAtomicDbTransaction(() => {
      const bidJob = this._enqueueNumTransfer({
        type: 'auction_bid',
        from: clean,
        to: TREASURY,
        amount: transferAmount,
        description: `Bid on auction #${auc.id}`,
        snapshot: {
          username: clean,
          auctionId: auc.id,
          atomicSwapId: this._auctionSwapId(auc),
          bidAmount: Number(bidAmount),
          previousBid,
          previousBidder,
          refundAmount
        },
        extraSteps: refundSteps
      });
      if (refundAmount > 0) chainLedger.lock(TREASURY, refundAmount);
      this._recordAtomicSwapJob(this._auctionSwapId(auc), bidJob, {
        operation: 'bid',
        buyer: clean,
        amount: bidAmount,
        payload: { category: auc.category, assetRef: auc.assetRef, seller: auc.seller, bidAmount: Number(bidAmount) },
        confirmBuyer: false
      });
      return bidJob;
    });
    auc.pendingBidJobId = job.id;
    this.scheduleSave();
    return { ...auc, pending: true, job: mintQueue.publicJob(job) };
  }

  tradeStock(ticker, action, shares, username) {
    const stock = this.stocks.find(s => s.ticker === ticker);
    if (!stock) throw new Error("Stock ticker not found");
    if (!Number.isSafeInteger(shares) || shares <= 0) throw new Error("Shares count must be a positive whole number");

    const totalCost = +(stock.price * shares).toFixed(2);
    const brokerFee = +(totalCost * 0.015).toFixed(2);
    const tax = +(totalCost * 0.01).toFixed(2);
    const clean = String(username || '').toLowerCase();
    const portfolio = this.userStocks[clean] || (this.userStocks[clean] = {});

    if (action === 'buy') {
      const needed = totalCost + brokerFee + tax;
      const job = this._enqueueNumTransfer({
        type: 'stock_buy',
        from: clean,
        to: TREASURY,
        amount: needed,
        description: `Buy ${shares} shares of ${ticker}`,
        snapshot: { username: clean, ticker, shares, tax, brokerFee }
      });
      return { stock, ownedShares: portfolio[ticker] || 0, portfolio, pending: true, job: mintQueue.publicJob(job) };
    } else if (action === 'sell') {
      const owned = Number(portfolio[ticker]) || 0;
      const pending = this._activeJobs('stock_sell', job =>
        job.snapshot?.username === clean && job.snapshot?.ticker === ticker
      ).reduce((sum, job) => sum + Number(job.snapshot?.shares || 0), 0);
      if (owned - pending < shares) throw new Error(`You only own ${owned - pending} shares of ${ticker}`);
      const proceeds = +(totalCost - brokerFee - tax).toFixed(2);
      const job = this._enqueueNumTransfer({
        type: 'stock_sell',
        from: TREASURY,
        to: clean,
        amount: proceeds,
        description: `Pay proceeds for ${shares} shares of ${ticker}`,
        snapshot: { username: clean, ticker, shares, tax, brokerFee }
      });
      return { stock, ownedShares: portfolio[ticker] || 0, portfolio, pending: true, job: mintQueue.publicJob(job) };
    } else {
      throw new Error('Invalid stock trade action');
    }
  }

}
