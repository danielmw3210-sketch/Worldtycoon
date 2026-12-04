import { randomUUID } from 'crypto';
import { deriveDeterministicCoinEra } from '../numista/chainIndexer.js';
import { CONFIG } from '../config.js';
import { mintQueue } from '../numista/mintQueue.js';
import { userManager } from './users.js';
import { TREASURY } from './gameRules.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { chainLedger } from './chainLedger.js';
import { DEED_ASSET_TYPE, metadataHash, normalizeNum, readDeedMetadata, saveDeedMetadata, sha256Hex } from './deedRegistry.js';

export class CoinMethods {
  mintCoin({ metal, weightGrams, purity, mintPlotId, username }) {
    const mint = this.getPlotById(mintPlotId);
    if (!mint || !mint.isClaimed) throw new Error("Mint plot is not owned by anyone yet");
    if (mint.building?.category !== 'mint') throw new Error("Selected plot is not a mint");
    if (mint.building.metal !== metal) {
      throw new Error(`This mint strikes ${mint.building.metal}, not ${metal}`);
    }

    const weight = Number(weightGrams);
    if (!weight || weight <= 0) throw new Error("Enter a valid coin weight in grams");
    if (weight > 1000) throw new Error("Maximum single coin weight is 1000g");

    const purityValue = Math.min(0.9999, Math.max(0.5, Number(purity) || 0.999));
    const feeRate = CONFIG.ECONOMY.MINT_FEE_PER_GRAM?.[metal] ?? 0.1;
    const fee = normalizeNum(weight * feeRate);

    const admin = userManager.getUser(username);
    if (!admin) throw new Error('Admin account required');
    const owner = userManager.getUser(mint.owner);
    const payer = String(username || '').toLowerCase();
    const recipient = owner && owner.username !== payer ? owner.username : TREASURY;
    const coin = {
      id: `NUM-${metal.toUpperCase()}-${randomUUID().slice(0, 8)}`,
      metal,
      weightGrams: weight,
      purity: purityValue,
      mintPlotId: mint.id,
      mintLabel: mint.label,
      mintedBy: username,
      fee,
      createdAt: new Date().toISOString()
    };

    const job = this._enqueueNumTransfer({
      type: 'mint_issue',
      from: payer,
      to: recipient,
      amount: fee,
      description: `Minting fee Â· ${weight}g ${metal} at ${mint.label}`,
      snapshot: { coin }
    });
    return { pending: true, coin, job: mintQueue.publicJob(job) };
  }

  mintGpuCrownCoin({ username, receiveAddress, block }) {
    if (!['live', 'simulate'].includes(chainAdapter.mode)) {
      throw new Error(`Crown Coin minting is disabled: ${chainAdapter.reason}`);
    }
    const owner = String(username || '').trim().toLowerCase();
    if (!userManager.getUser(owner)) throw new Error('GPU block winner is not a Worldtycoon account');
    const rarity = block?.rarity;
    if (!rarity || !['sNUM', 'gNUM'].includes(rarity.asset) || !['silver', 'gold'].includes(rarity.metal)) {
      throw new Error('GPU block rarity data is invalid');
    }
    const serial = `CROWN-GPU-${Number(block.height)}-${String(block.seedHash).slice(0, 8)}-${String(block.nonce).slice(0, 8)}`;
    if (this.mintLedger.some(entry => (entry.coins || [entry]).some(coin => coin.serial === serial))) {
      const queued = [...mintQueue.jobs, ...mintQueue.history].find(job => job.snapshot?.coin?.serial === serial);
      if (queued) return { coin: queued.snapshot.coin, job: mintQueue.publicJob(queued) };
      throw new Error('Crown Coin serial already exists');
    }
    const coin = {
      serial,
      name: rarity.metal === 'silver'
        ? (rarity.tier.includes('Rare') ? 'Victoria Gothic Crown' : 'Crown Silver Coin')
        : (rarity.tier.includes('Legendary') ? 'Imperial Sovereign' : 'Gold Sovereign'),
      metal: rarity.metal,
      rarity: rarity.tier,
      peggedAsset: rarity.asset,
      peggedValue: Number(rarity.value),
      owner,
      receiveAddress: receiveAddress || userManager.getUser(owner)?.receiveAddress?.address || null,
      status: 'pending_mint',
      gpuBlockHeight: Number(block.height),
      numistaSeedHeight: Number(block.chainHeight),
      numistaSeedHash: String(block.seedHash).toLowerCase(),
      winningNonce: String(block.nonce).toLowerCase(),
      winningHash: String(block.hash).toLowerCase(),
      rarityRoll: Number(rarity.roll),
      rarityDigest: String(rarity.digest),
      createdAt: new Date().toISOString()
    };
    const metadata = {
      app: 'worldtycoon',
      schema: 'worldtycoon.crown-coin/v1',
      serial,
      name: coin.name,
      metal: coin.metal,
      rarity: coin.rarity,
      peggedAsset: coin.peggedAsset,
      peggedValue: coin.peggedValue,
      gpuBlockHeight: coin.gpuBlockHeight,
      numistaSeedHeight: coin.numistaSeedHeight,
      numistaSeedHash: coin.numistaSeedHash,
      winningNonce: coin.winningNonce,
      winningHash: coin.winningHash,
      rarityRoll: coin.rarityRoll,
      rarityDigest: coin.rarityDigest
    };
    const assetId = sha256Hex(`worldtycoon:crown-coin:v1:${serial}`);
    coin.assetId = assetId;
    saveDeedMetadata(assetId, metadata);
    const saved = readDeedMetadata(assetId);
    if (!saved?.verified || saved.metadataHash !== metadataHash(metadata)) {
      throw new Error('Crown Coin metadata could not be verified');
    }
    const registrationSteps = this._registrationSteps([owner]);
    try {
      const job = mintQueue.enqueue({
        type: 'gpu_crown_mint',
        username: owner,
        assetId,
        snapshot: { coin },
        meta: { name: `${coin.rarity} · ${coin.name}` },
        steps: [
          ...registrationSteps,
          { key: 'create', label: `Create Crown Coin ${serial}`, operation: {
            accountIndex: 0, kind: 'create_asset', assetId, assetType: DEED_ASSET_TYPE,
            maxSupply: 1, metadataHash: saved.metadataHash
          } },
          { key: 'mint', label: `Mint Crown Coin ${serial} to @${owner}`, operation: {
            accountIndex: 0, kind: 'mint', assetId, assetType: DEED_ASSET_TYPE,
            recipient: owner, amountUnits: 1
          } }
        ]
      });
      return { coin, job: mintQueue.publicJob(job) };
    } catch (err) {
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      throw err;
    }
  }

  async meltCrownCoin({ username, serial }) {
    const owner = String(username || '').trim().toLowerCase();
    const coin = this.mintLedger.flatMap(entry => entry.coins || [entry]).find(item => item.serial === String(serial || ''));
    if (!coin || coin.status !== 'owned' || String(coin.owner || '').toLowerCase() !== owner) throw new Error('Crown Coin is not available in your inventory');
    if (this.auctions.some(auction => ['active', 'buyout_pending', 'settlement_pending'].includes(auction.status) &&
      auction.category === 'Crown Coin' && auction.assetRef === coin.serial)) {
      throw new Error('Remove this Crown Coin from its active auction before melting it');
    }
    if (!['sNUM', 'gNUM'].includes(coin.peggedAsset) || !Number.isFinite(Number(coin.peggedValue))) throw new Error('Crown Coin has no valid pegged redemption value');
    coin.status = 'melt_pending';
    if (!this.saveState()) {
      coin.status = 'owned';
      throw new Error('Could not persist the Crown Coin melt reservation');
    }
    let registrationSteps = [];
    let job = null;
    try {
      const metadata = readDeedMetadata(coin.assetId);
      const asset = await chainAdapter.getAsset(coin.assetId);
      const onChainMetadataHash = asset?.metadataHash || asset?.metadata_hash;
      if (!metadata?.verified || !asset || onChainMetadataHash !== metadata.metadataHash) {
        throw new Error('Crown Coin on-chain metadata could not be verified');
      }
      if (Number(await chainAdapter.getAssetBalance(coin.assetId, owner)) < 1) throw new Error('You no longer hold this Crown Coin on-chain');
      registrationSteps = this._registrationSteps([owner, TREASURY]);
      job = mintQueue.enqueue({
        type: 'crown_coin_melt',
        username: owner,
        assetId: coin.assetId,
        snapshot: { serial: coin.serial, username: owner, asset: coin.peggedAsset, amount: Number(coin.peggedValue), bridgeVersion: 1 },
        meta: { name: `Melt ${coin.serial} to ${coin.peggedAsset}` },
        steps: [
          ...registrationSteps,
          { key: 'lock', label: `Lock ${coin.serial} in Crown Treasury`, operation: {
            accountIndex: 0, kind: 'transfer', assetId: coin.assetId, assetType: DEED_ASSET_TYPE,
            from: owner, to: TREASURY, amountUnits: 1
          }, compensate: {
            accountIndex: 0, kind: 'transfer', assetId: coin.assetId, assetType: DEED_ASSET_TYPE,
            from: TREASURY, to: owner, amountUnits: 1
          } }
        ]
      });
      coin.status = 'melt_pending';
      coin.pendingJobId = job.id;
      if (!this.saveState() || !mintQueue._saveNow()) {
        throw new Error('Could not persist the Crown Coin melt job');
      }
      return { pending: true, amount: Number(coin.peggedValue), asset: coin.peggedAsset, job: mintQueue.publicJob(job) };
    } catch (err) {
      if (job) {
        mintQueue.jobs = mintQueue.jobs.filter(item => item.id !== job.id);
        mintQueue.history = mintQueue.history.filter(item => item.id !== job.id);
        mintQueue._saveNow();
      }
      coin.status = 'owned';
      delete coin.pendingJobId;
      this.saveState();
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      throw err;
    }
  }

  async mintCrownCoinFromPegged({ username, serial }) {
    const recipient = String(username || '').trim().toLowerCase();
    const coin = this.mintLedger.flatMap(entry => entry.coins || [entry]).find(item => item.serial === String(serial || ''));
    if (!coin || coin.status !== 'locked' || String(coin.owner || '').toLowerCase() !== TREASURY) {
      throw new Error('Crown Treasury has no locked coin with that serial');
    }
    const asset = coin.peggedAsset;
    const amount = Number(coin.peggedValue);
    const balance = chainLedger.getPeggedBalance(recipient);
    if (!(amount > 0) || balance[asset] < amount) throw new Error(`Insufficient ${asset} balance for this Crown Coin`);
    coin.status = 'withdraw_pending';
    coin.pendingOwner = recipient;
    if (!this.saveState()) {
      coin.status = 'locked';
      delete coin.pendingOwner;
      throw new Error('Could not persist the Crown Coin withdrawal reservation');
    }
    let registrationSteps = [];
    let job = null;
    try {
      const metadata = readDeedMetadata(coin.assetId);
      const onChainAsset = await chainAdapter.getAsset(coin.assetId);
      const onChainMetadataHash = onChainAsset?.metadataHash || onChainAsset?.metadata_hash;
      if (!metadata?.verified || !onChainAsset || onChainMetadataHash !== metadata.metadataHash) {
        throw new Error('Crown Coin on-chain metadata could not be verified');
      }
      if (Number(await chainAdapter.getAssetBalance(coin.assetId, TREASURY)) < 1) {
        throw new Error('Crown Coin is not held by the Crown Treasury on-chain');
      }
      registrationSteps = this._registrationSteps([recipient, TREASURY]);
      job = mintQueue.enqueue({
        type: 'crown_coin_withdraw',
        username: recipient,
        assetId: coin.assetId,
        snapshot: { serial: coin.serial, username: recipient, asset, amount, bridgeVersion: 1 },
        meta: { name: `Withdraw ${coin.serial} using ${asset}` },
        steps: [
          ...registrationSteps,
          { key: 'withdraw', label: `Transfer ${coin.serial} to @${recipient}`, operation: {
            accountIndex: 0, kind: 'transfer', assetId: coin.assetId, assetType: DEED_ASSET_TYPE,
            from: TREASURY, to: recipient, amountUnits: 1
          }, compensate: {
            accountIndex: 0, kind: 'transfer', assetId: coin.assetId, assetType: DEED_ASSET_TYPE,
            from: recipient, to: TREASURY, amountUnits: 1
          } }
        ]
      });
      coin.pendingJobId = job.id;
      if (!this.saveState() || !mintQueue._saveNow()) {
        throw new Error('Could not persist the Crown Coin withdrawal job');
      }
      chainLedger.reserveCrownCoinWithdrawal(job.id, coin.serial, recipient, asset, amount);
      return { pending: true, amount, asset, coin: { serial: coin.serial, name: coin.name }, job: mintQueue.publicJob(job) };
    } catch (err) {
      if (job) {
        const transaction = chainLedger.getCrownBridgeTransaction(job.id);
        if (transaction?.state === 'reserved') {
          chainLedger.refundCrownCoinWithdrawal(job.id, coin.serial, recipient, asset, amount);
        }
        mintQueue.jobs = mintQueue.jobs.filter(item => item.id !== job.id);
        mintQueue.history = mintQueue.history.filter(item => item.id !== job.id);
        mintQueue._saveNow();
      }
      coin.status = 'locked';
      delete coin.pendingJobId;
      delete coin.pendingOwner;
      this.saveState();
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      throw err;
    }
  }

  getCrownTreasuryStats() {
    const reserves = { sNUM: 0, gNUM: 0 };
    const coins = this.mintLedger.flatMap(entry => entry.coins || [entry]);
    for (const coin of coins) {
      if (coin.status !== 'locked' || String(coin.owner || '').toLowerCase() !== TREASURY) continue;
      if (coin.peggedAsset in reserves) reserves[coin.peggedAsset] += Number(coin.peggedValue) || 0;
    }
    return {
      circulating: chainLedger.getPeggedSupply(),
      reserves,
      mintedCrownCoins: coins.filter(coin => coin.gpuBlockHeight && coin.status !== 'pending_mint').length,
      pendingCrownCoins: coins.filter(coin => coin.gpuBlockHeight && coin.status === 'pending_mint').length
    };
  }


 mintPreDecimalAssortment({ amountNum, mintPlotId, username }) { const payer = String(username || "").toLowerCase(); if (!payer) throw new Error("Sign in required"); const amount = Number(amountNum); if (!amount || amount < 0.05 || amount > 10000) throw new Error("Enter 0.05 to 10,000 NUM (1 NUM = 1 Pre-Decimal Pound = 20s)"); const mint = mintPlotId ? this.getPlotById(mintPlotId) : null; const COINS = [{ key: "gold_guinea", name: "Gold Guinea (21s)", farthings: 1008, weightG: 7.988, metal: "gold", purity: 0.9167, w: 8 }, { key: "gold_sovereign", name: "Gold Sovereign (20s)", farthings: 960, weightG: 7.988, metal: "gold", purity: 0.9167, w: 24 }, { key: "gold_half_sovereign", name: "Gold Half Sovereign (10s)", farthings: 480, weightG: 3.994, metal: "gold", purity: 0.9167, w: 18 }, { key: "silver_crown", name: "Silver Crown (5s)", farthings: 240, weightG: 28.28, metal: "silver", purity: 0.925, w: 12 }, { key: "silver_half_crown", name: "Silver Half Crown (2s 6d)", farthings: 120, weightG: 14.14, metal: "silver", purity: 0.925, w: 14 }, { key: "silver_florin", name: "Silver Florin (2s)", farthings: 96, weightG: 11.31, metal: "silver", purity: 0.925, w: 12 }, { key: "silver_shilling", name: "Silver Shilling (1s)", farthings: 48, weightG: 5.66, metal: "silver", purity: 0.925, w: 12 }, { key: "silver_sixpence", name: "Silver Sixpence (6d)", farthings: 24, weightG: 2.83, metal: "silver", purity: 0.925, w: 10 }, { key: "silver_threepence", name: "Silver Threepence (3d)", farthings: 12, weightG: 1.41, metal: "silver", purity: 0.925, w: 8 }, { key: "bronze_penny", name: "Bronze Penny (1d)", farthings: 4, weightG: 9.45, metal: "bronze", purity: 0.95, w: 4 }, { key: "bronze_halfpenny", name: "Bronze Halfpenny (1/2d)", farthings: 2, weightG: 5.67, metal: "bronze", purity: 0.95, w: 2 }, { key: "bronze_farthing", name: "Bronze Farthing (1/4d)", farthings: 1, weightG: 2.83, metal: "bronze", purity: 0.95, w: 1 }]; let rem = Math.round(amount * 960); const counts = new Map(); while (rem > 0) { const ok = COINS.filter(c => c.farthings <= rem); const tw = ok.reduce((s, c) => s + c.w, 0); let r = Math.random() * tw, acc = 0, pick = ok.at(0); for (const c of ok) { acc += c.w; if (r <= acc) { pick = c; break; } } rem -= pick.farthings; counts.set(pick.key, (counts.get(pick.key) || 0) + 1); } const assortment = COINS.filter(c => counts.has(c.key)).map(c => { const count = counts.get(c.key); return { key: c.key, name: c.name, count, metal: c.metal, purity: c.purity, weightGrams: +(c.weightG * count).toFixed(3), valueNum: +((c.farthings * count) / 960).toFixed(6) }; }); const ERAS = [{ rarity: "Common", badge: "common", mult: 1, w: 60, picks: [{ year: 1918, ruler: "George V" }, { year: 1915, ruler: "George V" }, { year: 1911, ruler: "George V (Coronation)" }, { year: 1907, ruler: "Edward VII" }, { year: 1899, ruler: "Victoria (Veiled Head)" }] }, { rarity: "Uncommon", badge: "uncommon", mult: 1.5, w: 24, picks: [{ year: 1887, ruler: "Victoria (Golden Jubilee)" }, { year: 1872, ruler: "Victoria (Young Head)" }, { year: 1853, ruler: "Victoria (Young Head)" }] }, { rarity: "Rare", badge: "rare", mult: 3, w: 11, picks: [{ year: 1831, ruler: "William IV" }, { year: 1826, ruler: "George IV" }, { year: 1821, ruler: "George IV (Laureate)" }] }, { rarity: "Ultra Rare", badge: "ultra_rare", mult: 7, w: 4, picks: [{ year: 1817, ruler: "George III (Bull Head)" }, { year: 1797, ruler: "George III (Soho Mint)" }, { year: 1787, ruler: "George III (Spade)" }] }, { rarity: "Mythic", badge: "mythic", mult: 20, w: 1, picks: [{ year: 1703, ruler: "Queen Anne (VIGO)" }, { year: 1694, ruler: "William & Mary" }, { year: 1663, ruler: "Charles II (First Milled)" }] }]; const mintedCoins = []; const batchId = "PRE-1920-" + randomUUID(); let seq = this.mintLedger.length * 100 + 1; for (const item of assortment) { for (let k = 0; k < item.count; k++) { const pk = deriveDeterministicCoinEra(payer + ":" + Date.now(), seq); const era = pk; mintedCoins.push({ serial: "COIN-" + pk.year + "-" + batchId.slice(-8) + "-" + String(seq++).padStart(6, "0"), name: item.name, year: pk.year, ruler: pk.ruler, rarity: era.rarity, badge: era.badge, collectorMult: era.mult, metal: item.metal, purity: item.purity, weightGrams: +(item.weightGrams / item.count).toFixed(3), faceValueNum: +(item.valueNum / item.count).toFixed(6), owner: payer }); } } const batch = { id: batchId, era: "Pre-1920 British Pre-Decimal (1 NUM = 20s)", amountNum: +((Math.round(amount * 960)) / 960).toFixed(6), mintPlotId: mint?.id || "ROYAL_MINT_LONDON", mintLabel: mint?.label || "Royal Mint (Pre-1920 Standard)", mintedBy: payer, assortment, coins: mintedCoins, createdAt: new Date().toISOString() }; const mintOwner = mint && mint.isClaimed && mint.owner && String(mint.owner).toLowerCase() !== payer ? String(mint.owner).toLowerCase() : null; const ownerCut = mintOwner ? +(batch.amountNum * 0.10).toFixed(4) : 0; const vaultCut = +(batch.amountNum - ownerCut).toFixed(4); if (ownerCut > 0) this._enqueueNumTransfer({ type: "mint_commission", from: payer, to: mintOwner, amount: ownerCut, description: "10% Royal Mint Commission - " + batch.id }); const job = this._enqueueNumTransfer({ type: "predecimal_mint", from: payer, to: TREASURY, amount: vaultCut, description: "Pre-1920 Mint - " + batch.amountNum + " NUM", snapshot: { coin: batch } }); return { pending: true, batch, assortment, coins: mintedCoins, job: mintQueue.publicJob(job) }; }
  getMintLedger(limit = 100) {
    return this.mintLedger.slice(0, limit);
  }

}
