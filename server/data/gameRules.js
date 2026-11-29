import { CONFIG } from '../config.js';

export const TREASURY = CONFIG.CHAIN.TREASURY_USERNAME;
export const REQUIRED_CONFIRMATIONS = CONFIG.CHAIN.CONFIRMATIONS;
export const FAILED_JOB_STATUSES = new Set(['reverted', 'failed', 'revert_failed']);

export function round(n, places = 6) {
  return +(Number(n) || 0).toFixed(places);
}

export const ARMY_SILVER_PER_TILE_PER_SOLDIER = 0.01;
export const PLOT_RESOURCES = ['wood', 'iron', 'tin', 'copper', 'silver', 'gold'];
export const SIEGE_BATTLE_INTERVAL_MS = 5 * 60 * 1000;
export const RESOURCE_OFFLINE_CAP_HOURS = 72;
export const STORAGE_PER_LODGE_LEVEL = 250;
export const SOLDIER_WOOD_UPKEEP_PER_HOUR = 0.1;
export const UNIT_REQUIRED_BUILDING = { archer: 'barracks', cavalry: 'stable' };

export const EQUIPMENT_RECIPES = {
  bronze_sword: { name: 'Bronze Sword', slot: 'weapon', attack: 4, defense: 0, hpBonus: 0, health: 80, cost: { wood: 2, tin: 1, copper: 1 } },
  iron_sword: { name: 'Iron Sword', slot: 'weapon', attack: 7, defense: 0, hpBonus: 0, health: 120, cost: { wood: 2, iron: 2 } },
  bronze_mail: { name: 'Bronze Mail', slot: 'armor', attack: 0, defense: 4, hpBonus: 15, health: 100, cost: { wood: 2, tin: 2, copper: 2 } },
  iron_mail: { name: 'Iron Mail', slot: 'armor', attack: 0, defense: 7, hpBonus: 25, health: 140, cost: { wood: 2, iron: 4 } },
  bronze_helmet: { name: 'Bronze Helmet', slot: 'helmet', attack: 0, defense: 2, hpBonus: 8, health: 60, cost: { wood: 1, tin: 1, copper: 1 } },
  iron_helmet: { name: 'Iron Helmet', slot: 'helmet', attack: 0, defense: 3, hpBonus: 12, health: 90, cost: { wood: 1, iron: 2 } },
  bow: { name: 'War Bow', slot: 'weapon', attack: 3, defense: 0, hpBonus: 0, health: 70, cost: { wood: 3 } }
};

export function itemIsUsable(item) {
  return !!item && (item.health === undefined || Number(item.health) > 0);
}

export function gearStat(item, stat) {
  return itemIsUsable(item) ? Number(item?.[stat] || 0) : 0;
}

export function equippedHpBonus(soldier) {
  return ['armor', 'helmet'].reduce((sum, slot) => {
    const item = soldier?.[slot];
    return sum + (itemIsUsable(item) ? Number(item.hpBonus || 0) : 0);
  }, 0);
}

export function refreshSoldierMaxHp(soldier) {
  const baseMaxHp = Number(soldier.baseMaxHp) ||
    Math.max(1, Number(soldier.maxHp || 1) - equippedHpBonus(soldier));
  soldier.baseMaxHp = baseMaxHp;
  const previousMax = Math.max(1, Number(soldier.maxHp || baseMaxHp));
  const healthRatio = Math.max(0, Math.min(1, Number(soldier.hp || 0) / previousMax));
  soldier.maxHp = baseMaxHp + equippedHpBonus(soldier);
  soldier.hp = Math.min(soldier.maxHp, Math.round(soldier.maxHp * healthRatio));
}
