import { randomUUID } from 'node:crypto';
import { CONFIG } from '../config.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { mintQueue } from '../numista/mintQueue.js';
import { chainLedger } from './chainLedger.js';
import { TREASURY } from './gameRules.js';
import { DEED_ASSET_TYPE, deedAssetId, normalizeNum } from './deedRegistry.js';

const PEGGED_ESCROW_ACCOUNT = '__pegged_market_escrow__';

export class MarketplaceMethods {
    createPeggedListing({ seller, asset, amount, priceNum }) {
      const owner = String(seller || '').replace(/^@/, '').trim().toLowerCase();
      const price = normalizeNum(Number(priceNum));
      const quantity = Number(amount);
      if (!owner || !['sNUM', 'gNUM'].includes(asset) || !Number.isFinite(price) || price <= 0 ||
          !Number.isFinite(quantity) || quantity <= 0 || Math.abs(quantity * 1000 - Math.round(quantity * 1000)) > 1e-8) {
        throw new Error('Enter a valid sNUM/gNUM amount and positive NUM asking price');
      }
      chainLedger.transferPegged(owner, PEGGED_ESCROW_ACCOUNT, asset, quantity);
      const listing = {
        id: `peg-${randomUUID()}`,
        seller: owner,
        asset,
        amount: Math.round(quantity * 1000) / 1000,
        priceNum: price,
        status: 'active',
        createdAt: new Date().toISOString()
      };
      this.peggedListings.unshift(listing);
      this.scheduleSave();
      return listing;
    }

    listPeggedListings() {
      return this.peggedListings.filter(listing => ['active', 'pending'].includes(listing.status)).map(listing => ({ ...listing }));
    }

    cancelPeggedListing({ username, listingId }) {
      const owner = String(username || '').trim().toLowerCase();
      const listing = this.peggedListings.find(item => item.id === String(listingId || ''));
      if (!listing || listing.status !== 'active' || listing.seller !== owner) throw new Error('Pegged asset listing is not available to cancel');
      chainLedger.transferPegged(PEGGED_ESCROW_ACCOUNT, owner, listing.asset, listing.amount);
      listing.status = 'cancelled';
      listing.updatedAt = new Date().toISOString();
      this.scheduleSave();
      return listing;
    }

    buyPeggedListing({ buyer, listingId }) {
      const purchaser = String(buyer || '').trim().toLowerCase();
      const listing = this.peggedListings.find(item => item.id === String(listingId || ''));
      if (!listing || listing.status !== 'active' || !purchaser || purchaser === listing.seller) {
        throw new Error('Pegged asset listing is unavailable');
      }
      const gross = Number(listing.priceNum);
      const taxAmount = +(gross * CONFIG.ECONOMY.SECONDARY_MARKET_TAX_RATE).toFixed(4);
      listing.status = 'pending';
      listing.buyer = purchaser;
      listing.updatedAt = new Date().toISOString();
      try {
        const job = this._enqueueMarketplaceSale({
          type: 'pegged_trade',
          from: purchaser,
          to: listing.seller,
          grossAmount: gross,
          sellerAmount: +(gross - taxAmount).toFixed(4),
          taxAmount,
          category: 'Pegged Asset',
          assetRef: listing.id,
          extraSnapshot: { peggedListingId: listing.id, peggedAsset: listing.asset, peggedAmount: listing.amount }
        });
        listing.jobId = job.id;
        this.scheduleSave();
        return { listing, job: mintQueue.publicJob(job) };
      } catch (err) {
        listing.status = 'active';
        delete listing.buyer;
        delete listing.jobId;
        this.scheduleSave();
        throw err;
      }
    }

    async listPlotForSale(plotId, username, priceNum) {
      const plot = this.getPlotById(plotId);
      const seller = String(username || '').replace(/^@/, '').toLowerCase();
      const price = normalizeNum(Number(priceNum));
      if (!plot?.isClaimed || plot.nftState?.stage !== 'onchain') throw new Error('Only a confirmed deed can be listed');
      if (String(plot.owner || '').replace(/^@/, '').toLowerCase() !== seller) throw new Error('Only the plot owner can list this plot');
      if (plot.marketSaleJobId) throw new Error('A plot sale is already confirming');
      if (!Number.isFinite(price) || price < 1) throw new Error('Price must be at least 1 NUM');
      if (this.auctions.some(auction => auction.status === 'active' && auction.category === 'Land Plot' && auction.assetRef === plotId)) {
        throw new Error('This plot already has an active auction');
      }
      const deedId = deedAssetId(plotId);
      if (Number(await chainAdapter.getAssetBalance(deedId, seller)) < 1) throw new Error('The deed is not held by your on-chain account');
      const listing = {
        priceNum: +price.toFixed(4),
        seller,
        listedAt: new Date().toISOString(),
        atomicSwapId: `plot-listing:${plotId}`
      };
      this._createAtomicSwap({
        swapId: listing.atomicSwapId,
        swapType: 'plot_sale',
        assetKey: `Land Plot:${plotId}`,
        seller,
        amount: listing.priceNum,
        payload: { plotId }
      });
      plot.marketListing = listing;
      this.scheduleSave();
      return plot;
    }

    async buyListedPlot(plotId, buyerUsername) {
      const plot = this.getPlotById(plotId);
      const listing = plot?.marketListing;
      if (!plot?.isClaimed || !listing) throw new Error('Plot is not listed for sale');
      const buyer = String(buyerUsername || '').replace(/^@/, '').toLowerCase();
      const seller = String(listing.seller || '').replace(/^@/, '').toLowerCase();
      if (!buyer || buyer === seller || String(plot.owner || '').replace(/^@/, '').toLowerCase() !== seller) {
        throw new Error('Cannot buy this listing');
      }
      if (plot.marketSaleJobId) throw new Error('This plot sale is already confirming');
      const deedId = deedAssetId(plotId);
      if (Number(await chainAdapter.getAssetBalance(deedId, seller)) < 1) throw new Error('The deed is no longer held by the seller on-chain');
      const gross = Number(listing.priceNum);
      const taxAmount = +(gross * CONFIG.ECONOMY.SECONDARY_MARKET_TAX_RATE).toFixed(4);
      const sellerProceeds = +(gross - taxAmount).toFixed(4);
      const swapId = this._plotListingSwapId(plot);
      const job = this._runAtomicDbTransaction(() => {
        const saleJob = this._enqueueMarketplaceSale({
          type: 'plot_sale', from: buyer, to: seller, grossAmount: gross,
          sellerAmount: sellerProceeds, taxAmount, category: 'Land Plot',
          assetRef: plotId, plotId, atomicSwapId: swapId
        });
        this._recordAtomicSwapJob(swapId, saleJob, {
          operation: 'purchase',
          buyer,
          amount: gross,
          payload: { category: 'Land Plot', assetRef: plotId, seller }
        });
        return saleJob;
      });
      plot.marketSaleJobId = job.id;
      this.scheduleSave();
      return { plot, gross, taxAmount, sellerProceeds, job: mintQueue.publicJob(job) };
    }

    async createUniversalAuction({ seller, category, assetRef, title, startingBid, buyoutPrice, durationHours }) {
      const clean = String(seller || '').replace(/^@/, '').toLowerCase();
      const cat = String(category || 'Land Plot');
      const ref = String(assetRef || '').trim();
      const supported = new Set(['Land Plot', 'Pre-1920 Coin', 'Crown Coin', 'Peerage Title']);
      if (!clean || !supported.has(cat)) throw new Error('This marketplace currently supports plots, minted coins, and peerage titles');
      if (!ref) throw new Error('Choose an asset to list');
      if (!(await this._ownsMarketplaceAsset(cat, ref, clean))) throw new Error('You do not own this asset');
      if (this.auctions.some(auction => auction.status === 'active' && auction.category === cat && auction.assetRef === ref)) {
        throw new Error('This asset already has an active auction');
      }
      if (cat === 'Land Plot' && this.getPlotById(ref)?.marketListing) throw new Error('This plot already has a direct sale listing');
      const start = normalizeNum(Number(startingBid));
      const buyout = Number(buyoutPrice) > 0 ? normalizeNum(Number(buyoutPrice)) : null;
      const hrs = Number(durationHours);
      if (!Number.isFinite(start) || start < 0.05 || (buyout !== null && buyout < start) || !Number.isFinite(hrs) || hrs < 1 || hrs > 168) {
        throw new Error('Enter a valid starting bid, buyout, and duration (1–168 hours)');
      }
      const auction = {
        id: `auc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        title: String(title || `${cat}: ${ref}`).slice(0, 90), category: cat,
        assetRef: ref, plotId: cat === 'Land Plot' ? ref : null,
        seller: clean, currentBid: +start.toFixed(4), highestBidder: null,
        buyoutPrice: buyout === null ? null : +buyout.toFixed(4),
        endsAt: new Date(Date.now() + hrs * 3600000).toISOString(), bidsCount: 0, status: 'active'
      };
      auction.atomicSwapId = auction.id;
      this._createAtomicSwap({
        swapId: auction.atomicSwapId,
        swapType: 'auction',
        assetKey: `${cat}:${ref}`,
        seller: clean,
        amount: null,
        expiresAt: auction.endsAt,
        payload: { category: cat, assetRef: ref }
      });
      this.auctions.unshift(auction);
      this.scheduleSave();
      return auction;
    }

    async _ownsMarketplaceAsset(category, assetRef, username) {
      if (category === 'Land Plot') {
        const plot = this.getPlotById(assetRef);
        return !!plot?.isClaimed && plot.nftState?.stage === 'onchain' &&
          String(plot.owner || '').replace(/^@/, '').toLowerCase() === username &&
          Number(await chainAdapter.getAssetBalance(deedAssetId(assetRef), username)) >= 1;
      }
      if (category === 'Pre-1920 Coin') {
        return this.mintLedger.some(batch => (batch.coins || [batch]).some(coin =>
          coin.serial === assetRef && String(coin.owner || '').replace(/^@/, '').toLowerCase() === username));
      }
      if (category === 'Crown Coin') {
        const coin = this.mintLedger.flatMap(batch => batch.coins || [batch]).find(item =>
          item.serial === assetRef && item.status === 'owned' &&
          String(item.owner || '').replace(/^@/, '').toLowerCase() === username);
        return !!coin &&
          Number(await chainAdapter.getAssetBalance(coin.assetId, username)) >= 1;
      }
      if (category === 'Peerage Title') return this.playerTitles[username] === assetRef;
      return false;
    }

    _transferAuctionAsset(auction, buyer) {
      const seller = String(auction.seller || '').replace(/^@/, '').toLowerCase();
      const recipient = String(buyer || '').replace(/^@/, '').toLowerCase();
      if (auction.category === 'Land Plot') {
        const plot = this.getPlotById(auction.assetRef);
        if (!plot || String(plot.owner || '').replace(/^@/, '').toLowerCase() !== seller) throw new Error('Auction plot ownership changed before settlement');
        plot.owner = recipient;
        if (plot.isCastle) {
          plot.castleOwner = recipient;
          plot.controller = recipient;
        }
        plot.marketListing = null;
        plot.marketSaleJobId = null;
      } else if (auction.category === 'Pre-1920 Coin') {
        const coin = this.mintLedger.flatMap(batch => batch.coins || [batch]).find(item => item.serial === auction.assetRef);
        if (!coin || String(coin.owner || '').replace(/^@/, '').toLowerCase() !== seller) throw new Error('Auction coin ownership changed before settlement');
        coin.owner = recipient;
      } else if (auction.category === 'Crown Coin') {
        const coin = this.mintLedger.flatMap(batch => batch.coins || [batch]).find(item => item.serial === auction.assetRef);
        if (!coin || coin.status !== 'owned' || String(coin.owner || '').replace(/^@/, '').toLowerCase() !== seller) {
          throw new Error('Auction Crown Coin ownership changed before settlement');
        }
        coin.owner = recipient;
      } else if (auction.category === 'Peerage Title') {
        if (this.playerTitles[seller] !== auction.assetRef) throw new Error('Auction title ownership changed before settlement');
        this.playerTitles[recipient] = this.playerTitles[seller];
        delete this.playerTitles[seller];
      } else {
        throw new Error('Unsupported auction asset type');
      }
      auction.status = 'settled';
      auction.settlementJobId = null;
    }

    async buyoutAuction(auctionId, buyerUsername) {
      await this.sweepExpiredAuctions();
      const auction = this.auctions.find(item => item.id === auctionId);
      if (!auction || auction.status !== 'active' || Date.now() >= Date.parse(auction.endsAt)) throw new Error('This auction listing has expired');
      if (!auction.buyoutPrice) throw new Error('This listing does not have an instant buyout price');
      if (auction.pendingBidJobId || auction.highestBidder) throw new Error('Buyout is unavailable after a bid has been placed');
      const buyer = String(buyerUsername || '').replace(/^@/, '').toLowerCase();
      const seller = String(auction.seller || '').replace(/^@/, '').toLowerCase();
      if (!buyer || buyer === seller || !(await this._ownsMarketplaceAsset(auction.category, auction.assetRef, seller))) {
        throw new Error('Cannot buy this listing');
      }
      const gross = Number(auction.buyoutPrice);
      const taxAmount = +(gross * CONFIG.ECONOMY.SECONDARY_MARKET_TAX_RATE).toFixed(4);
      const job = this._runAtomicDbTransaction(() => {
        const saleJob = this._enqueueMarketplaceSale({
          type: 'auction_buyout', from: buyer, to: seller, grossAmount: gross,
          sellerAmount: +(gross - taxAmount).toFixed(4), taxAmount,
          category: auction.category, assetRef: auction.assetRef,
          plotId: auction.plotId, auctionId: auction.id, atomicSwapId: this._auctionSwapId(auction)
        });
        this._recordAtomicSwapJob(this._auctionSwapId(auction), saleJob, {
          operation: 'buyout',
          buyer,
          amount: gross,
          payload: { category: auction.category, assetRef: auction.assetRef, seller }
        });
        return saleJob;
      });
      auction.status = 'buyout_pending';
      auction.settlementJobId = job.id;
      this.scheduleSave();
      return { ...auction, job: mintQueue.publicJob(job) };
    }

    async sweepExpiredAuctions() {
      if (this._auctionSweepPromise) return this._auctionSweepPromise;
      this._auctionSweepPromise = this._sweepExpiredAuctions();
      try {
        return await this._auctionSweepPromise;
      } finally {
        this._auctionSweepPromise = null;
      }
    }

    _queueAuctionRefund(auction, reason) {
      const buyer = String(auction.highestBidder || '').replace(/^@/, '').toLowerCase();
      const amount = Number(auction.currentBid) || 0;
      if (!buyer || !(amount > 0)) throw new Error('Auction has no escrowed bidder funds to refund');
      const swapId = this._auctionSwapId(auction);
      const job = this._runAtomicDbTransaction(() => {
        const refundJob = this._enqueueNumTransfer({
          type: 'auction_refund',
          from: TREASURY,
          to: buyer,
          amount,
          description: `Refund Crown Coin auction #${auction.id}`,
          snapshot: { auctionId: auction.id, atomicSwapId: swapId, previousBidder: buyer, refundAmount: amount }
        });
        this._recordAtomicSwapJob(swapId, refundJob, {
          operation: 'refund',
          buyer,
          amount,
          payload: { category: auction.category, assetRef: auction.assetRef, reason }
        });
        return refundJob;
      });
      auction.status = 'refund_pending';
      auction.settlementJobId = job.id;
      auction.settlementError = reason;
      this.scheduleSave();
      return job;
    }

    async _sweepExpiredAuctions() {
      const now = Date.now();
      for (const auction of this.auctions) {
        if (auction.status !== 'active' || !auction.endsAt || now < Date.parse(auction.endsAt)) continue;
        if (!auction.highestBidder || !(Number(auction.currentBid) > 0)) {
          auction.status = 'expired';
          this._expireAtomicSwap(this._auctionSwapId(auction));
          continue;
        }
        const seller = String(auction.seller || '').replace(/^@/, '').toLowerCase();
        const buyer = String(auction.highestBidder || '').replace(/^@/, '').toLowerCase();
        const gross = Number(auction.currentBid);
        const taxAmount = +(gross * CONFIG.ECONOMY.SECONDARY_MARKET_TAX_RATE).toFixed(4);
        const sellerAmount = +(gross - taxAmount).toFixed(4);
        let extraSteps = [];
        if (auction.category === 'Land Plot') {
          extraSteps = [{
          key: 'asset_transfer', label: `Transfer deed ${auction.assetRef} to @${buyer}`,
          operation: { accountIndex: 0, kind: 'transfer', assetId: deedAssetId(auction.assetRef), assetType: DEED_ASSET_TYPE, from: seller, to: buyer, amountUnits: 1 },
          compensate: { accountIndex: 0, kind: 'transfer', assetId: deedAssetId(auction.assetRef), assetType: DEED_ASSET_TYPE, from: buyer, to: seller, amountUnits: 1 }
          }];
        } else if (auction.category === 'Crown Coin') {
          const coin = this.mintLedger.flatMap(batch => batch.coins || [batch])
            .find(item => item.serial === auction.assetRef);
          if (!coin || !(await this._ownsMarketplaceAsset('Crown Coin', auction.assetRef, seller))) {
            const reason = 'Crown Coin is no longer held by the seller on-chain.';
            try {
              this._queueAuctionRefund(auction, reason);
            } catch (err) {
              auction.settlementError = `${reason} Escrow refund could not be queued: ${err.message}`;
              console.error(`[auction] Could not refund ${auction.id}:`, err.message);
            }
            continue;
          }
          extraSteps = [{
            key: 'asset_transfer', label: `Transfer Crown Coin ${auction.assetRef} to @${buyer}`,
            operation: { accountIndex: 0, kind: 'transfer', assetId: coin.assetId, assetType: DEED_ASSET_TYPE, from: seller, to: buyer, amountUnits: 1 },
            compensate: { accountIndex: 0, kind: 'transfer', assetId: coin.assetId, assetType: DEED_ASSET_TYPE, from: buyer, to: seller, amountUnits: 1 }
          }];
        }
        try {
          const swapId = this._auctionSwapId(auction);
          const job = this._runAtomicDbTransaction(() => {
            const settlementJob = this._enqueueNumTransfer({
              type: 'auction_settlement', from: TREASURY, to: seller, amount: sellerAmount,
              description: `Settle auction ${auction.id} to @${seller}`,
              snapshot: { previousBidder: buyer, auctionId: auction.id, atomicSwapId: swapId, category: auction.category, assetRef: auction.assetRef, grossAmount: gross, taxAmount },
              extraSteps
            });
            this._recordAtomicSwapJob(swapId, settlementJob, {
              operation: 'settlement',
              buyer,
              amount: gross,
              payload: { category: auction.category, assetRef: auction.assetRef, seller }
            });
            return settlementJob;
          });
          auction.status = 'settlement_pending';
          auction.settlementJobId = job.id;
          auction.settlementError = null;
        } catch (err) {
          auction.settlementError = err.message;
          console.error(`[auction] Could not queue settlement for ${auction.id}:`, err.message);
        }
      }
      this.scheduleSave();
      return this.auctions;
    }

}
