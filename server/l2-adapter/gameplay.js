import { randomUUID } from 'node:crypto';
import { CONFIG } from '../config.js';
import { generateGridPlots, rollBuildingDeterministic, incomePerHourFor, upgradeCostFor } from '../data/plotGrid.js';
import {
  EQUIPMENT_RECIPES, PLOT_RESOURCES, RESOURCE_OFFLINE_CAP_HOURS,
  STORAGE_PER_LODGE_LEVEL, refreshSoldierMaxHp
} from '../data/gameRules.js';

const RESOURCES = [...PLOT_RESOURCES];
const RESOURCE_BUILDINGS = {
  forge: { name: 'Settlement Forge', cost: { wood: 12, iron: 2 } },
  resource_mint: { name: 'Resource Mint', cost: { wood: 12, iron: 2 } },
  barracks: { name: 'Barracks', cost: { wood: 20, iron: 4 } },
  stable: { name: 'Stable', cost: { wood: 24, iron: 6 } },
  woodcutter: { name: 'Woodcutter Camp', resource: 'wood', rate: 15, cost: { wood: 10 } },
  iron_mine: { name: 'Iron Mine', resource: 'iron', rate: 8, cost: { wood: 12 } },
  tin_mine: { name: 'Tin Mine', resource: 'tin', rate: 7, cost: { wood: 12 } },
  copper_mine: { name: 'Copper Mine', resource: 'copper', rate: 6, cost: { wood: 12 } },
  silver_mine: { name: 'Silver Mine', resource: 'silver', rate: 3.5, cost: { wood: 16, iron: 2 } },
  gold_mine: { name: 'Gold Mine', resource: 'gold', rate: 2, cost: { wood: 20, iron: 4 } }
};
const UNITS = {
  levy: { name: 'Levy Spearman', price: 1, attack: 3, defense: 2, hp: 100, speed: 1 },
  archer: { name: 'Bowman', price: 3, attack: 5, defense: 1, hp: 75, speed: 1 },
  cavalry: { name: 'Light Cavalry', price: 8, attack: 8, defense: 4, hp: 140, speed: 2 }
};
const PEERAGES = {
  baron: { title: 'Baron / Baroness', price: 10 },
  viscount: { title: 'Viscount / Viscountess', price: 25 },
  earl: { title: 'Earl / Countess', price: 50 },
  marquess: { title: 'Marquess / Marchioness', price: 100 },
  duke: { title: 'Duke / Duchess', price: 250 },
  elector: { title: 'Sovereign Elector', price: 500 }
};
const round = (value, places = 6) => +Number(value || 0).toFixed(places);
const clean = value => String(value || '').replace(/^@/, '').trim().toLowerCase();
const ownerName = plot => plot?.ownerName || null;
const toAtomic = value => {
  const text = String(value);
  if (!/^\d+(?:\.\d{1,12})?$/.test(text)) throw new Error('Enter a valid L2-NUM amount');
  const [whole, fraction = ''] = text.split('.');
  return (BigInt(whole) * 10n ** 12n + BigInt(fraction.padEnd(12, '0') || '0')).toString();
};

function assertAmount(value, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < min || amount > max) throw new Error('Enter a valid positive amount');
  return amount;
}

function publicPlot(plot) {
  return {
    ...plot,
    owner: plot.ownerName ? `@${plot.ownerName}` : null,
    controller: plot.controllerName ? `@${plot.controllerName}` : plot.controller || null
  };
}

export class L2GameplayAdapter {
  constructor({ client }) {
    this.client = client;
    this.plots = generateGridPlots();
    this.plotById = new Map(this.plots.map(plot => [plot.id, plot]));
  }

  async #docs(namespace) {
    const docs = await this.client.request(`/api/l2/game/docs/${namespace}`);
    return new Map((Array.isArray(docs) ? docs : []).map(doc => [doc.id, doc]));
  }

  async #doc(namespace, id) {
    try {
      return await this.client.request(`/api/l2/game/docs/${namespace}/${encodeURIComponent(id)}`);
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  async #balance(address) {
    const response = await this.client.request('/', {
      method: 'POST',
      body: { jsonrpc: '2.0', id: 1, method: 'getBalance', params: [address] }
    });
    return BigInt(response.result?.value || '0');
  }

  async #commit(username, address, action, payload, docs, transfers = [], nftSwaps = []) {
    const patch = Object.entries(docs).map(([key, doc]) => {
      const [ns, id] = key.split(':');
      return { ns, id, doc };
    });
    const result = await this.client.gameAction(username, action, payload, patch, transfers, nftSwaps);
    if (result.status === 'failed' || result.result?.err) {
      throw new Error(result.err || result.result?.err || 'L2 gameplay transaction failed');
    }
    return { signature: result.signature, slot: result.slot || result.result?.slot || null };
  }

  #basePlot(id) {
    const plot = this.plotById.get(id);
    if (!plot) throw new Error('Plot not found');
    return structuredClone(plot);
  }

  async #plots() {
    const stored = await this.#docs('plots');
    return this.plots.map(plot => ({ ...plot, ...(stored.get(plot.id) || {}) }));
  }

  #tickPlot(plot, now = Date.now()) {
    const stockpile = plot.stockpile || (plot.stockpile = Object.fromEntries(RESOURCES.map(resource => [resource, 0])));
    const previous = Date.parse(plot.lastResourceAt || '') || now;
    const hours = Math.min(Math.max(0, now - previous) / 3600000, RESOURCE_OFFLINE_CAP_HOURS);
    plot.lastResourceAt = new Date(now).toISOString();
    if (hours > 0) {
      const level = Math.max(1, Number(plot.building?.level) || 1);
      const capacity = STORAGE_PER_LODGE_LEVEL * level;
      const add = (resource, amount) => {
        stockpile[resource] = round(Math.min(capacity, Number(stockpile[resource] || 0) + amount), 9);
      };
      add('wood', 5 * hours);
      for (const structure of plot.structures || []) {
        if (RESOURCES.includes(structure.resource)) {
          add(structure.resource, Number(structure.outputPerHour || 0) *
            Math.max(1, Number(structure.level) || 1) * level * hours);
        }
      }
    }

    const building = plot.building;
    if (building && Number(building.incomePerHour) > 0) {
      building.stats ||= {};
      const last = Date.parse(building.stats.lastIncomeAt || '') || now;
      const accruedHours = Math.min(Math.max(0, now - last) / 3600000,
        Number(CONFIG.ECONOMY.INCOME_ACCRUAL_CAP_HOURS) || 24);
      const cap = Number(building.incomePerHour) * (Number(CONFIG.ECONOMY.INCOME_ACCRUAL_CAP_HOURS) || 24);
      building.stats.accruedIncome = round(Math.min(cap,
        Number(building.stats.accruedIncome || 0) + Number(building.incomePerHour) * accruedHours), 6);
      building.stats.lastIncomeAt = new Date(now).toISOString();
    }
  }

  async #plot(id) {
    const base = this.#basePlot(id);
    const saved = await this.#doc('plots', id);
    return { ...base, ...(saved || {}) };
  }

  async read(req, username, address) {
    const path = new URL(req.originalUrl || req.path, 'http://l2').pathname;
    if (path === '/api/plots') {
      const plots = (await this.#plots()).map(publicPlot);
      const claimedPlots = plots.filter(plot => plot.isClaimed).length;
      return { plots, totalPlots: plots.length, claimedPlots, pendingPlots: 0 };
    }
    const plotMatch = path.match(/^\/api\/plots\/([^/]+)$/);
    if (plotMatch) return { plot: publicPlot(await this.#plot(decodeURIComponent(plotMatch[1]))), job: null };
    if (path === '/api/account' || path === '/api/account/deeds') {
      const profile = await this.#doc('players', address) || { username, title: null };
      const plots = (await this.#plots()).filter(plot => plot.ownerName === username);
      return path.endsWith('/deeds')
        ? { username, deeds: plots, deedCount: plots.length }
        : { account: { username, role: 'user', title: profile.title || null, wallet: await this.client.ensureRegistered(username) }, deeds: plots, deedCount: plots.length };
    }
    if (path === '/api/army') {
      const [profile, soldiers, armies] = await Promise.all([
        this.#doc('players', address), this.#doc('soldiers', address), this.#doc('armies', address)
      ]);
      return { army: { username, peerage: profile?.title || null, unlocked: !!profile?.title, soldiers: soldiers?.items || [], armies: armies?.items || [], coinBalance: Number(profile?.coinBalance || 0), units: this.#unitCounts(soldiers?.items || []), battles: [] } };
    }
    if (path === '/api/soldiers') {
      const [soldiers, equipment, armies] = await Promise.all([
        this.#doc('soldiers', address), this.#doc('equipment', address), this.#doc('armies', address)
      ]);
      return { soldiers: soldiers?.items || [], equipment: equipment?.items || [], army: { armies: armies?.items || [] } };
    }
    if (path === '/api/army/marches') return { marches: [] };
    if (path === '/api/guilds') return { guilds: await this.#guildViews(), foundingFeeNum: Number(CONFIG.GUILDS.FOUNDING_FEE_NUM) || 0 };
    const guildMatch = path.match(/^\/api\/guilds\/([^/]+)$/);
    if (guildMatch) return { guild: await this.#guildView(decodeURIComponent(guildMatch[1])) };
    if (path === '/api/wars') {
      const wars = [...(await this.#docs('wars')).values()]
        .filter(war => [war.attacker, war.defender].some(party =>
          party?.type === 'player' ? party.id === address :
            party?.type === 'guild' && (party.members || []).some(member => member.address === address)));
      return { wars };
    }
    if (path === '/api/treaties') return { treaties: [] };
    if (path === '/api/leaderboard') return { players: await this.#leaderboard() };
    if (path === '/api/auctions') return { auctions: [...(await this.#docs('listings')).values()] };
    if (path === '/api/coins/pegged-balances') {
      const profile = await this.#doc('players', address);
      return { balances: { sNUM: Number(profile?.sNUM || 0), gNUM: Number(profile?.gNUM || 0) } };
    }
    if (path === '/api/coins/pegged-market') return { listings: [...(await this.#docs('listings')).values()].filter(listing => listing.asset === 'sNUM' || listing.asset === 'gNUM') };
    if (path === '/api/mints/my-coins') return { coins: [...(await this.#docs('coins')).values()].filter(coin => coin.owner === address), gameCoinBalance: Number((await this.#doc('players', address))?.coinBalance || 0), yieldBonus: 0 };
    if (path === '/api/mints') return { mints: [...(await this.#docs('coins')).values()].slice(0, 100) };
    return null;
  }

  #unitCounts(soldiers) {
    return soldiers.reduce((counts, soldier) => {
      if (Object.hasOwn(counts, soldier.type)) counts[soldier.type] += 1;
      return counts;
    }, { levy: 0, archer: 0, cavalry: 0 });
  }

  async #guildViews() {
    const guilds = [...(await this.#docs('guilds')).values()];
    return guilds.map(guild => ({
      ...guild,
      members: (guild.memberAddresses || []).map(member => ({ username: member.username, role: member.role })),
      power: { plots: 0, castles: 0, troops: 0, treasuryNum: Number(guild.treasuryNum || 0), resources: guild.resources || {} }
    }));
  }

  async #guildView(id) {
    const guild = await this.#doc('guilds', id);
    return guild ? {
      ...guild,
      members: (guild.memberAddresses || []).map(member => ({ username: member.username, role: member.role }))
    } : null;
  }

  async #resolveParty(value, username, address) {
    if (!value || value.type === 'player') {
      const id = clean(value?.id || username);
      const playerAddress = id === username ? address : this.client.playerAddress(id);
      if (id !== username) {
        await this.client.request(`/api/l2/game/player/${encodeURIComponent(playerAddress)}`);
      }
      return { type: 'player', id: playerAddress, username: id, key: `player:${playerAddress}` };
    }
    if (value.type !== 'guild') throw new Error('Party type must be player or guild');
    const guild = await this.#doc('guilds', String(value.id || ''));
    if (!guild) throw new Error('Guild not found');
    return {
      type: 'guild', id: guild.id, key: `guild:${guild.id}`,
      members: guild.memberAddresses || []
    };
  }

  #canActForParty(party, address) {
    if (party?.type === 'player') return party.id === address;
    if (party?.type !== 'guild') return false;
    return ['Leader', 'Officer'].includes(party.members?.find(member => member.address === address)?.role);
  }

  async #leaderboard() {
    const plots = await this.#plots();
    const rows = new Map();
    for (const plot of plots.filter(item => item.isClaimed && item.ownerName)) {
      const row = rows.get(plot.ownerName) || { username: plot.ownerName, plots: 0, castles: 0, troops: 0, guild: null };
      row.plots += 1;
      if (plot.isCastle) row.castles += 1;
      rows.set(plot.ownerName, row);
    }
    return [...rows.values()].sort((a, b) => b.plots - a.plots || a.username.localeCompare(b.username)).slice(0, 100);
  }

  async mutate(req, username, address) {
    const path = new URL(req.originalUrl || req.path, 'http://l2').pathname;
    const body = req.body || {};
    const playerDoc = await this.#doc('players', address) || {
      username, title: null, sNUM: 0, gNUM: 0, coinBalance: 0, updatedAt: new Date().toISOString()
    };
    const docs = { [`players:${address}`]: playerDoc };
    const transfers = [];
    let response;
    let action;
    const spendNum = async amount => {
      const atomic = toAtomic(amount);
      if (await this.#balance(address) < BigInt(atomic)) throw new Error('Insufficient L2-NUM balance');
      transfers.push({ mint: 'L2-NUM', from: address, to: (await this.client.request('/api/l2/status')).admin, amount: atomic });
    };
    const plotMatch = path.match(/^\/api\/plots\/([^/]+)\/(claim|upgrade|build|craft|repair|fortify|collect-income)$/);

    if (plotMatch) {
      const id = decodeURIComponent(plotMatch[1]);
      action = `plots/${plotMatch[2]}`;
      const plot = await this.#plot(id);
      if (plotMatch[2] === 'claim') {
        if (plot.isClaimed) throw new Error(`Plot is already claimed by @${plot.ownerName || 'another player'}`);
        const cost = Number(plot.price) || CONFIG.ECONOMY.PLOT_CLAIM_PRICE_NUM;
        await spendNum(cost);
        const buildingRoll = rollBuildingDeterministic(plot.rarity, plot.id);
        const building = {
          type: 'peasant_lodge', category: 'housing', level: 1,
          name: 'Peasant Lodge', baseIncomePerHour: +(cost / 1440 * 0.2).toFixed(4),
          incomePerHour: +(cost / 1440 * 0.2).toFixed(4), stats: { accruedIncome: 0, totalIncomeCollected: 0 },
          discoveredBuilding: buildingRoll.key
        };
        Object.assign(plot, {
          isClaimed: true, owner: address, ownerName: username, building,
          structures: [{ type: 'peasant_lodge', name: 'Peasant Lodge', level: 1 }],
          stockpile: { wood: 24, iron: 6, tin: 0, copper: 0, silver: 0, gold: 0 },
          resourceSeed: id, nftState: { stage: 'onchain', l2: true }
        });
        plot.lastResourceAt = new Date().toISOString();
        plot.building.stats.lastIncomeAt = plot.lastResourceAt;
        response = { success: true, plot: publicPlot(plot), pending: false, message: `Claimed ${plot.name} on L2.` };
      } else {
        if (!plot.isClaimed || plot.owner !== address) throw new Error('Only the plot owner can change this plot');
        this.#tickPlot(plot);
        if (plotMatch[2] === 'upgrade') {
          const building = plot.building;
          if (!building || !(building.baseIncomePerHour > 0) || building.type === 'town_hall' || building.category === 'institution') throw new Error('This property cannot be upgraded');
          const max = CONFIG.ECONOMY.UPGRADE_MAX_LEVEL || 10;
          if (building.level >= max) throw new Error(`Property is already at max level (${max})`);
          const cost = upgradeCostFor(plot.price, building.level);
          await spendNum(cost);
          building.level += 1;
          building.incomePerHour = incomePerHourFor(building.baseIncomePerHour, building.level);
          if (plot.structures?.[0]?.type === 'peasant_lodge') plot.structures[0].level = building.level;
          response = { success: true, plot: publicPlot(plot), cost, level: building.level, incomePerHour: building.incomePerHour, pending: false };
        } else if (plotMatch[2] === 'build') {
          if (plot.building?.type !== 'peasant_lodge') throw new Error('Only a Peasant Lodge plot can be developed in this game phase');
          const type = String(body.structureType || '');
          const definition = RESOURCE_BUILDINGS[type];
          if (!definition) throw new Error('Choose a valid settlement building');
          plot.structures ||= [{ type: 'peasant_lodge', name: 'Peasant Lodge', level: 1 }];
          if (plot.structures.filter(item => item.type !== 'peasant_lodge').length >= Number(plot.building.level || 1)) throw new Error('Upgrade the Peasant Lodge to unlock another building plot');
          if (plot.structures.some(item => item.type === type)) throw new Error('This building is already on the plot');
          for (const [resource, amount] of Object.entries(definition.cost)) {
            if (Number(plot.stockpile?.[resource] || 0) < amount) throw new Error(`Requires ${amount} ${resource}`);
          }
          for (const [resource, amount] of Object.entries(definition.cost)) plot.stockpile[resource] = round(Number(plot.stockpile[resource]) - amount, 9);
          plot.structures.push({ type, name: definition.name, resource: definition.resource || null, outputPerHour: definition.rate || 0, level: 1, builtAt: new Date().toISOString() });
          response = { success: true, plot: publicPlot(plot) };
        } else if (plotMatch[2] === 'craft') {
          if (!(plot.structures || []).some(item => item.type === 'forge')) throw new Error('Build a Settlement Forge on this plot first');
          const recipe = EQUIPMENT_RECIPES[body.recipe];
          if (!recipe) throw new Error('Unknown equipment recipe');
          for (const [resource, amount] of Object.entries(recipe.cost)) if (Number(plot.stockpile?.[resource] || 0) < amount) throw new Error(`Requires ${amount} ${resource}`);
          for (const [resource, amount] of Object.entries(recipe.cost)) plot.stockpile[resource] = round(Number(plot.stockpile[resource]) - amount, 3);
          const equipment = await this.#doc('equipment', address) || { items: [] };
          const item = { id: randomUUID(), key: body.recipe, name: recipe.name, slot: recipe.slot, attack: recipe.attack, defense: recipe.defense, hpBonus: recipe.hpBonus, health: recipe.health, maxHealth: recipe.health, owner: address, createdAt: new Date().toISOString() };
          equipment.items.push(item);
          docs[`equipment:${address}`] = equipment;
          response = { success: true, item, inventory: equipment.items, plot: publicPlot(plot) };
        } else if (plotMatch[2] === 'repair') {
          const cost = { wood: 10, iron: 2 };
          for (const [resource, amount] of Object.entries(cost)) if (Number(plot.stockpile?.[resource] || 0) < amount) throw new Error(`Repair requires ${amount} ${resource}`);
          for (const [resource, amount] of Object.entries(cost)) plot.stockpile[resource] = round(Number(plot.stockpile[resource]) - amount, 3);
          plot.health = Math.min(Number(plot.maxHealth || 100), Number(plot.health || 0) + 250);
          response = { success: true, plot: publicPlot(plot) };
        } else if (plotMatch[2] === 'fortify') {
          const level = Number(plot.fortificationLevel || 0);
          if (level >= 5) throw new Error('Fortification is already at the maximum level');
          const cost = { wood: 20 * (level + 1), iron: 5 * (level + 1) };
          for (const [resource, amount] of Object.entries(cost)) if (Number(plot.stockpile?.[resource] || 0) < amount) throw new Error(`Fortification level ${level + 1} requires ${amount} ${resource}`);
          for (const [resource, amount] of Object.entries(cost)) plot.stockpile[resource] = round(Number(plot.stockpile[resource]) - amount, 3);
          plot.fortificationLevel = level + 1;
          plot.maxHealth = Number(plot.maxHealth || 100) + 25;
          plot.health = Math.min(plot.maxHealth, Number(plot.health || 0) + 25);
          response = { success: true, plot: publicPlot(plot) };
        } else if (plotMatch[2] === 'collect-income') {
          const stats = plot.building?.stats;
          const amount = round(Number(stats?.accruedIncome || 0), 6);
          if (amount <= 0.0001) throw new Error('No income accrued yet');
          const admin = (await this.client.request('/api/l2/status')).admin;
          transfers.push({ mint: 'L2-NUM', from: admin, to: address, amount: toAtomic(amount) });
          stats.accruedIncome = 0;
          stats.totalIncomeCollected = round(Number(stats.totalIncomeCollected || 0) + amount, 6);
          response = { success: true, amount, pending: false, plot: publicPlot(plot) };
        }
      }
      docs[`plots:${id}`] = plot;
    } else if (path === '/api/plots/collect-all-income') {
      action = 'plots/collect-income';
      const plots = (await this.#plots()).filter(plot => plot.owner === address);
      let total = 0;
      for (const plot of plots) {
        this.#tickPlot(plot);
        const stats = plot.building?.stats;
        const amount = round(Number(stats?.accruedIncome || 0), 6);
        if (amount <= 0.0001) continue;
        total = round(total + amount, 6);
        stats.accruedIncome = 0;
        stats.totalIncomeCollected = round(Number(stats.totalIncomeCollected || 0) + amount, 6);
        docs[`plots:${plot.id}`] = plot;
      }
      if (total <= 0.0001) throw new Error('No income accrued yet across your deeds');
      transfers.push({ mint: 'L2-NUM', from: (await this.client.request('/api/l2/status')).admin, to: address, amount: toAtomic(total) });
      response = { success: true, amount: total, count: Object.keys(docs).filter(key => key.startsWith('plots:')).length, pending: false };
    } else if (path === '/api/army/recruit') {
      action = 'army/recruit';
      const profile = docs[`players:${address}`];
      if (!profile.title) throw new Error('Buy your first peerage to unlock soldier recruitment');
      const unit = UNITS[body.unitType];
      const count = Math.floor(Number(body.count));
      if (!unit || count < 1 || count > 100) throw new Error('Recruit 1 to 100 valid soldiers at a time');
      const plots = await this.#plots();
      const required = body.unitType === 'archer' ? 'barracks' : body.unitType === 'cavalry' ? 'stable' : null;
      if (required && !plots.some(plot => plot.owner === address && plot.structures?.some(structure => structure.type === required))) {
        throw new Error(`Build a ${required === 'stable' ? 'Stable' : 'Barracks'} on one of your settlements to recruit ${unit.name}s`);
      }
      const cost = +(unit.price * count).toFixed(4);
      await spendNum(cost);
      const soldiers = await this.#doc('soldiers', address) || { items: [] };
      const homePlotId = plots.find(plot => plot.owner === address)?.id || null;
      for (let i = 0; i < count; i++) soldiers.items.push({
        id: randomUUID(), type: body.unitType, name: unit.name, owner: address,
        hp: unit.hp, maxHp: unit.hp, baseMaxHp: unit.hp, attack: unit.attack,
        defense: unit.defense, speed: unit.speed, homePlotId, armyId: null
      });
      docs[`soldiers:${address}`] = soldiers;
      response = { success: true, pending: false, unitType: body.unitType, count, cost, army: { soldiers: soldiers.items } };
    } else if (path === '/api/army/create') {
      action = 'army/create';
      if (!playerDoc.title) throw new Error('Buy a peerage before commanding an army');
      const soldiers = await this.#doc('soldiers', address) || { items: [] };
      const selected = [...new Set(Array.isArray(body.soldierIds) ? body.soldierIds.map(String) : [])];
      if (!selected.length || selected.some(id => !soldiers.items.some(item => item.id === id && !item.armyId))) {
        throw new Error('Select available soldiers for this army');
      }
      const armyDoc = await this.#doc('armies', address) || { items: [] };
      const army = {
        id: randomUUID(), owner: username, name: String(body.name || 'Household Guard').slice(0, 40),
        soldierIds: selected, locationPlotId: soldiers.items.find(item => selected.includes(item.id))?.homePlotId || this.plots[0]?.id || null,
        targetPlotId: null, route: [], status: 'idle', createdAt: new Date().toISOString()
      };
      for (const soldier of soldiers.items) if (selected.includes(soldier.id)) soldier.armyId = army.id;
      armyDoc.items.push(army);
      docs[`soldiers:${address}`] = soldiers;
      docs[`armies:${address}`] = armyDoc;
      response = { success: true, army };
    } else if (/^\/api\/soldiers\/[^/]+\/(equip|unequip)$/.test(path)) {
      const [, soldierId, operation] = path.match(/^\/api\/soldiers\/([^/]+)\/(equip|unequip)$/);
      action = `soldiers/${operation}`;
      const soldiers = await this.#doc('soldiers', address) || { items: [] };
      const soldier = soldiers.items.find(item => item.id === decodeURIComponent(soldierId));
      if (!soldier || soldier.armyId) throw new Error('Choose an unassigned soldier');
      const equipment = await this.#doc('equipment', address) || { items: [] };
      if (operation === 'equip') {
        const index = equipment.items.findIndex(item => item.id === String(body.itemId || ''));
        if (index < 0) throw new Error('Equipment not in your inventory');
        const item = equipment.items[index];
        const slot = ['weapon', 'armor', 'helmet'].includes(item.slot) ? item.slot : item.defense ? 'armor' : 'weapon';
        if (soldier[slot]) equipment.items.push(soldier[slot]);
        equipment.items.splice(index, 1);
        soldier[slot] = item;
      } else {
        const slot = String(body.slot || '');
        if (!['weapon', 'armor', 'helmet'].includes(slot) || !soldier[slot]) throw new Error('Choose an equipped gear slot');
        equipment.items.push(soldier[slot]);
        delete soldier[slot];
      }
      refreshSoldierMaxHp(soldier);
      docs[`soldiers:${address}`] = soldiers;
      docs[`equipment:${address}`] = equipment;
      response = { success: true, soldier, equipment: equipment.items };
    } else if (path === '/api/titles/buy' || path === '/api/peerage/buy') {
      action = 'titles/buy';
      const peerage = PEERAGES[body.titleKey || body.title];
      if (!peerage) throw new Error('Choose a valid peerage');
      await spendNum(peerage.price);
      playerDoc.title = peerage.title;
      response = { success: true, title: peerage.title, price: peerage.price, pending: false };
    } else if (/^\/api\/plots\/[^/]+\/list$/.test(path)) {
      const id = decodeURIComponent(path.split('/')[3]);
      action = 'market/list';
      const listing = await this.#createListing(username, address, {
        kind: 'plot', assetRef: id, price: body.priceNum ?? body.price
      });
      docs[`plots:${id}`] = listing.plot;
      docs[`listings:${listing.id}`] = listing;
      response = { success: true, listing, plot: publicPlot(listing.plot) };
    } else if (path === '/api/guilds') {
      action = 'guilds/create';
      const name = String(body.name || '').trim();
      const tag = String(body.tag || '').trim().toUpperCase();
      if (name.length < 3 || name.length > 40) throw new Error('Guild name must be 3–40 characters');
      if (!/^[A-Z]{3,5}$/.test(tag)) throw new Error('Guild tag must be 3–5 letters');
      const guilds = await this.#docs('guilds');
      if ([...guilds.values()].some(guild => guild.tag === tag || guild.name.toLowerCase() === name.toLowerCase())) throw new Error('Guild name or tag is already in use');
      const foundingFee = Number(CONFIG.GUILDS.FOUNDING_FEE_NUM) || 0;
      if (foundingFee > 0) await spendNum(foundingFee);
      const id = randomUUID();
      const guild = {
        id, name, tag, color: /^#[0-9a-f]{6}$/i.test(body.color || '') ? body.color : '#f59e0b',
        banner: String(body.banner || '').slice(0, 120), description: String(body.description || '').trim().slice(0, 500),
        leader: address, leaderName: username, memberAddresses: [{ address, username, role: 'Leader' }],
        membersByAddress: { [address]: 'Leader' }, applications: [], invites: [],
        treasuryNum: 0, resources: {}, createdAt: new Date().toISOString()
      };
      docs[`guilds:${id}`] = guild;
      response = { success: true, guild: { ...guild, members: [{ username, role: 'Leader' }] }, foundingFee };
    } else if (/^\/api\/guilds\/[^/]+\/invite$/.test(path)) {
      const id = decodeURIComponent(path.split('/')[3]);
      action = 'guilds/invite';
      const guild = await this.#doc('guilds', id);
      if (!guild || !['Leader', 'Officer'].includes(guild.membersByAddress?.[address])) throw new Error('Guild Leader or Officer permission required');
      const target = await this.#findProfileByUsername(clean(body.targetUsername));
      if ([...(await this.#docs('guilds')).values()].some(item => item.memberAddresses?.some(member => member.address === target.address))) {
        throw new Error('Player already belongs to a guild');
      }
      guild.invites ||= [];
      if (!guild.invites.some(item => item.address === target.address)) guild.invites.push({ address: target.address, username: target.profile.username });
      docs[`guilds:${guild.id}`] = guild;
      response = { success: true, guild: await this.#guildView(guild.id) };
    } else if (/^\/api\/guilds\/[^/]+\/members\/[^/]+\/[^/]+$/.test(path)) {
      const [, , , id, , targetName, operation] = path.split('/');
      action = `guilds/member-${operation}`;
      const guild = await this.#doc('guilds', decodeURIComponent(id));
      const role = guild?.membersByAddress?.[address];
      if (!guild || !['Leader', 'Officer'].includes(role)) throw new Error('Guild Leader or Officer permission required');
      const target = await this.#findProfileByUsername(clean(decodeURIComponent(targetName)));
      const targetRole = guild.membersByAddress?.[target.address];
      if (operation === 'approve') {
        guild.applications ||= [];
        if (!guild.applications.some(item => item.address === target.address)) throw new Error('Application not found');
        guild.applications = guild.applications.filter(item => item.address !== target.address);
        guild.memberAddresses.push({ address: target.address, username: target.profile.username, role: 'Member' });
        guild.membersByAddress[target.address] = 'Member';
      } else {
        if (!targetRole || target.address === guild.leader) throw new Error('Guild member not found');
        if (role !== 'Leader' && targetRole !== 'Member') throw new Error('Officers can only manage Members');
        if (operation === 'promote') guild.membersByAddress[target.address] = 'Officer';
        else if (operation === 'demote') guild.membersByAddress[target.address] = 'Member';
        else if (operation === 'kick') {
          guild.memberAddresses = guild.memberAddresses.filter(member => member.address !== target.address);
          delete guild.membersByAddress[target.address];
        } else throw new Error('Unsupported member action');
        const member = guild.memberAddresses.find(item => item.address === target.address);
        if (member) member.role = guild.membersByAddress[target.address];
      }
      docs[`guilds:${guild.id}`] = guild;
      response = { success: true, guild: await this.#guildView(guild.id) };
    } else if (/^\/api\/guilds\/[^/]+\/treasury\/resources$/.test(path)) {
      const id = decodeURIComponent(path.split('/')[3]);
      action = 'guilds/treasury-resources';
      const guild = await this.#doc('guilds', id);
      if (!guild?.membersByAddress?.[address]) throw new Error('Guild membership required');
      const plot = await this.#plot(String(body.plotId || ''));
      const resource = String(body.resource || '').toLowerCase();
      const amount = assertAmount(body.amount, { min: 0.000001 });
      if (plot.owner !== address) throw new Error('Choose a plot you own');
      if (!RESOURCES.includes(resource) || Number(plot.stockpile?.[resource] || 0) < amount) {
        throw new Error('Insufficient plot resource stockpile');
      }
      plot.stockpile[resource] = round(Number(plot.stockpile[resource]) - amount, 6);
      guild.resources ||= {};
      guild.resources[resource] = round(Number(guild.resources[resource] || 0) + amount, 6);
      docs[`plots:${plot.id}`] = plot;
      docs[`guilds:${guild.id}`] = guild;
      response = { success: true, guild: await this.#guildView(guild.id) };
    } else if (/^\/api\/guilds\/[^/]+\/(apply|join|leave)$/.test(path)) {
      const [, id, operation] = path.match(/^\/api\/guilds\/([^/]+)\/(apply|join|leave)$/);
      action = `guilds/${operation}`;
      const guild = await this.#doc('guilds', decodeURIComponent(id));
      if (!guild) throw new Error('Guild not found');
      const member = (guild.memberAddresses || []).some(item => item.address === address);
      if (operation === 'apply') {
        if ([...(await this.#docs('guilds')).values()].some(item => item.memberAddresses?.some(memberItem => memberItem.address === address))) throw new Error('Leave your current guild first');
        guild.applications ||= [];
        if (!guild.applications.some(item => item.address === address)) guild.applications.push({ address, username });
        response = { success: true };
      } else if (operation === 'join') {
        if (member) throw new Error('Player already belongs to this guild');
        const invite = (guild.invites || []).find(item => item.address === address);
        const application = (guild.applications || []).find(item => item.address === address);
        if (!invite && !application) throw new Error('Guild invite or application required');
        guild.invites = (guild.invites || []).filter(item => item.address !== address);
        guild.applications = (guild.applications || []).filter(item => item.address !== address);
        guild.memberAddresses.push({ address, username, role: 'Member' });
        guild.membersByAddress[address] = 'Member';
        response = { success: true };
      } else {
        if (!member) throw new Error('Guild membership required');
        if (guild.leader === address && guild.memberAddresses.length > 1) throw new Error('Transfer leadership before leaving');
        guild.memberAddresses = guild.memberAddresses.filter(item => item.address !== address);
        delete guild.membersByAddress[address];
        if (guild.leader === address) {
          docs[`guilds:${guild.id}`] = null;
          response = { success: true };
          action = 'guilds/disband';
          docs[`players:${address}`] = playerDoc;
          return await this.#commit(username, address, action, body, docs, transfers).then(result => ({ ...response, ...result }));
        }
        response = { success: true };
      }
      docs[`guilds:${guild.id}`] = guild;
    } else if (path === '/api/wars') {
      action = 'wars/declare';
      const attacker = await this.#resolveParty(body.attacker, username, address);
      const defender = await this.#resolveParty(body.defender, username, address);
      if (attacker.key === defender.key) throw new Error('Cannot declare war on your own party');
      if (!this.#canActForParty(attacker, address)) throw new Error('War declaration permission required');
      const wars = await this.#docs('wars');
      if ([...wars.values()].some(war => war.status === 'ACTIVE' &&
          ((war.attacker.key === attacker.key && war.defender.key === defender.key) ||
           (war.attacker.key === defender.key && war.defender.key === attacker.key)))) {
        throw new Error('An active war already exists between these parties');
      }
      const id = randomUUID();
      const slot = Number((await this.client.request('/api/l2/status')).slot) || 0;
      const war = {
        id, status: 'ACTIVE', attacker, defender, declaredAt: new Date().toISOString(),
        declaredBlock: slot, createdBy: address, score: {
          attacker: { battlesWon: 0, plotsCaptured: 0, troopsDefeated: 0, numPlundered: 0 },
          defender: { battlesWon: 0, plotsCaptured: 0, troopsDefeated: 0, numPlundered: 0 }
        }, resolution: null
      };
      docs[`wars:${id}`] = war;
      response = { success: true, war };
    } else if (/^\/api\/wars\/[^/]+\/resolve$/.test(path)) {
      const id = decodeURIComponent(path.split('/')[3]);
      action = 'wars/resolve';
      const war = await this.#doc('wars', id);
      if (!war || war.status !== 'ACTIVE') throw new Error('Active war not found');
      const parties = [war.attacker, war.defender];
      const actingParty = parties.find(party => this.#canActForParty(party, address));
      if (!actingParty) throw new Error('Only a belligerent party may resolve this war');
      const resolution = String(body.resolution || '');
      if (!['peace', 'surrender'].includes(resolution)) throw new Error('Resolution must be peace or surrender');
      const opposingParty = actingParty.key === war.attacker.key ? war.defender : war.attacker;
      let reparation = null;
      if (resolution === 'surrender') {
        const amounts = ['NUM', 'sNUM', 'gNUM'].map(asset => [asset, Number(body.reparations?.[asset] || 0)]);
        for (const [asset, amount] of amounts) {
          const precision = asset === 'NUM' ? 1e6 : 1000;
          if (!Number.isFinite(amount) || amount < 0 ||
              Math.abs(amount * precision - Math.round(amount * precision)) > 1e-8) {
            throw new Error('Enter non-negative reparations using at most 6 NUM or 3 token decimal places');
          }
        }
        const selected = amounts.filter(([, amount]) => amount > 0);
        if (selected.length > 1) throw new Error('Choose one reparation asset per surrender');
        if (selected.length) {
          const [asset, amount] = selected[0];
          const sourceGuild = actingParty.type === 'guild' ? await this.#doc('guilds', actingParty.id) : null;
          const targetGuild = opposingParty.type === 'guild' ? await this.#doc('guilds', opposingParty.id) : null;
          if (asset === 'NUM') {
            if (sourceGuild) {
              if (Number(sourceGuild.treasuryNum || 0) < amount) throw new Error('Insufficient guild treasury balance');
              sourceGuild.treasuryNum = round(Number(sourceGuild.treasuryNum) - amount, 4);
              targetGuild ? targetGuild.treasuryNum = round(Number(targetGuild.treasuryNum || 0) + amount, 4)
                : transfers.push({ mint: 'L2-NUM', from: (await this.client.request('/api/l2/status')).admin, to: opposingParty.id, amount: toAtomic(amount) });
              docs[`guilds:${sourceGuild.id}`] = sourceGuild;
            } else {
              if (await this.#balance(actingParty.id) < BigInt(toAtomic(amount))) throw new Error('Insufficient L2-NUM for reparations');
              targetGuild
                ? transfers.push({ mint: 'L2-NUM', from: actingParty.id, to: (await this.client.request('/api/l2/status')).admin, amount: toAtomic(amount) })
                : transfers.push({ mint: 'L2-NUM', from: actingParty.id, to: opposingParty.id, amount: toAtomic(amount) });
            }
            if (targetGuild) {
              targetGuild.treasuryNum = round(Number(targetGuild.treasuryNum || 0) + (sourceGuild ? 0 : amount), 4);
              docs[`guilds:${targetGuild.id}`] = targetGuild;
            }
          } else {
            const sourceProfile = sourceGuild ? null :
              (actingParty.id === address ? playerDoc : await this.#doc('players', actingParty.id)) ||
                { username: actingParty.username, sNUM: 0, gNUM: 0 };
            const targetProfile = targetGuild ? null :
              (opposingParty.id === address ? playerDoc : await this.#doc('players', opposingParty.id)) ||
                { username: opposingParty.username, sNUM: 0, gNUM: 0 };
            const source = sourceGuild || sourceProfile;
            const target = targetGuild || targetProfile;
            if (Number(source?.[asset] || 0) < amount) throw new Error(`Insufficient ${asset} for reparations`);
            source[asset] = round(Number(source[asset]) - amount, 3);
            target[asset] = round(Number(target[asset] || 0) + amount, 3);
            docs[`${sourceGuild ? 'guilds' : 'players'}:${sourceGuild?.id || actingParty.id}`] = source;
            docs[`${targetGuild ? 'guilds' : 'players'}:${targetGuild?.id || opposingParty.id}`] = target;
          }
          reparation = { asset, amount, from: actingParty.id, to: opposingParty.id, state: 'paid' };
        } else {
          reparation = null;
        }
        war.winner = opposingParty.key;
        war.surrenderedParty = actingParty.key;
        war.status = 'SURRENDERED';
      } else {
        if (Object.values(body.reparations || {}).some(value => Number(value) > 0)) throw new Error('Reparations can only be included with surrender');
        war.winner = null;
        war.surrenderedParty = null;
        war.status = 'PEACE';
      }
      war.resolution = {
        type: resolution, by: username, surrenderedParty: war.surrenderedParty,
        victoriousParty: war.winner, reparations: reparation, at: new Date().toISOString()
      };
      docs[`wars:${id}`] = war;
      response = { success: true, war, reparation };
    } else if (/^\/api\/coins\/transfer-pegged$/.test(path)) {
      action = 'coins/transfer';
      const asset = String(body.asset || '');
      const amount = assertAmount(body.amount, { min: 0.001 });
      if (!['sNUM', 'gNUM'].includes(asset)) throw new Error('Asset must be sNUM or gNUM');
      const recipient = clean(body.recipient);
      if (!recipient) throw new Error('Recipient is required');
      const target = await this.#findProfileByUsername(recipient);
      const field = asset;
      if (Number(playerDoc[field] || 0) < amount) throw new Error(`Insufficient ${asset} balance`);
      playerDoc[field] = round(Number(playerDoc[field]) - amount, 3);
      target.profile[field] = round(Number(target.profile[field] || 0) + amount, 3);
      docs[`players:${target.address}`] = target.profile;
      response = { success: true, asset, amount, balances: { sNUM: playerDoc.sNUM, gNUM: playerDoc.gNUM } };
    } else if (path === '/api/coins/pegged-market') {
      action = 'coins/pegged-list';
      const asset = String(body.asset || '');
      const amount = assertAmount(body.amount, { min: 0.001 });
      const priceNum = assertAmount(body.priceNum, { min: 0.000001 });
      if (!['sNUM', 'gNUM'].includes(asset) || Math.abs(amount * 1000 - Math.round(amount * 1000)) > 1e-8) {
        throw new Error('Enter a valid sNUM/gNUM amount in 0.001 increments');
      }
      toAtomic(priceNum);
      if (Number(playerDoc[asset] || 0) < amount) throw new Error(`Insufficient ${asset} balance`);
      playerDoc[asset] = round(Number(playerDoc[asset]) - amount, 3);
      const listing = {
        id: `peg-${randomUUID()}`, seller: username, sellerAddress: address,
        asset, amount: round(amount, 3), priceNum, status: 'active', createdAt: new Date().toISOString()
      };
      docs[`listings:${listing.id}`] = listing;
      response = { success: true, listing };
    } else if (/^\/api\/coins\/pegged-market\/[^/]+\/(buy|cancel)$/.test(path)) {
      const [, , , , listingId, operation] = path.split('/');
      action = `coins/pegged-${operation}`;
      const listing = await this.#doc('listings', decodeURIComponent(listingId));
      if (!listing || listing.status !== 'active') throw new Error('Pegged asset listing is unavailable');
      if (operation === 'cancel') {
        if (listing.sellerAddress !== address) throw new Error('Only the seller can cancel this listing');
        playerDoc[listing.asset] = round(Number(playerDoc[listing.asset] || 0) + Number(listing.amount), 3);
        listing.status = 'cancelled';
      } else {
        if (listing.sellerAddress === address) throw new Error('Cannot buy your own listing');
        const price = assertAmount(listing.priceNum, { min: 0.000001 });
        const tax = round(price * CONFIG.ECONOMY.SECONDARY_MARKET_TAX_RATE, 12);
        const sellerAmount = round(price - tax, 12);
        transfers.push({ mint: 'L2-NUM', from: address, to: listing.sellerAddress, amount: toAtomic(sellerAmount) });
        if (tax > 0) transfers.push({ mint: 'L2-NUM', from: address, to: (await this.client.request('/api/l2/status')).admin, amount: toAtomic(tax) });
        const balanceOwner = await this.#doc('players', address) || playerDoc;
        balanceOwner[listing.asset] = round(Number(balanceOwner[listing.asset] || 0) + Number(listing.amount), 3);
        docs[`players:${address}`] = balanceOwner;
        listing.buyer = username;
        listing.buyerAddress = address;
        listing.status = 'sold';
      }
      docs[`listings:${listing.id}`] = listing;
      response = { success: true, listing };
    } else if (/^\/api\/guilds\/([^/]+)\/treasury\/(deposit|withdraw)$/.test(path)) {
      const [, id, direction] = path.match(/^\/api\/guilds\/([^/]+)\/treasury\/(deposit|withdraw)$/);
      action = `guilds/treasury-${direction}`;
      const guild = await this.#doc('guilds', decodeURIComponent(id));
      const role = guild?.membersByAddress?.[address];
      if (!guild || !role) throw new Error('Guild membership required');
      if (direction === 'withdraw' && !['Leader', 'Officer'].includes(role)) throw new Error('Guild Leader or Officer permission required');
      const amount = assertAmount(body.amount, { min: 0.001 });
      const asset = String(body.asset || 'L2-NUM');
      if (!['L2-NUM', 'sNUM', 'gNUM'].includes(asset)) throw new Error('Asset must be L2-NUM, sNUM, or gNUM');
      if (asset === 'L2-NUM') {
        if (direction === 'deposit') await spendNum(amount);
        else {
          if (Number(guild.treasuryNum || 0) < amount) throw new Error('Insufficient guild treasury balance');
          transfers.push({ mint: 'L2-NUM', from: (await this.client.request('/api/l2/status')).admin, to: address, amount: toAtomic(amount) });
        }
        guild.treasuryNum = round(Number(guild.treasuryNum || 0) + (direction === 'deposit' ? amount : -amount), 4);
      } else {
        if (direction === 'deposit') {
          if (Number(playerDoc[asset] || 0) < amount) throw new Error(`Insufficient ${asset} balance`);
          playerDoc[asset] = round(Number(playerDoc[asset]) - amount, 3);
        } else {
          if (Number(guild[asset] || 0) < amount) throw new Error(`Insufficient guild ${asset} balance`);
          guild[asset] = round(Number(guild[asset]) - amount, 3);
          playerDoc[asset] = round(Number(playerDoc[asset] || 0) + amount, 3);
        }
        if (direction === 'deposit') guild[asset] = round(Number(guild[asset] || 0) + amount, 3);
      }
      docs[`guilds:${guild.id}`] = guild;
      response = { success: true, pending: false, asset, amount, guild };
    } else if (path === '/api/l2/game/market/list') {
      action = 'market/list';
      const listing = await this.#createListing(username, address, body);
      if (listing.kind === 'plot') docs[`plots:${listing.assetRef}`] = listing.plot;
      docs[`listings:${listing.id}`] = listing;
      response = { success: true, listing };
    } else if (/^\/api\/market\/listings\/[^/]+\/buy$/.test(path)) {
      const listingId = decodeURIComponent(path.split('/')[4]);
      action = 'market/buy';
      const listing = await this.#doc('listings', listingId);
      if (!listing || listing.status !== 'active') throw new Error('Listing is unavailable');
      if (listing.seller === address) throw new Error('Cannot buy your own listing');
      const price = assertAmount(listing.price, { min: 0.000001 });
      const tax = listing.kind === 'nft' ? 0 : round(price * CONFIG.ECONOMY.SECONDARY_MARKET_TAX_RATE, 12);
      const royalty = listing.kind === 'nft' ? round(price * 0.1, 12) : 0;
      const sellerAmount = round(price - tax - royalty, 12);
      let nftSwaps = [];
      if (listing.kind === 'nft') {
        const nft = await this.client.request(`/api/l2/nft/${encodeURIComponent(listing.assetRef)}`);
        const sellerProfile = await this.#doc('players', listing.seller);
        if (!sellerProfile?.username) throw new Error('NFT seller is not linked to a Worldtycoon player');
        const collection = await this.client.request(`/api/l2/collection/${encodeURIComponent(nft.collectionId)}`);
        if (Number(collection.royaltyBps) !== 1000) throw new Error('L2 marketplace requires a 10% creator-royalty collection');
        nftSwaps = [{ mintId: nft.mintId, seller: listing.seller, buyer: address, price: toAtomic(price) }];
        if (sellerProfile.username === username) throw new Error('Cannot buy your own listing');
      } else {
        if (listing.kind === 'plot') {
          const plot = await this.#plot(listing.assetRef);
          if (plot.owner !== listing.seller) throw new Error('Plot owner changed after listing');
          plot.owner = address;
          plot.ownerName = username;
          plot.marketListing = null;
          docs[`plots:${plot.id}`] = plot;
        }
        transfers.push({ mint: 'L2-NUM', from: address, to: listing.seller, amount: toAtomic(sellerAmount) });
        if (tax > 0) transfers.push({ mint: 'L2-NUM', from: address, to: (await this.client.request('/api/l2/status')).admin, amount: toAtomic(tax) });
      }
      listing.status = 'sold';
      listing.buyer = address;
      docs[`listings:${listing.id}`] = listing;
      response = { success: true, listing, tax, royalty };
      if (nftSwaps.length) {
        docs[`listings:${listing.id}`] = listing;
        docs[`players:${address}`] = playerDoc;
        const committed = await this.#commit(username, address, action, body, docs, transfers, nftSwaps);
        return { ...response, ...committed };
      }
    } else if (path === '/api/wallet/transfer') {
      action = 'wallet/transfer';
      const recipient = clean(body.recipient);
      const target = await this.#findProfileByUsername(recipient);
      const amount = assertAmount(body.amount, { min: 0.000001 });
      transfers.push({ mint: 'L2-NUM', from: address, to: target.address, amount: toAtomic(amount) });
      response = { success: true, pending: false, amount, recipient };
    } else {
      const error = new Error('This action is not available in the L2 game adapter yet');
      error.status = 501;
      throw error;
    }

    docs[`players:${address}`] = playerDoc;
    const committed = await this.#commit(username, address, action, body, docs, transfers);
    return { ...response, ...committed };
  }

  async hubAction(operation, username, body = {}) {
    const account = await this.client.ensureRegistered(username);
    const { address } = account;
    if (operation === 'stake') {
      const type = String(body.type || '');
      if (!['stake_deposit', 'stake_delegate', 'stake_unstake', 'stake_withdraw'].includes(type)) {
        throw new Error('Unsupported staking action');
      }
      const args = { ...body, validator: body.validator || address };
      return this.client.stake(username, type, args);
    }
    if (operation === 'collection-create') {
      const name = String(body.name || '').trim();
      const symbol = String(body.symbol || 'WTY').trim().toUpperCase();
      if (!name || name.length > 64 || !/^[A-Z0-9]{1,10}$/.test(symbol)) throw new Error('Enter a collection name and a 1–10 character symbol');
      const result = await this.client.submitPlayerTransaction(username, [{
        program: 'MetaplexNft',
        type: 'createCollection',
        args: {
          creator: address, name, symbol, royaltyBps: 1000, maxSupply: String(body.maxSupply || '0'),
          mutable: true, nonce: randomUUID()
        }
      }]);
      const created = result.result?.events?.find(event => event.type === 'createCollection');
      if (!created?.collectionId) throw new Error('L2 transaction finalized without returning the created collection');
      const collection = await this.client.request(`/api/l2/collection/${encodeURIComponent(created.collectionId)}`);
      const committed = await this.#commit(username, address, 'nft/collection-create', { collectionId: created.collectionId }, {
        [`collections:${created.collectionId}`]: collection
      });
      return { ...result, collection, gameplayCommit: committed };
    }
    if (operation === 'nft-mint') {
      const collectionId = String(body.collectionId || '');
      const collection = await this.client.request(`/api/l2/collection/${encodeURIComponent(collectionId)}`);
      if (collection.mintAuthority !== address) throw new Error('Only this collection’s mint authority can mint NFTs');
      const name = String(body.name || '').trim();
      const metadataUri = String(body.metadataUri || '');
      if (!name || name.length > 64 || metadataUri.length > 256) throw new Error('NFT name or metadata URI is invalid');
      const owner = String(body.owner || address);
      if (owner !== address) throw new Error('NFTs can only be minted to your own L2 address');
      const attributes = body.attributes && typeof body.attributes === 'object' ? body.attributes : {};
      if (JSON.stringify(attributes).length > 1024) throw new Error('NFT attributes exceed the metadata size limit');
      let coin = null;
      if (attributes.catalogId) {
        const weightGrams = Number(attributes.weightGrams);
        const purity = Number(attributes.purity);
        if (!String(attributes.catalogId).trim() || String(attributes.catalogId).length > 64 ||
            !Number.isFinite(weightGrams) || weightGrams <= 0 || weightGrams > 1000 ||
            !Number.isFinite(purity) || purity < 0.5 || purity > 0.9999) {
          throw new Error('Catalog coin metadata requires a catalog ID, weight (0–1000g), and purity (0.5–0.9999)');
        }
        coin = {
          id: `L2-${String(attributes.catalogId).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 48)}-${randomUUID().slice(0, 8)}`,
          catalogId: String(attributes.catalogId).trim(), year: String(attributes.year || ''),
          country: String(attributes.country || ''), denomination: String(attributes.denomination || ''),
          metal: String(attributes.metal || ''), weightGrams, purity, name, owner: address,
          mintId: null, createdAt: new Date().toISOString(), l2: true, catalogVerified: false
        };
      }
      const result = await this.client.submitPlayerTransaction(username, [{
        program: 'MetaplexNft', type: 'mint',
        args: {
          collectionId, owner, name, metadataUri,
          attributes,
          serial: collection.minted, creatorNonce: randomUUID()
        }
      }]);
      const minted = result.result?.events?.find(event => event.type === 'mint');
      if (!minted?.mintId) throw new Error('L2 transaction finalized without returning the minted NFT');
      const nft = {
        mintId: minted.mintId, collectionId, owner, name, metadataUri,
        attributes,
        creator: collection.creator, royaltyBps: collection.royaltyBps
      };
      if (coin) {
        coin.id = minted.mintId;
        coin.mintId = minted.mintId;
      }
      const patch = { [`nfts:${minted.mintId}`]: nft };
      if (coin) patch[`coins:${minted.mintId}`] = coin;
      const committed = await this.#commit(username, address, coin ? 'coins/mint-nft' : 'nft/mint', {
        collectionId, mintId: minted.mintId, catalogId: coin?.catalogId || null
      }, patch);
      return { ...result, nft, gameplayCommit: committed };
    }
    if (operation === 'nft-list') {
      const listing = await this.#createListing(username, address, { ...body, kind: 'nft' });
      return this.#commit(username, address, 'market/list', body, { [`listings:${listing.id}`]: listing })
        .then(result => ({ success: true, listing, ...result }));
    }
    if (operation === 'nft-buy') {
      const id = String(body.listingId || '');
      return this.mutate({ path: `/api/market/listings/${encodeURIComponent(id)}/buy`, body }, username, address);
    }
    if (operation === 'bridge-deposit-address') {
      return this.client.request(`/api/l2/bridge/deposit-address?address=${encodeURIComponent(address)}`);
    }
    if (operation === 'bridge-withdraw') {
      const amount = toAtomic(body.amount);
      const l1Address = String(body.l1Address || '');
      if (!/^[A-Za-z0-9]{20,200}$/.test(l1Address)) throw new Error('Enter a valid L1 stealth address');
      return this.client.submitPlayerTransaction(username, [{
        program: 'Bridge', type: 'bridge_withdraw',
        args: { from: address, amount, l1Address, nonce: randomUUID() }
      }]);
    }
    if (operation === 'faucet') {
      const amount = toAtomic(body.amount || '10');
      const result = await this.client.request('/', {
        method: 'POST',
        body: { jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [address, amount] }
      });
      if (result.error) throw new Error(result.error.message || 'L2 dev faucet request failed');
      return result.result;
    }
    throw new Error('Unknown L2 Hub action');
  }

  async #findProfileByUsername(username) {
    const profiles = await this.#docs('players');
    for (const [address, profile] of profiles) if (profile.username === username) return { address, profile };
    throw new Error('Player account not found');
  }

  async #createListing(username, address, body) {
    const kind = String(body.kind || body.category || '');
    const assetRef = String(body.assetRef || body.plotId || body.mintId || '');
    const priceValue = body.priceNum ?? body.price;
    const price = assertAmount(priceValue, { min: 0.000001 });
    toAtomic(priceValue);
    if (!assetRef) throw new Error('Choose an asset to list');
    if (kind === 'plot' || kind === 'Land Plot') {
      const plot = await this.#plot(assetRef);
      if (!plot.isClaimed || plot.owner !== address) throw new Error('You do not own this plot');
      if (plot.marketListing) throw new Error('This plot is already listed');
      plot.marketListing = { seller: address, priceNum: price, listedAt: new Date().toISOString(), l2: true };
      return { id: `plot-${assetRef}`, kind: 'plot', category: 'Land Plot', assetRef, seller: address, sellerName: username, price, priceNum: price, status: 'active', plot };
    }
    if (kind === 'nft' || kind === 'NFT') {
      const nft = await this.client.request(`/api/l2/nft/${encodeURIComponent(assetRef)}`);
      if (nft.owner !== address) throw new Error('You do not own this NFT');
      const collection = await this.client.request(`/api/l2/collection/${encodeURIComponent(nft.collectionId)}`);
      if (Number(collection.royaltyBps) !== 1000) throw new Error('L2 marketplace requires a 10% creator-royalty collection');
      return { id: `nft-${nft.mintId}`, kind: 'nft', category: 'NFT', assetRef: nft.mintId, seller: address, sellerName: username, price, priceNum: price, status: 'active', creator: nft.creator, collectionId: nft.collectionId };
    }
    throw new Error('Supported L2 listings are plots and NFTs');
  }
}
