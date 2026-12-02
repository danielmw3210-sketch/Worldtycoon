import { randomUUID } from 'crypto';
import { deriveDeterministicCoinEra } from '../numista/chainIndexer.js';
import { CONFIG } from '../config.js';
import { mintQueue } from '../numista/mintQueue.js';
import { userManager } from './users.js';
import { TREASURY } from './gameRules.js';
import { normalizeNum } from './deedRegistry.js';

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


 mintPreDecimalAssortment({ amountNum, mintPlotId, username }) { const payer = String(username || "").toLowerCase(); if (!payer) throw new Error("Sign in required"); const amount = Number(amountNum); if (!amount || amount < 0.05 || amount > 10000) throw new Error("Enter 0.05 to 10,000 NUM (1 NUM = 1 Pre-Decimal Pound = 20s)"); const mint = mintPlotId ? this.getPlotById(mintPlotId) : null; const COINS = [{ key: "gold_guinea", name: "Gold Guinea (21s)", farthings: 1008, weightG: 7.988, metal: "gold", purity: 0.9167, w: 8 }, { key: "gold_sovereign", name: "Gold Sovereign (20s)", farthings: 960, weightG: 7.988, metal: "gold", purity: 0.9167, w: 24 }, { key: "gold_half_sovereign", name: "Gold Half Sovereign (10s)", farthings: 480, weightG: 3.994, metal: "gold", purity: 0.9167, w: 18 }, { key: "silver_crown", name: "Silver Crown (5s)", farthings: 240, weightG: 28.28, metal: "silver", purity: 0.925, w: 12 }, { key: "silver_half_crown", name: "Silver Half Crown (2s 6d)", farthings: 120, weightG: 14.14, metal: "silver", purity: 0.925, w: 14 }, { key: "silver_florin", name: "Silver Florin (2s)", farthings: 96, weightG: 11.31, metal: "silver", purity: 0.925, w: 12 }, { key: "silver_shilling", name: "Silver Shilling (1s)", farthings: 48, weightG: 5.66, metal: "silver", purity: 0.925, w: 12 }, { key: "silver_sixpence", name: "Silver Sixpence (6d)", farthings: 24, weightG: 2.83, metal: "silver", purity: 0.925, w: 10 }, { key: "silver_threepence", name: "Silver Threepence (3d)", farthings: 12, weightG: 1.41, metal: "silver", purity: 0.925, w: 8 }, { key: "bronze_penny", name: "Bronze Penny (1d)", farthings: 4, weightG: 9.45, metal: "bronze", purity: 0.95, w: 4 }, { key: "bronze_halfpenny", name: "Bronze Halfpenny (1/2d)", farthings: 2, weightG: 5.67, metal: "bronze", purity: 0.95, w: 2 }, { key: "bronze_farthing", name: "Bronze Farthing (1/4d)", farthings: 1, weightG: 2.83, metal: "bronze", purity: 0.95, w: 1 }]; let rem = Math.round(amount * 960); const counts = new Map(); while (rem > 0) { const ok = COINS.filter(c => c.farthings <= rem); const tw = ok.reduce((s, c) => s + c.w, 0); let r = Math.random() * tw, acc = 0, pick = ok.at(0); for (const c of ok) { acc += c.w; if (r <= acc) { pick = c; break; } } rem -= pick.farthings; counts.set(pick.key, (counts.get(pick.key) || 0) + 1); } const assortment = COINS.filter(c => counts.has(c.key)).map(c => { const count = counts.get(c.key); return { key: c.key, name: c.name, count, metal: c.metal, purity: c.purity, weightGrams: +(c.weightG * count).toFixed(3), valueNum: +((c.farthings * count) / 960).toFixed(6) }; }); const ERAS = [{ rarity: "Common", badge: "common", mult: 1, w: 60, picks: [{ year: 1918, ruler: "George V" }, { year: 1915, ruler: "George V" }, { year: 1911, ruler: "George V (Coronation)" }, { year: 1907, ruler: "Edward VII" }, { year: 1899, ruler: "Victoria (Veiled Head)" }] }, { rarity: "Uncommon", badge: "uncommon", mult: 1.5, w: 24, picks: [{ year: 1887, ruler: "Victoria (Golden Jubilee)" }, { year: 1872, ruler: "Victoria (Young Head)" }, { year: 1853, ruler: "Victoria (Young Head)" }] }, { rarity: "Rare", badge: "rare", mult: 3, w: 11, picks: [{ year: 1831, ruler: "William IV" }, { year: 1826, ruler: "George IV" }, { year: 1821, ruler: "George IV (Laureate)" }] }, { rarity: "Ultra Rare", badge: "ultra_rare", mult: 7, w: 4, picks: [{ year: 1817, ruler: "George III (Bull Head)" }, { year: 1797, ruler: "George III (Soho Mint)" }, { year: 1787, ruler: "George III (Spade)" }] }, { rarity: "Mythic", badge: "mythic", mult: 20, w: 1, picks: [{ year: 1703, ruler: "Queen Anne (VIGO)" }, { year: 1694, ruler: "William & Mary" }, { year: 1663, ruler: "Charles II (First Milled)" }] }]; const mintedCoins = []; const batchId = "PRE-1920-" + randomUUID(); let seq = this.mintLedger.length * 100 + 1; for (const item of assortment) { for (let k = 0; k < item.count; k++) { const pk = deriveDeterministicCoinEra(payer + ":" + Date.now(), seq); const era = pk; mintedCoins.push({ serial: "COIN-" + pk.year + "-" + batchId.slice(-8) + "-" + String(seq++).padStart(6, "0"), name: item.name, year: pk.year, ruler: pk.ruler, rarity: era.rarity, badge: era.badge, collectorMult: era.mult, metal: item.metal, purity: item.purity, weightGrams: +(item.weightGrams / item.count).toFixed(3), faceValueNum: +(item.valueNum / item.count).toFixed(6), owner: payer }); } } const batch = { id: batchId, era: "Pre-1920 British Pre-Decimal (1 NUM = 20s)", amountNum: +((Math.round(amount * 960)) / 960).toFixed(6), mintPlotId: mint?.id || "ROYAL_MINT_LONDON", mintLabel: mint?.label || "Royal Mint (Pre-1920 Standard)", mintedBy: payer, assortment, coins: mintedCoins, createdAt: new Date().toISOString() }; const mintOwner = mint && mint.isClaimed && mint.owner && String(mint.owner).toLowerCase() !== payer ? String(mint.owner).toLowerCase() : null; const ownerCut = mintOwner ? +(batch.amountNum * 0.10).toFixed(4) : 0; const vaultCut = +(batch.amountNum - ownerCut).toFixed(4); if (ownerCut > 0) this._enqueueNumTransfer({ type: "mint_commission", from: payer, to: mintOwner, amount: ownerCut, description: "10% Royal Mint Commission - " + batch.id }); const job = this._enqueueNumTransfer({ type: "predecimal_mint", from: payer, to: TREASURY, amount: vaultCut, description: "Pre-1920 Mint - " + batch.amountNum + " NUM", snapshot: { coin: batch } }); return { pending: true, batch, assortment, coins: mintedCoins, job: mintQueue.publicJob(job) }; }
  getMintLedger(limit = 100) {
    return this.mintLedger.slice(0, limit);
  }

}
