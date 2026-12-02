import { CONFIG } from '../config.js';
import { mintQueue } from '../numista/mintQueue.js';
import { chainLedger } from './chainLedger.js';
import { userManager } from './users.js';
import { generateResourceDeposits, incomePerHourFor, upgradeCostFor } from './plotGrid.js';
import { TREASURY, REQUIRED_CONFIRMATIONS } from './gameRules.js';
import { NUM_ASSET_ID, CURRENCY_ASSET_TYPE, DEED_ASSET_TYPE, deedAssetId, deedMetadata, metadataHash, normalizeNum, saveDeedMetadata, readDeedMetadata, toUnits } from './deedRegistry.js';

export class SettlementMethods {
  claimPlot(plotId, username = "danie") {
    const plot = this.getPlotById(plotId);
    if (!plot) throw new Error("Plot not found");
    if (plot.nftState?.stage === 'pending' || plot.pendingJobId) {
      throw new Error(`A deed mint for this plot is already awaiting confirmation`);
    }
    if (plot.isClaimed) throw new Error(`Plot is already claimed by @${plot.owner}`);

    const cleanUsername = String(username || '').trim().toLowerCase();
    const user = userManager.getUser(cleanUsername);
    if (!user) throw new Error('Create or log in to an account before claiming land');

    const cost = Number(plot.price) || CONFIG.ECONOMY.PLOT_CLAIM_PRICE_NUM;
    const balance = chainLedger.getBalance(cleanUsername).available;
    if (balance < cost) {
      throw new Error(`Insufficient Numista Coin balance. Required: ${cost.toLocaleString()} NUM, Available: ${balance.toFixed(2)} NUM`);
    }

    // Deterministic building + immutable metadata.
    const building = this._claimBuilding(plot, cost);
    const resourceSeed = plot.id;
    const resourceDeposits = generateResourceDeposits(resourceSeed, plot.rarity);

    const assetId = deedAssetId(plot.id);
    const metadata = deedMetadata({ ...plot, buildingType: building.type });
    saveDeedMetadata(assetId, metadata);
    // Existing metadata is immutable, so a re-claimed deed keeps its original committed hash.
    const hash = readDeedMetadata(assetId)?.metadataHash || metadataHash(metadata);

    const snapshot = {
      plotId: plot.id,
      cost,
      building,
      resourceSeed,
      resourceDeposits,
      stockpile: { wood: 24, iron: 6, tin: 0, copper: 0, silver: 0, gold: 0 },
      metadataHash: hash,
      isClaimed: false,
      owner: null,
      nftState: { ...plot.nftState }
    };

    const registrationSteps = this._registrationSteps([cleanUsername, TREASURY]);
    chainLedger.lock(cleanUsername, cost);

    let job;
    try {
      job = mintQueue.enqueue({
      type: 'claim',
      username: cleanUsername,
      plotId: plot.id,
      assetId,
      requiredConfirmations: REQUIRED_CONFIRMATIONS,
      snapshot,
      meta: { name: plot.name, rarityName: plot.rarityName },
      steps: [
        ...registrationSteps,
        {
          key: 'payment',
          label: `Pay ${cost.toLocaleString()} NUM deed price`,
          operation: {
          accountIndex: 0,
          kind: 'transfer',
            assetId: NUM_ASSET_ID,
            assetType: CURRENCY_ASSET_TYPE,
            from: cleanUsername,
            to: TREASURY,
            amountUnits: toUnits(cost)
          },
          compensate: {
            kind: 'transfer',
            assetId: NUM_ASSET_ID,
            assetType: CURRENCY_ASSET_TYPE,
            from: TREASURY,
            to: cleanUsername,
            amountUnits: toUnits(cost)
          }
        },
        {
          key: 'create',
          label: 'Create deed asset (collectible, cap 1)',
          operation: {
          accountIndex: 0,
          kind: 'create_asset',
            assetId,
            assetType: DEED_ASSET_TYPE,
            maxSupply: 1,
            metadataHash: hash
          },
          compensate: null
        },
        {
          key: 'mint',
          label: 'Mint deed to owner',
          operation: {
          accountIndex: 0,
          kind: 'mint',
            assetId,
            assetType: DEED_ASSET_TYPE,
            recipient: cleanUsername,
            amountUnits: 1
          },
          compensate: {
            kind: 'transfer',
            assetId,
            assetType: DEED_ASSET_TYPE,
            from: cleanUsername,
            to: TREASURY,
            amountUnits: 1
          }
        }
      ]
      });
    } catch (err) {
      chainLedger.unlock(cleanUsername, cost);
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      throw err;
    }

    // Optimistic state: the plot is reserved while the mint confirms.
    plot.isClaimed = true;
    plot.owner = cleanUsername;
    plot.building = building;
    plot.structures = [{ type: 'peasant_lodge', name: 'Peasant Lodge', level: 1, builtAt: new Date().toISOString() }];
    plot.resourceSeed = resourceSeed;
    plot.resourceDeposits = resourceDeposits;
    plot.stockpile = { ...snapshot.stockpile };
    plot.lastResourceAt = new Date().toISOString();
    plot.pendingJobId = job.id;
    plot.nftState = {
      stage: 'pending',
      assetId,
      tokenId: assetId,
      metadataHash: hash,
      mintedAt: null,
      txHash: null,
      blockHeight: null,
      confirmations: 0,
      jobId: job.id,
      pendingSince: new Date().toISOString()
    };

    this.scheduleSave();

    return {
      plot,
      job: mintQueue.publicJob(job),
      pending: true,
      message: `Claim submitted for ${plot.name} (${plot.rarityName}). ` +
        `Deed mints on-chain and confirms after ${REQUIRED_CONFIRMATIONS} blocks.`
    };
  }

  /* ------------------------------------------------------------------ */
  /* Income properties                                                  */
  /* ------------------------------------------------------------------ */

  collectPlotIncome(plotId, username = "danie") {
    const plot = this.getPlotById(plotId);
    if (!plot || !plot.isClaimed) throw new Error("Plot is not claimed yet");
    if (plot.nftState?.stage === 'pending') {
      throw new Error("This deed is still confirming â€” income collection unlocks once it is on-chain");
    }
    if ((plot.owner || '').replace(/^@/, '').toLowerCase() !== (username || '').replace(/^@/, '').toLowerCase()) {
      throw new Error("Only the deed owner can collect this property's income");
    }

    const building = plot.building;
    if (!building || !(building.incomePerHour > 0)) {
      throw new Error("This property does not generate rental income");
    }

    const stats = building.stats || (building.stats = {});
    const accrued = Number(stats.accruedIncome) || 0;
    if (accrued <= 0.0001) throw new Error("No income accrued yet â€” check back shortly");

    let multiplier = 1;
    if (building.variableYield) {
      // Monopoly-style utility payout: two dice, 2-12, normalised around 7.
      multiplier = (this.rollD6() + this.rollD6()) / 7;
    }

    const amount = normalizeNum(Math.max(0, accrued * multiplier));
    const consumed = multiplier > 0 ? Math.min(accrued, amount / multiplier) : accrued;
    const clean = String(username || '').toLowerCase();

    const snapshot = {
      plotId: plot.id,
      accrued: consumed,
      amount,
      multiplier: +multiplier.toFixed(3),
      totalBefore: Number(stats.totalIncomeCollected) || 0
    };

    const job = this._enqueueNumTransfer({
      type: 'income',
      from: TREASURY,
      to: clean,
      amount,
      description: `Pay ${amount.toLocaleString()} NUM rental income`,
      snapshot: { ...snapshot, username: clean, plotId: plot.id },
      meta: { plotId: plot.id, name: plot.name, building: building.name }
    });

    stats.accruedIncome = +Math.max(0, accrued - consumed).toFixed(6);
    chainLedger.addPending(clean, amount);
    this.scheduleSave();

    return {
      amount,
      multiplier: +multiplier.toFixed(3),
      rolledDice: building.variableYield ? Math.round(multiplier * 7) : null,
      pending: true,
      job: mintQueue.publicJob(job),
      plot,
      walletBalance: chainLedger.getBalance(clean).available,
      message: `Collecting ${amount.toLocaleString()} NUM â€” it settles after ${REQUIRED_CONFIRMATIONS} blocks`
    };
  }

  collectAllIncome(username = "danie") {
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    const mine = this.plots.filter(p => p.isClaimed && p.nftState?.stage !== 'pending' && (p.owner || '').replace(/^@/, '').toLowerCase() === clean);
    if (!mine.length) throw new Error('No confirmed deeds owned yet');
    let total = 0; const plotAccruals = [];
    mine.forEach(p => {
      const st = p.building?.stats;
      const acc = Number(st?.accruedIncome) || 0;
      if (acc > 0.0001) {
        const mult = p.building?.variableYield ? (this.rollD6() + this.rollD6()) / 7 : 1;
        const payout = normalizeNum(acc * mult);
        const consumed = mult > 0 ? Math.min(acc, payout / mult) : acc;
        total += payout;
        plotAccruals.push({
          plotId: p.id,
          accrued: consumed,
          remainingAccrual: +Math.max(0, acc - consumed).toFixed(6),
          payout,
          totalBefore: Number(st.totalIncomeCollected) || 0
        });
      }
    });
    const amount = normalizeNum(total);
    if (!(amount > 0.0001)) throw new Error('No income accrued yet across your deeds');
    const collectedIds = plotAccruals.map(item => item.plotId);
    const job = this._enqueueNumTransfer({
      type: 'income',
      from: TREASURY,
      to: clean,
      amount,
      description: 'Collect ' + amount.toLocaleString() + ' NUM across ' + collectedIds.length + ' deeds',
      snapshot: { username: clean, amount, plotIds: collectedIds, plotAccruals },
      meta: { count: collectedIds.length, plotIds: collectedIds }
    });
    for (const saved of plotAccruals) {
      const plot = this.getPlotById(saved.plotId);
      if (plot?.building?.stats) plot.building.stats.accruedIncome = saved.remainingAccrual;
    }
    chainLedger.addPending(clean, amount);
    this.scheduleSave();
    return { amount, count: collectedIds.length, plotIds: collectedIds, pending: true, job: mintQueue.publicJob(job), walletBalance: chainLedger.getBalance(clean).available, message: 'Collecting ' + amount.toLocaleString() + ' NUM across ' + collectedIds.length + ' deeds in 1 transaction' };
  }

  upgradePlot(plotId, username = "danie") {
    const plot = this.getPlotById(plotId);
    if (!plot || !plot.isClaimed) throw new Error("Plot is not claimed yet");
    if (mintQueue.getJobForPlot(plotId)) throw new Error("A transaction for this plot is already confirming");
    if (plot.nftState?.stage === 'pending') throw new Error("This deed is still confirming");
    if ((plot.owner || '').replace(/^@/, '').toLowerCase() !== (username || '').replace(/^@/, '').toLowerCase()) {
      throw new Error("Only the deed owner can upgrade this property");
    }
    if (plot.building?.type === 'town_hall' || plot.building?.category === 'institution') {
      throw new Error("Institutional landmarks cannot be upgraded");
    }

    const building = plot.building;
    if (!building || !(building.baseIncomePerHour > 0)) {
      throw new Error("This property cannot be upgraded");
    }

    const maxLevel = CONFIG.ECONOMY.UPGRADE_MAX_LEVEL || 5;
    if (building.level >= maxLevel) throw new Error(`Property is already at max level (${maxLevel})`);

    const clean = String(username || '').toLowerCase();
    const cost = upgradeCostFor(plot.price, building.level);
    const balance = chainLedger.getBalance(clean).available;
    if (balance < cost) {
      throw new Error(`Insufficient balance to upgrade. Required: ${cost.toLocaleString()} NUM`);
    }

    const snapshot = { plotId: plot.id, levelBefore: building.level, incomeBefore: building.incomePerHour, cost };
    const registrationSteps = this._registrationSteps([clean]);
    let locked = false;
    let job;
    try {
      chainLedger.lock(clean, cost);
      locked = true;
      building.level += 1;
      building.incomePerHour = incomePerHourFor(building.baseIncomePerHour, building.level);
      if (plot.structures?.[0]?.type === 'peasant_lodge') plot.structures[0].level = building.level;

      job = mintQueue.enqueue({
        type: 'upgrade',
        username: clean,
        plotId: plot.id,
        assetId: NUM_ASSET_ID,
        requiredConfirmations: REQUIRED_CONFIRMATIONS,
        snapshot,
        meta: { name: plot.name, level: building.level },
        steps: [
          ...registrationSteps,
          {
            key: 'payment',
            label: `Pay ${cost.toLocaleString()} NUM upgrade`,
            operation: {
              accountIndex: 0,
              kind: 'transfer',
              assetId: NUM_ASSET_ID,
              assetType: CURRENCY_ASSET_TYPE,
              from: clean,
              to: TREASURY,
              amountUnits: toUnits(cost)
            },
            compensate: {
              kind: 'transfer',
              assetId: NUM_ASSET_ID,
              assetType: CURRENCY_ASSET_TYPE,
              from: TREASURY,
              to: clean,
              amountUnits: toUnits(cost)
            }
          }
        ]
      });
    } catch (err) {
      building.level = snapshot.levelBefore;
      building.incomePerHour = snapshot.incomeBefore;
      if (plot.structures?.[0]?.type === 'peasant_lodge') plot.structures[0].level = snapshot.levelBefore;
      if (locked) chainLedger.unlock(clean, cost);
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      throw err;
    }

    this.scheduleSave();

    return {
      plot,
      cost,
      level: building.level,
      incomePerHour: building.incomePerHour,
      pending: true,
      job: mintQueue.publicJob(job),
      walletBalance: chainLedger.getBalance(clean).available
    };
  }


  claimTownHallTaxes(plotId, username = "danie") {
    const plot = this.getPlotById(plotId);
    if (!plot || !plot.building || plot.building.type !== 'town_hall') {
      throw new Error("Plot does not feature a Town Hall");
    }

    const stats = plot.building.stats;
    const treasury = Number(stats.treasuryBalance) || 0;
    if (treasury <= 0) throw new Error("Town Hall treasury is currently empty");

    const clean = String(username || '').toLowerCase();
    const job = this._enqueueNumTransfer({
      type: 'town_hall',
      from: TREASURY,
      to: clean,
      amount: treasury,
      description: `Pay ${treasury.toLocaleString()} NUM municipal tax dividend`,
      snapshot: { plotId: plot.id, username: clean, treasuryBefore: treasury },
      meta: { plotId: plot.id, name: plot.name }
    });

    stats.treasuryBalance = 0;
    stats.subsidiesDistributed = (stats.subsidiesDistributed || 0) + treasury;
    chainLedger.addPending(clean, treasury);
    this.scheduleSave();

    return {
      claimedAmount: treasury,
      remainingTreasury: 0,
      pending: true,
      job: mintQueue.publicJob(job),
      newBalance: chainLedger.getBalance(clean).available
    };
  }

}
