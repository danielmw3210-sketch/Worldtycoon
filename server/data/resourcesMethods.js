import { CONFIG } from '../config.js';
import { mintQueue } from '../numista/mintQueue.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { metadataHash, assetSprite, sha256Hex, saveDeedMetadata, readDeedMetadata } from './deedRegistry.js';
import { TREASURY, PLOT_RESOURCES, RESOURCE_OFFLINE_CAP_HOURS, STORAGE_PER_LODGE_LEVEL } from './gameRules.js';

export class ResourceMethods {
  _tickPlotResources(plot, elapsedMs = null) {
    const stockpile = plot.stockpile || (plot.stockpile = { wood: 24, iron: 6, tin: 0, copper: 0, silver: 0, gold: 0 });
    const now = Date.now();
    const last = Date.parse(plot.lastResourceAt || '') || now;
    plot.lastResourceAt = new Date(now).toISOString();
    const elapsed = elapsedMs ?? Math.max(0, now - last);
    const hours = Math.min(elapsed / 3600000, RESOURCE_OFFLINE_CAP_HOURS);
    if (hours <= 0) return;
    const settlementLevel = Math.max(1, Number(plot.building?.level) || 1);
    const capacity = STORAGE_PER_LODGE_LEVEL * settlementLevel;
    const add = (resource, amount) => {
      const current = Number(stockpile[resource] || 0);
      if (current >= capacity) return;
      stockpile[resource] = +Math.min(capacity, current + amount).toFixed(9);
    };
    add('wood', 5 * hours);
    for (const structure of (plot.structures || [])) {
      if (!PLOT_RESOURCES.includes(structure.resource)) continue;
      add(structure.resource, Number(structure.outputPerHour || 0) * Math.max(1, Number(structure.level) || 1) * settlementLevel * hours);
    }
  }

  buildPlotStructure(plotId, username, structureType) {
    const plot = this.getPlotById(plotId);
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    if (!plot?.isClaimed || plot.nftState?.stage === 'pending') throw new Error('A confirmed claimed plot is required');
    if (String(plot.owner || '').replace(/^@/, '').toLowerCase() !== clean && String(plot.controller || '').toLowerCase() !== clean) throw new Error('Only the plot owner can build here');
    if (mintQueue.getJobForPlot(plotId)) throw new Error('Wait for the current plot transaction to confirm before building');
    if (plot.building?.type !== 'peasant_lodge') throw new Error('Only a Peasant Lodge plot can be developed in this game phase');
    const definitions = {
      forge: { name: 'Settlement Forge', resource: null, rate: 0, cost: { wood: 12, iron: 2 } },
      resource_mint: { name: 'Resource Mint', resource: null, rate: 0, cost: { wood: 12, iron: 2 } },
      barracks: { name: 'Barracks', resource: null, rate: 0, cost: { wood: 20, iron: 4 } },
      stable: { name: 'Stable', resource: null, rate: 0, cost: { wood: 24, iron: 6 } },
      woodcutter: { name: 'Woodcutter Camp', resource: 'wood', rate: 15, cost: { wood: 10 } },
      iron_mine: { name: 'Iron Mine', resource: 'iron', rate: 8, cost: { wood: 12 } },
      tin_mine: { name: 'Tin Mine', resource: 'tin', rate: 7, cost: { wood: 12 } },
      copper_mine: { name: 'Copper Mine', resource: 'copper', rate: 6, cost: { wood: 12 } },
      silver_mine: { name: 'Silver Mine', resource: 'silver', rate: 3.5, cost: { wood: 16, iron: 2 } },
      gold_mine: { name: 'Gold Mine', resource: 'gold', rate: 2, cost: { wood: 20, iron: 4 } }
    };
    const definition = definitions[structureType];
    if (!definition) throw new Error('Choose a valid settlement building');
    if (!plot.structures?.length) plot.structures = [{ type: 'peasant_lodge', name: 'Peasant Lodge', level: 1 }];
    const builtCount = plot.structures.filter(s => s.type !== 'peasant_lodge').length;
    if (builtCount >= Number(plot.building.level || 1)) throw new Error('Upgrade the Peasant Lodge to unlock another building plot');
    if (plot.structures.some(s => s.type === structureType)) throw new Error('This building is already on the plot');
    const stockpile = plot.stockpile || (plot.stockpile = { wood: 24, iron: 6, tin: 0, copper: 0, silver: 0, gold: 0 });
    for (const [resource, amount] of Object.entries(definition.cost)) {
      if (Number(stockpile[resource] || 0) < amount) throw new Error(`Requires ${amount} ${resource}`);
    }
    for (const [resource, amount] of Object.entries(definition.cost)) stockpile[resource] = +(stockpile[resource] - amount).toFixed(9);
    plot.structures.push({ type: structureType, name: definition.name, resource: definition.resource, outputPerHour: definition.rate, level: 1, builtAt: new Date().toISOString() });
    this.scheduleSave();
    return plot;
  }

  mintPlotMetal({ plotId, username, metal, form, weightGrams, purity }) {
    const plot = this.getPlotById(plotId);
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    if (!plot?.isClaimed || plot.nftState?.stage === 'pending' || String(plot.owner || '').replace(/^@/, '').toLowerCase() !== clean) {
      throw new Error('Only the plot owner can mint its stored metals');
    }
    if (plot.building?.type !== 'peasant_lodge') {
      throw new Error('Metal assets can only be issued from a settlement plot');
    }
    if (!(plot.structures || []).some(structure => structure.type === 'resource_mint')) {
      throw new Error('Build a Resource Mint on this plot first');
    }
    if (!['live', 'simulate'].includes(chainAdapter.mode)) throw new Error(`Chain unavailable: ${chainAdapter.reason}`);
    if (mintQueue.getJobForPlot(plotId)) {
      throw new Error('Wait for the current plot transaction to confirm before minting');
    }
    if (!['silver', 'gold'].includes(metal) || !['coin', 'bar'].includes(form)) {
      throw new Error('Choose silver or gold and a coin or bar');
    }

    const weight = Number(weightGrams);
    const stockpile = plot.stockpile || (plot.stockpile = {});
    if (!Number.isFinite(weight) || weight <= 0 || weight > 1000 || Math.abs(weight * 1000 - Math.round(weight * 1000)) > 1e-8) {
      throw new Error('Enter a weight from 0.001 to 1000 grams in increments of 0.001');
    }
    if (weight > Number(stockpile[metal] || 0)) {
      throw new Error(`Not enough ${metal} in this plot's stockpile`);
    }
    const purityValue = Number(purity);
    if (!Number.isFinite(purityValue) || purityValue < 0.5 || purityValue > 0.9999) {
      throw new Error('Purity must be between 0.5 and 0.9999');
    }
    const fineWeight = +(weight * purityValue).toFixed(3);
    const amountUnits = Math.round(fineWeight * CONFIG.CHAIN.UNITS_PER_NUM);
    if (amountUnits < 1) throw new Error('The fine metal weight is below the blockchain asset precision');

    const metadata = {
      app: 'goldnumista',
      schema: 'goldnumista.plot-metal/v1',
      name: `${metal[0].toUpperCase()}${metal.slice(1)} ${form}`,
      originPlotId: plot.id,
      plotName: plot.name,
      issuer: clean,
      metal,
      form,
      purity: purityValue,
      unit: '0.001 fine grams',
      sprite: assetSprite('resource', `${metal}_${form === 'bar' ? 'bar' : 'coin'}`)
    };
    const assetId = sha256Hex(`goldnumista:plot-metal:v2:${plot.id}:${clean}:${metal}:${form}:${purityValue}`);
    saveDeedMetadata(assetId, metadata);
    const savedMetadata = readDeedMetadata(assetId);
    if (!savedMetadata?.verified || savedMetadata.metadataHash !== metadataHash(metadata)) throw new Error('Metal asset metadata does not match');
    const assetMetadataHash = savedMetadata.metadataHash;
    const snapshot = {
      metal,
      weightGrams: weight,
      issuer: clean,
      assetId
    };

    const registrationSteps = this._registrationSteps([clean]);
    try {
      const job = mintQueue.enqueue({
        type: 'plot_metal_mint',
        username: clean,
        plotId: plot.id,
        assetId,
        snapshot,
        meta: { name: `${weight}g ${metadata.name} from ${plot.name}` },
        steps: [
          ...registrationSteps,
          {
            key: 'create',
            label: `Create owner-issued ${metal} ${form} asset`,
            operation: {
              accountIndex: 0,
              kind: 'create_asset',
              assetId,
              assetType: 'fungible',
              maxSupply: CONFIG.CHAIN.MAX_SUPPLY_UNITS,
              metadataHash: assetMetadataHash
            }
          },
          {
            key: 'mint',
            label: `Mint ${fineWeight} fine grams to @${clean}`,
            operation: {
              accountIndex: 0,
              kind: 'mint',
              assetId,
              assetType: 'fungible',
              recipient: clean,
              amountUnits
            },
            compensate: {
              accountIndex: 0,
              kind: 'transfer',
              assetId,
              assetType: 'fungible',
              from: clean,
              to: TREASURY,
              amountUnits
            }
          }
        ]
      });
      this._reservePlotStock(plot, job.id, metal, weight);
      return {
        pending: true,
        assetId,
        metal,
        form,
        weightGrams: weight,
        fineWeightGrams: fineWeight,
        issuer: clean,
        metadata,
        job: mintQueue.publicJob(job)
      };
    } catch (err) {
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      throw err;
    }
  }

  mintPlotResource({ plotId, username, resource, amount }) {
    const plot = this.getPlotById(plotId);
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    if (!plot?.isClaimed || plot.nftState?.stage === 'pending' || String(plot.owner || '').replace(/^@/, '').toLowerCase() !== clean) {
      throw new Error('Only the owner of a confirmed plot can mint its resources');
    }
    if (plot.building?.type !== 'peasant_lodge' || !(plot.structures || []).some(structure => structure.type === 'resource_mint')) {
      throw new Error('Build a Resource Mint on this settlement first');
    }
    if (!['live', 'simulate'].includes(chainAdapter.mode)) throw new Error(`Chain unavailable: ${chainAdapter.reason}`);
    if (mintQueue.getJobForPlot(plotId)) throw new Error('Wait for the current plot transaction to confirm before minting');
    if (!PLOT_RESOURCES.includes(resource)) throw new Error('Choose a valid resource');
    const quantity = Number(amount);
    const units = Math.round(quantity * CONFIG.CHAIN.UNITS_PER_NUM);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1000 ||
        !Number.isSafeInteger(units) || Math.abs(quantity * CONFIG.CHAIN.UNITS_PER_NUM - units) > 1e-8) {
      throw new Error('Enter an amount from 0.001 to 1000 in increments of 0.001');
    }
    const stockpile = plot.stockpile || (plot.stockpile = {});
    if (quantity > Number(stockpile[resource] || 0)) throw new Error(`Not enough ${resource} in this plot's stockpile`);

    const assetId = sha256Hex(`goldnumista:plot-resource:v1:${plot.id}:${clean}:${resource}`);
    const metadata = {
      app: 'goldnumista',
      schema: 'goldnumista.plot-resource/v1',
      name: `${resource[0].toUpperCase()}${resource.slice(1)} resource`,
      originPlotId: plot.id,
      issuer: clean,
      resource,
      unit: '0.001 resource units',
      sprite: assetSprite('resource', resource)
    };
    saveDeedMetadata(assetId, metadata);
    const saved = readDeedMetadata(assetId);
    if (!saved?.verified || saved.metadataHash !== metadataHash(metadata)) throw new Error('Resource asset metadata does not match');
    const registrationSteps = this._registrationSteps([clean]);
    try {
      const job = mintQueue.enqueue({
        type: 'plot_resource_mint',
        username: clean,
        plotId: plot.id,
        assetId,
        snapshot: { resource, amount: quantity },
        meta: { name: `${quantity} ${resource} from ${plot.name}` },
        steps: [
          ...registrationSteps,
          { key: 'create', label: `Create ${resource} resource asset`, operation: {
            accountIndex: 0, kind: 'create_asset', assetId, assetType: 'fungible',
            maxSupply: CONFIG.CHAIN.MAX_SUPPLY_UNITS, metadataHash: saved.metadataHash
          } },
          { key: 'mint', label: `Mint ${quantity} ${resource} to @${clean}`, operation: {
            accountIndex: 0, kind: 'mint', assetId, assetType: 'fungible', recipient: clean, amountUnits: units
          } }
        ]
      });
      this._reservePlotStock(plot, job.id, resource, quantity);
      return { pending: true, assetId, resource, amount: quantity, metadata, job: mintQueue.publicJob(job) };
    } catch (err) {
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      throw err;
    }
  }

  // Deducts stock and records the reservation in the plot so a revert refunds exactly what was taken.
  // Both journals are written synchronously: the queue first, so a crash can only leave an
  // unreserved job, which _recoverJobs reserves on restart.
  _reservePlotStock(plot, jobId, resource, amount) {
    const stockpile = plot.stockpile || (plot.stockpile = {});
    const taken = Math.min(Number(amount) || 0, Number(stockpile[resource] || 0));
    stockpile[resource] = +(Number(stockpile[resource] || 0) - taken).toFixed(9);
    (plot.mintReservations ||= {})[jobId] = { resource, amount: taken };
    this._silverAssetCache = null;
    mintQueue._saveNow();
    this.saveState();
  }
}
