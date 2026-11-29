import { randomUUID } from 'crypto';
import { mintQueue } from '../numista/mintQueue.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { DEED_ASSET_TYPE, metadataHash, assetSprite, sha256Hex, saveDeedMetadata, readDeedMetadata } from './deedRegistry.js';
import { round, EQUIPMENT_RECIPES, refreshSoldierMaxHp } from './gameRules.js';

export class EquipmentMethods {
  craftEquipment(plotId, username, recipeKey) {
    const plot = this.getPlotById(plotId), clean = String(username || '').replace(/^@/, '').toLowerCase();
    if (!plot?.isClaimed || String(plot.owner || '').replace(/^@/, '').toLowerCase() !== clean) throw new Error('Only the plot owner can craft here');
    if (!(plot.structures || []).some(s => s.type === 'forge')) throw new Error('Build a Settlement Forge on this plot first');
    const recipe = EQUIPMENT_RECIPES[recipeKey]; if (!recipe) throw new Error('Unknown equipment recipe');
    const stock = plot.stockpile || {};
    for (const [r, n] of Object.entries(recipe.cost)) if (Number(stock[r] || 0) < n) throw new Error(`Requires ${n} ${r}`);
    Object.entries(recipe.cost).forEach(([r, n]) => stock[r] = +(Number(stock[r] || 0) - n).toFixed(3));
    const item = {
      id: randomUUID(),
      key: recipeKey,
      name: recipe.name,
      slot: recipe.slot,
      attack: recipe.attack,
      defense: recipe.defense,
      hpBonus: recipe.hpBonus,
      health: recipe.health,
      maxHealth: recipe.health,
      owner: clean,
      createdAt: new Date().toISOString()
    };
    (this.playerEquipment ||= {})[clean] ||= []; this.playerEquipment[clean].push(item); this.scheduleSave(); return { item, inventory: this.playerEquipment[clean], plot };
  }

  // Restores an item to full durability for half its crafting cost, scaled by how worn it is.
  repairEquipment(plotId, username, itemId) {
    const plot = this.getPlotById(plotId), clean = String(username || '').replace(/^@/, '').toLowerCase();
    if (!plot?.isClaimed || String(plot.owner || '').replace(/^@/, '').toLowerCase() !== clean) throw new Error('Only the plot owner can repair here');
    if (!(plot.structures || []).some(s => s.type === 'forge')) throw new Error('Build a Settlement Forge on this plot first');
    const roster = this.playerSoldiers[clean] || [];
    const armies = Array.isArray(this.playerArmies[clean]) ? this.playerArmies[clean] : [];
    let item = (this.playerEquipment?.[clean] || []).find(i => i.id === itemId);
    if (!item) {
      for (const soldier of roster) {
        const slot = ['weapon', 'armor', 'helmet'].find(s => soldier[s]?.id === itemId);
        if (!slot) continue;
        const army = armies.find(a => a.id === soldier.armyId);
        if (army && army.status !== 'idle') throw new Error('Equipment can only be repaired while its army is idle');
        item = soldier[slot];
        break;
      }
    }
    if (!item) throw new Error('Equipment not found');
    const maxHealth = Number(item.maxHealth || EQUIPMENT_RECIPES[item.key]?.health || 0);
    const missing = maxHealth - Number(item.health ?? maxHealth);
    if (!(missing > 0)) throw new Error('This equipment is already in perfect condition');
    const recipe = EQUIPMENT_RECIPES[item.key];
    const wear = missing / maxHealth;
    const cost = Object.fromEntries(Object.entries(recipe?.cost || { wood: 2 }).map(([r, n]) => [r, +Math.max(0.5, n * 0.5 * wear).toFixed(3)]));
    const stock = plot.stockpile || {};
    for (const [r, n] of Object.entries(cost)) if (Number(stock[r] || 0) < n) throw new Error(`Repair requires ${n} ${r}`);
    for (const [r, n] of Object.entries(cost)) stock[r] = +(Number(stock[r]) - n).toFixed(3);
    item.health = maxHealth;
    item.maxHealth = maxHealth;
    for (const soldier of roster) if (['weapon', 'armor', 'helmet'].some(s => soldier[s]?.id === item.id)) refreshSoldierMaxHp(soldier);
    this.scheduleSave();
    return { item, cost, plot };
  }

  getEquipment(username) { return (this.playerEquipment?.[String(username || '').replace(/^@/, '').toLowerCase()] || []); }

  _findEquipmentItem(username, itemId) {
    const inventoryItem = (this.playerEquipment?.[username] || []).find(i => i.id === itemId);
    if (inventoryItem) return inventoryItem;
    for (const soldier of this.playerSoldiers[username] || []) {
      const slot = ['weapon', 'armor', 'helmet'].find(s => soldier[s]?.id === itemId);
      if (slot) return soldier[slot];
    }
    return null;
  }

  // Records a forged weapon or armour piece on chain as a one-of-one asset owned by the forger.
  mintEquipment({ plotId, username, itemId }) {
    const plot = this.getPlotById(plotId);
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    if (!plot?.isClaimed || plot.nftState?.stage === 'pending' || String(plot.owner || '').replace(/^@/, '').toLowerCase() !== clean) {
      throw new Error('Only the owner of a confirmed plot can mint equipment');
    }
    if (!(plot.structures || []).some(s => s.type === 'forge')) throw new Error('Build a Settlement Forge on this plot first');
    if (!['live', 'simulate'].includes(chainAdapter.mode)) throw new Error(`Chain unavailable: ${chainAdapter.reason}`);
    if (mintQueue.getJobForPlot(plotId)) throw new Error('Wait for the current plot transaction to confirm before minting');
    const item = this._findEquipmentItem(clean, itemId);
    if (!item) throw new Error('Equipment not found');
    if (item.assetId) throw new Error('This equipment is already minted on chain');
    if (item.minting) throw new Error('This equipment is already being minted');

    const assetId = sha256Hex(`goldnumista:equipment:v1:${item.id}`);
    const metadata = {
      app: 'goldnumista',
      schema: 'goldnumista.equipment/v1',
      name: item.name,
      itemId: item.id,
      forgedAt: item.createdAt,
      originPlotId: plot.id,
      issuer: clean,
      recipe: item.key,
      slot: item.slot,
      attack: item.attack || 0,
      defense: item.defense || 0,
      hpBonus: item.hpBonus || 0,
      maxHealth: item.maxHealth,
      sprite: assetSprite('item', item.key)
    };
    saveDeedMetadata(assetId, metadata);
    const saved = readDeedMetadata(assetId);
    if (!saved?.verified || saved.metadataHash !== metadataHash(metadata)) throw new Error('Equipment asset metadata does not match');
    const registrationSteps = this._registrationSteps([clean]);
    try {
      const job = mintQueue.enqueue({
        type: 'equipment_mint',
        username: clean,
        plotId: plot.id,
        assetId,
        snapshot: { itemId: item.id, recipe: item.key },
        meta: { name: `${item.name} from ${plot.name}` },
        steps: [
          ...registrationSteps,
          { key: 'create', label: `Create ${item.name} asset`, operation: {
            accountIndex: 0, kind: 'create_asset', assetId, assetType: DEED_ASSET_TYPE, maxSupply: 1, metadataHash: saved.metadataHash
          } },
          { key: 'mint', label: `Mint ${item.name} to @${clean}`, operation: {
            accountIndex: 0, kind: 'mint', assetId, assetType: DEED_ASSET_TYPE, recipient: clean, amountUnits: 1
          } }
        ]
      });
      item.minting = job.id;
      this.scheduleSave();
      return { pending: true, assetId, item, metadata, job: mintQueue.publicJob(job) };
    } catch (err) {
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      throw err;
    }
  }

  equipSoldier(username, soldierId, itemId) {
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    const soldier = (this.playerSoldiers[clean] || []).find(s => s.id === soldierId);
    if (!soldier || soldier.armyId) throw new Error('Choose an unassigned soldier');
    const inventory = this.playerEquipment[clean] || [];
    const index = inventory.findIndex(i => i.id === itemId);
    if (index < 0) throw new Error('Equipment not in your inventory');
    const item = inventory[index];
    const slot = ['weapon', 'armor', 'helmet'].includes(item.slot)
      ? item.slot
      : (item.defense ? 'armor' : 'weapon');
    const previous = soldier[slot];
    if (previous) inventory.push(previous);
    inventory.splice(index, 1);
    soldier[slot] = item;
    refreshSoldierMaxHp(soldier);
    this.scheduleSave();
    return { soldier, equipment: inventory };
  }

  healSoldier(username, soldierId) { const clean = String(username || '').replace(/^@/, '').toLowerCase(), soldier = (this.playerSoldiers[clean] || []).find(s => s.id === soldierId); if (!soldier) throw new Error('Soldier not found'); if (soldier.hp >= soldier.maxHp) throw new Error('This soldier is already at full health'); const army = (Array.isArray(this.playerArmies[clean]) ? this.playerArmies[clean] : []).find(a => a.id === soldier.armyId); if (army && army.status !== 'idle') throw new Error('Soldiers can only recover while their army is idle'); const cost = 0.05, purse = Number(this.playerCoinPurses[clean] || 0); if (purse < cost) throw new Error('Healing costs 0.05 minted coin value'); this.playerCoinPurses[clean] = round(purse - cost, 6); soldier.hp = Math.min(soldier.maxHp, soldier.hp + 25); soldier.unpaidDays = 0; this.scheduleSave(); return { soldier, coinBalance: this.playerCoinPurses[clean] }; }
}
