import { randomUUID } from 'crypto';
import fs from 'fs';
import { CONFIG } from '../config.js';
import { mintQueue } from '../numista/mintQueue.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { DEED_ASSET_TYPE, metadataHash, assetSprite, sha256Hex, saveDeedMetadata, readDeedMetadata, METADATA_DIR } from './deedRegistry.js';
import { REQUIRED_CONFIRMATIONS, TREASURY, ARMY_SILVER_PER_TILE_PER_SOLDIER, SIEGE_BATTLE_INTERVAL_MS, SOLDIER_WOOD_UPKEEP_PER_HOUR, UNIT_REQUIRED_BUILDING, gearStat, itemIsUsable, refreshSoldierMaxHp } from './gameRules.js';

export class MilitaryMethods {
  getArmy(username) {
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    const soldiers = this.playerSoldiers[clean] || [];
    const units = { levy: 0, archer: 0, cavalry: 0 };
    soldiers.forEach(s => { if (units[s.type] !== undefined) units[s.type]++; });
    return { username: clean, peerage: this.playerTitles[clean] || null, unlocked: !!this.playerTitles[clean], units, soldiers, armies: Object.values(this.playerArmies).flat().filter(a => a.owner === clean), coinBalance: Number(this.playerCoinPurses[clean] || 0), marchTimeCreditMs: Number(this.playerMarchTimeCreditMs?.[clean]) || 0, battles: this.battleLog.filter(b => b.attacker === clean || b.defender === clean).slice(0, 20) };
  }

  createArmy(username, name, soldierIds = []) {
    const clean = String(username || '').replace(/^@/, '').toLowerCase(); if (!this.playerTitles[clean]) throw new Error('Buy a peerage before commanding an army');
    const roster = this.playerSoldiers[clean] || []; const selected = [...new Set(soldierIds)];
    if (!selected.length || selected.some(id => !roster.some(s => s.id === id && !s.armyId))) throw new Error('Select available soldiers for this army');
    const armies = this.playerArmies[clean] || (this.playerArmies[clean] = []); if (!Array.isArray(armies)) throw new Error('Legacy troop roster is being migrated; refresh after restart');
    const army = { id: randomUUID(), owner: clean, name: String(name || 'Household Guard').slice(0, 40), soldierIds: selected, locationPlotId: roster.find(s => selected.includes(s.id))?.homePlotId || this.plots.find(p => p.isCastle)?.id || this.plots[0]?.id || null, targetPlotId: null, route: [], status: 'idle', createdAt: new Date().toISOString() };
    selected.forEach(id => { const soldier = roster.find(s => s.id === id); soldier.armyId = army.id; }); armies.push(army); this.scheduleSave(); return army;
  }

  _armyMarchPlan(username, armyId, targetPlotId, siege = false) {
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    const army = (this.playerArmies[clean] || []).find(a => a.id === armyId);
    if (!army) throw new Error('Army not found');
    if (army.status !== 'idle') throw new Error('This army is already travelling, fighting, or awaiting silver payment');
    const soldiers = (this.playerSoldiers[clean] || []).filter(s => army.soldierIds.includes(s.id));
    if (!soldiers.length) throw new Error('Army has no soldiers');
    const homePlotId = soldiers.find(s => s.homePlotId)?.homePlotId || this.plots.find(p => p.isCastle)?.id || this.plots[0]?.id;
    if (!army.locationPlotId) army.locationPlotId = homePlotId;
    const from = this.getPlotById(army.locationPlotId);
    const target = this.getPlotById(targetPlotId);
    if (!from || !target) throw new Error('Choose valid origin and destination plots');
    if (siege && !target.isClaimed) throw new Error('You can only attack a claimed plot');
    if (siege && String(target.controller || target.castleOwner || target.owner || '').replace(/^@/, '').toLowerCase() === clean) {
      throw new Error('You cannot attack your own plot');
    }
    if (target.isClaimed) {
      const defender = String(target.controller || target.castleOwner || target.owner || '').replace(/^@/, '').toLowerCase();
      const attackerParty = this._partyForMember(clean);
      const defenderParty = defender ? this._partyForMember(defender) : null;
      if (defender && defender !== TREASURY && defenderParty?.key !== attackerParty.key &&
          !this.isHostileAllowed(clean, defender, false)) {
        throw new Error('An active war is required to send a hostile army to this plot');
      }
    }

    const byCell = new Map(this.plots.filter(p => Number.isFinite(Number(p.row)) && Number.isFinite(Number(p.col))).map(p => [`${p.row}:${p.col}`, p]));
    const startKey = `${from.row}:${from.col}`, targetKey = `${target.row}:${target.col}`;
    const queue = [startKey], previous = new Map([[startKey, null]]);
    for (let cursor = 0; cursor < queue.length && !previous.has(targetKey); cursor++) {
      const [row, col] = queue[cursor].split(':').map(Number);
      for (const [r, c] of [[row-1,col],[row+1,col],[row,col-1],[row,col+1]]) {
        const key = `${r}:${c}`;
        if (byCell.has(key) && !previous.has(key)) { previous.set(key, queue[cursor]); queue.push(key); }
      }
    }
    const pathKeys = [];
    if (previous.has(targetKey)) { for (let key = targetKey; key && key !== startKey; key = previous.get(key)) pathKeys.unshift(key); }
    const route = pathKeys.length ? pathKeys.map(key => byCell.get(key).id) : [target.id];
    const distance = route.length;
    if (distance < 1) throw new Error('Army is already at that plot');
    const speed = Math.max(1, Math.min(...soldiers.map(s => s.speed || 1)));
    return { clean, army, from, target, soldiers, route, distance, speed };
  }

  _scanSilverAssets() {
    const metadataFiles = fs.existsSync(METADATA_DIR)
      ? fs.readdirSync(METADATA_DIR).filter(name => /^[a-f0-9]{64}\.json$/.test(name))
      : [];
    return metadataFiles.flatMap(name => {
      const assetId = name.slice(0, -5);
      const saved = readDeedMetadata(assetId);
      const metadata = saved?.metadata;
      const silver = (metadata?.schema === 'goldnumista.plot-metal/v1' && metadata.metal === 'silver') ||
        (metadata?.schema === 'goldnumista.plot-resource/v1' && metadata.resource === 'silver');
      if (!saved?.verified || !silver || !metadata.issuer ||
          String(metadata.issuer).replace(/^@/, '').toLowerCase() === TREASURY) return [];
      return [{ assetId, metadata }];
    });
  }

  async _availablePlayerSilver(username) {
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    if (!this._silverAssetCache || Date.now() - this._silverAssetCache.at > 30000) {
      this._silverAssetCache = { at: Date.now(), assets: this._scanSilverAssets() };
    }
    const assets = this._silverAssetCache.assets;
    const reservedByAsset = new Map();
    for (const job of mintQueue.jobs) {
      if (job.type !== 'army_silver_payroll' || String(job.username || '').toLowerCase() !== clean) continue;
      for (const transfer of job.snapshot?.silverTransfers || []) {
        reservedByAsset.set(transfer.assetId, (reservedByAsset.get(transfer.assetId) || 0) + Number(transfer.amountUnits || 0));
      }
    }
    const balances = await Promise.all(assets.map(async asset => ({
      ...asset,
      balanceUnits: Math.max(0,
        Math.floor(Number(await chainAdapter.getAssetBalance(asset.assetId, clean)) -
          Number(reservedByAsset.get(asset.assetId) || 0)))
    })));
    return balances.filter(asset => asset.balanceUnits > 0);
  }

  async getArmyMarchEstimate(username, armyId, targetPlotId) {
    const plan = this._armyMarchPlan(username, armyId, targetPlotId, true);
    const silverUnits = Math.round(plan.soldiers.length * plan.distance *
      ARMY_SILVER_PER_TILE_PER_SOLDIER * CONFIG.CHAIN.UNITS_PER_NUM);
    const assets = await this._availablePlayerSilver(plan.clean);
    const availableUnits = assets.reduce((sum, asset) => sum + asset.balanceUnits, 0);
    return {
      armyId,
      targetPlotId: plan.target.id,
      distanceTiles: plan.distance,
      soldierCount: plan.soldiers.length,
      silverPerSoldierPerTile: ARMY_SILVER_PER_TILE_PER_SOLDIER,
      silverFineGrams: silverUnits / CONFIG.CHAIN.UNITS_PER_NUM,
      availableSilverFineGrams: availableUnits / CONFIG.CHAIN.UNITS_PER_NUM,
      canAfford: availableUnits >= silverUnits
    };
  }

  _startArmyMarch(plan, siege, payroll = null, mission = null) {
    const { army, from, target, route, distance, speed } = plan;
    const departedAt = new Date();
    army.originPlotId = from.id; army.startedAt = departedAt.toISOString(); army.departedAt = departedAt.toISOString();
    army.travelMs = Math.max(15000, distance * 60000 / speed);
    const timeCredit = Number(this.playerMarchTimeCreditMs?.[army.owner]) || 0;
    const usedCredit = Math.min(timeCredit, Math.max(0, army.travelMs - 15000));
    army.travelMs -= usedCredit;
    if (usedCredit > 0) this.playerMarchTimeCreditMs[army.owner] = timeCredit - usedCredit;
    army.marchTimeCreditUsedMs = usedCredit;
    army.targetPlotId = target.id; army.route = route; army.status = siege ? 'marching_to_siege' : 'marching';
    army.siegeTarget = !!siege; army.mission = mission || (siege ? 'siege' : 'march');
    army.departedBlock = Number(plan.departedBlock) || 0;
    const blockMs = chainAdapter.mode === 'simulate'
      ? (CONFIG.SIM.BLOCK_MS || 2000)
      : (CONFIG.NUMISTA.BLOCK_TIME_SECS * 1000);
    army.arrivalBlock = army.departedBlock + Math.max(1, Math.ceil(army.travelMs / blockMs));
    army.arrivesAt = new Date(departedAt.getTime() + army.travelMs).toISOString();
    army.pendingDispatch = null;
    if (payroll) army.lastSilverPayroll = payroll;
    this.scheduleSave(); return army;
  }

  async moveArmy(username, armyId, targetPlotId, siege = false, mission = null) {
    const plan = this._armyMarchPlan(username, armyId, targetPlotId, siege);
    plan.departedBlock = await chainAdapter.getHeight();
    if (!siege) return { pending: false, army: this._startArmyMarch(plan, false, null, mission) };
    if (this.pendingArmyPayments.has(plan.clean)) throw new Error('A silver payroll payment is already being prepared for this player');
    this.pendingArmyPayments.add(plan.clean);
    try {
      const silverUnits = Math.round(plan.soldiers.length * plan.distance *
        ARMY_SILVER_PER_TILE_PER_SOLDIER * CONFIG.CHAIN.UNITS_PER_NUM);
      const assets = await this._availablePlayerSilver(plan.clean);
      let remainingUnits = silverUnits;
      const silverTransfers = [];
      for (const asset of assets) {
        const amountUnits = Math.min(asset.balanceUnits, remainingUnits);
        if (amountUnits > 0) {
          silverTransfers.push({ assetId: asset.assetId, amountUnits });
          remainingUnits -= amountUnits;
        }
        if (!remainingUnits) break;
      }
      if (remainingUnits > 0) {
        const availableUnits = silverUnits - remainingUnits;
        throw new Error(`Attack requires ${(silverUnits / CONFIG.CHAIN.UNITS_PER_NUM).toFixed(3)} units of player-minted silver for ${plan.soldiers.length} soldiers across ${plan.distance} tiles; available ${(availableUnits / CONFIG.CHAIN.UNITS_PER_NUM).toFixed(3)}`);
      }

      const registrationSteps = this._registrationSteps([plan.clean, TREASURY]);
      const steps = [
        ...registrationSteps,
        ...silverTransfers.map((transfer, index) => ({
          key: `silver_pay_${index + 1}`,
          label: `Pay ${(transfer.amountUnits / CONFIG.CHAIN.UNITS_PER_NUM).toFixed(3)} units of silver`,
          operation: {
            accountIndex: 0,
            kind: 'transfer',
            assetId: transfer.assetId,
            assetType: 'fungible',
            from: plan.clean,
            to: TREASURY,
            amountUnits: transfer.amountUnits
          },
          compensate: {
            accountIndex: 0,
            kind: 'transfer',
            assetId: transfer.assetId,
            assetType: 'fungible',
            from: TREASURY,
            to: plan.clean,
            amountUnits: transfer.amountUnits
          }
        }))
      ];
      const snapshot = {
        armyId: plan.army.id,
        targetPlotId: plan.target.id,
        route: plan.route,
        distanceTiles: plan.distance,
        soldierIds: plan.soldiers.map(s => s.id),
        silverFineGrams: silverUnits / CONFIG.CHAIN.UNITS_PER_NUM,
        silverTransfers
      };
      plan.army.status = 'payroll_pending';
      plan.army.pendingDispatch = {
        targetPlotId: plan.target.id,
        distanceTiles: plan.distance,
        silverFineGrams: snapshot.silverFineGrams
      };
      try {
        const job = mintQueue.enqueue({
          type: 'army_silver_payroll',
          username: plan.clean,
          plotId: plan.target.id,
          assetId: silverTransfers[0]?.assetId || null,
          snapshot,
          meta: { name: `Army dispatch payroll · ${plan.army.name}` },
          steps
        });
        plan.army.payrollJobId = job.id;
        this.scheduleSave();
        return {
          pending: true,
          army: plan.army,
          silverFineGrams: snapshot.silverFineGrams,
          distanceTiles: plan.distance,
          job: mintQueue.publicJob(job)
        };
      } catch (err) {
        plan.army.status = 'idle';
        plan.army.pendingDispatch = null;
        plan.army.payrollJobId = null;
        registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
        throw err;
      }
    } finally {
      this.pendingArmyPayments.delete(plan.clean);
    }
  }

  resolveSiege(army) {
    const attacker = army.owner, target = this.getPlotById(army.targetPlotId);
    if (!target?.isClaimed || army.pendingBattleId) return null;
    const soldiers = (this.playerSoldiers[attacker] || []).filter(s => army.soldierIds.includes(s.id));
    if (!soldiers.length) { army.status = 'idle'; army.targetPlotId = null; army.siegeTarget = false; army.arrivesAt = null; target.siege = null; this.scheduleSave(); return null; }
    const battleId = randomUUID();
    const randomSeed = sha256Hex(battleId);
    let seed = Number.parseInt(randomSeed.slice(0, 8), 16) || 1;
    const roll = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const attackerPower = soldiers.reduce((sum, s) => sum + Number(s.attack || 0) + gearStat(s.weapon, 'attack'), 0);
    const defender = String(target.controller || target.castleOwner || target.owner || TREASURY).replace(/^@/, '').toLowerCase();
    const defenderArmies = (Array.isArray(this.playerArmies[defender]) ? this.playerArmies[defender] : []).filter(a => a.locationPlotId === target.id && a.status === 'idle');
    const defenderArmyIds = new Set(defenderArmies.map(a => a.id));
    const defendingSoldiers = (this.playerSoldiers[defender] || []).filter(s => defenderArmyIds.has(s.armyId));
    const garrisonBefore = Number(target.garrison || (target.isCastle ? 5 : 0));
    const defense = Math.max(1, garrisonBefore * (target.isCastle ? 2 : 1) + Number(target.fortificationLevel || 0) * 12 + defendingSoldiers.reduce((n, s) => n + Number(s.attack || 0) + Number(s.defense || 0) + gearStat(s.armor, 'defense') + gearStat(s.helmet, 'defense'), 0));
    const damage = Math.max(5, Math.floor(attackerPower * (0.45 + roll() * 0.25)));
    const healthBefore = Number(target.health ?? (target.isCastle ? 1000 : 100));
    const casualtyEvents = [];
    const recordCasualties = (roster, side, chance) => {
      if (!roster.length || roll() >= chance) return;
      const losses = Math.min(roster.length, Math.max(1, Math.floor(roster.length * Math.min(0.5, chance * 0.5))));
      roster.slice().sort((a, b) => a.hp - b.hp || a.id.localeCompare(b.id)).slice(0, losses).forEach(s => {
        const armor = Math.min(0.7, (Number(s.defense || 0) + gearStat(s.armor, 'defense') + gearStat(s.helmet, 'defense')) / 30);
        const damageToSoldier = Math.ceil(s.maxHp * (0.25 + roll() * 0.35) * (1 - armor));
        casualtyEvents.push({ side, soldierId: s.id, damage: damageToSoldier, killed: s.hp - damageToSoldier <= 0 });
      });
    };
    const totalPower = attackerPower + defense;
    recordCasualties(soldiers, 'attacker', Math.min(0.85, 0.25 + defense / totalPower * 0.5));
    recordCasualties(defendingSoldiers, 'defender', Math.min(0.85, 0.25 + attackerPower / totalPower * 0.5));
    const attackerSurvivors = soldiers.length - casualtyEvents.filter(event => event.side === 'attacker' && event.killed).length;
    const defenderSurvivors = defendingSoldiers.length - casualtyEvents.filter(event => event.side === 'defender' && event.killed).length;
    const garrisonDamage = target.isCastle ? Math.min(garrisonBefore, Math.max(1, Math.floor(damage / 25))) : 0;
    const captured = healthBefore - damage <= 0 && attackerSurvivors > 0 && garrisonBefore - garrisonDamage <= 0 && defenderSurvivors === 0;
    const at = new Date().toISOString();
    const summarizeSoldier = s => ({
      id: s.id,
      type: s.type,
      hp: s.hp,
      maxHp: s.maxHp,
      attack: s.attack,
      defense: s.defense,
      weapon: s.weapon ? { key: s.weapon.key, attack: s.weapon.attack, health: s.weapon.health, maxHealth: s.weapon.maxHealth } : null,
      armor: s.armor ? { key: s.armor.key, defense: s.armor.defense, hpBonus: s.armor.hpBonus, health: s.armor.health, maxHealth: s.armor.maxHealth } : null,
      helmet: s.helmet ? { key: s.helmet.key, defense: s.helmet.defense, hpBonus: s.helmet.hpBonus, health: s.helmet.health, maxHealth: s.helmet.maxHealth } : null
    });
    const equipmentWear = [...soldiers.map(s => ({ side: 'attacker', soldier: s })), ...defendingSoldiers.map(s => ({ side: 'defender', soldier: s }))]
      .map(({ side, soldier }) => ({
        side,
        soldierId: soldier.id,
        weapon: itemIsUsable(soldier.weapon) ? 1 : 0,
        armor: itemIsUsable(soldier.armor) ? 1 : 0,
        helmet: itemIsUsable(soldier.helmet) ? 1 : 0
      }));
    const report = { app: 'townforge-numista', schema: 'townforge.numista.battle/v1', sprite: assetSprite('item', 'knight'), battleId, randomSeed, at, attacker, defender, attackerPartyKey: this._partyForMember(attacker).key, defenderPartyKey: this._partyForMember(defender).key, attackerGuild: this.getGuildBadge(attacker), defenderGuild: this.getGuildBadge(defender), armyId: army.id, plotId: target.id, attackerRoster: soldiers.map(summarizeSoldier), defenderRoster: defendingSoldiers.map(summarizeSoldier), defenderState: { controller: target.controller || target.castleOwner || target.owner || TREASURY, garrison: garrisonBefore, fortificationLevel: target.fortificationLevel || 0, plotHealth: healthBefore, maxHealth: target.maxHealth || (target.isCastle ? 1000 : 100) }, attackerPower, defenderPower: defense, plotHealthBefore: healthBefore, plotDamage: damage, garrisonDamage, casualtyEvents, equipmentWear, captured, isCastle: !!target.isCastle, survivors: attackerSurvivors };
    const assetId = sha256Hex(`townforge-numista:battle:v1:${battleId}`);
    const hash = metadataHash(report);
    let registrationSteps = [];
    try {
      saveDeedMetadata(assetId, report);
      registrationSteps = this._registrationSteps([attacker]);
      const job = mintQueue.enqueue({
        type: 'battle_settlement', username: attacker, assetId,
        requiredConfirmations: REQUIRED_CONFIRMATIONS,
        snapshot: { report }, meta: { name: `Battle report ${target.label || target.id}`, plotId: target.id, battleId },
        steps: [
          ...registrationSteps,
          { key: 'create', label: 'Commit immutable battle report hash', operation: { accountIndex: 0, kind: 'create_asset', assetId, assetType: DEED_ASSET_TYPE, maxSupply: 1, metadataHash: hash } },
          { key: 'mint', label: 'Record battle report on chain', operation: { accountIndex: 0, kind: 'mint', assetId, assetType: DEED_ASSET_TYPE, recipient: attacker, amountUnits: 1 } }
        ]
      });
      army.status = 'awaiting_battle_confirmation'; army.pendingBattleId = battleId; army.arrivesAt = null;
      target.siege = { attacker, armyId: army.id, pendingBattleId: battleId, battleAssetId: assetId, settlementJobId: job.id };
      this.scheduleSave(); return { battleId, assetId, job: mintQueue.publicJob(job), message: 'Battle result awaits on-chain confirmation.' };
    } catch (error) {
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      army.status = 'besieging'; army.arrivesAt = new Date(Date.now() + SIEGE_BATTLE_INTERVAL_MS).toISOString();
      throw error;
    }
  }

  repairPlot(plotId, username) { const plot = this.getPlotById(plotId), clean = String(username || '').replace(/^@/, '').toLowerCase(); if (!plot?.isClaimed || (plot.owner !== clean && plot.controller !== clean)) throw new Error('Only the owner can repair this plot'); const cost = { wood: 10, iron: 2 }; for (const [r,n] of Object.entries(cost)) if (Number(plot.stockpile?.[r] || 0) < n) throw new Error(`Repair requires ${n} ${r}`); Object.entries(cost).forEach(([r,n]) => plot.stockpile[r] -= n); plot.health = Math.min(plot.maxHealth || 100, Number(plot.health || 0) + 250); this.scheduleSave(); return plot; }

  fortifyPlot(plotId, username) { const plot = this.getPlotById(plotId), clean = String(username || '').replace(/^@/, '').toLowerCase(); if (!plot?.isClaimed || (String(plot.owner || '').replace(/^@/, '').toLowerCase() !== clean && plot.controller !== clean)) throw new Error('Only the owner or controller can fortify this plot'); const level = Number(plot.fortificationLevel || 0); if (level >= 5) throw new Error('Fortification is already at the maximum level'); const cost = { wood: 20 * (level + 1), iron: 5 * (level + 1) }; for (const [r,n] of Object.entries(cost)) if (Number(plot.stockpile?.[r] || 0) < n) throw new Error(`Fortification level ${level + 1} requires ${n} ${r}`); Object.entries(cost).forEach(([r,n]) => plot.stockpile[r] = +(Number(plot.stockpile[r]) - n).toFixed(3)); plot.fortificationLevel = level + 1; plot.maxHealth = Number(plot.maxHealth || (plot.isCastle ? 1000 : 100)) + (plot.isCastle ? 150 : 25); plot.health = Math.min(plot.maxHealth, Number(plot.health || 0) + (plot.isCastle ? 150 : 25)); this.scheduleSave(); return plot; }

  getConquerableCastles() {
    return this.plots.filter(plot => plot.isCastle && plot.castleOwner === TREASURY);
  }

  recallArmy(username, armyId) {
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    const army = (Array.isArray(this.playerArmies[clean]) ? this.playerArmies[clean] : []).find(a => a.id === armyId);
    if (!army) throw new Error('Army not found');
    if (!['marching', 'marching_to_siege', 'besieging'].includes(army.status)) {
      throw new Error('Only a marching or besieging army can be recalled');
    }
    const elapsed = Math.max(0, Date.now() - Date.parse(army.departedAt || army.startedAt || Date.now()));
    const progress = army.travelMs ? Math.max(0, Math.min(1, elapsed / army.travelMs)) : 0;
    const refundedMarchMs = Math.round(Math.max(0, Number(army.travelMs || 0) - elapsed));
    this.playerMarchTimeCreditMs ||= {};
    this.playerMarchTimeCreditMs[clean] = (Number(this.playerMarchTimeCreditMs[clean]) || 0) + refundedMarchMs;
    const target = this.getPlotById(army.targetPlotId);
    if (target?.siege?.armyId === army.id) target.siege = null;
    if (army.status !== 'besieging') army.locationPlotId = army.originPlotId || army.locationPlotId;
    Object.assign(army, { status: 'idle', targetPlotId: null, route: [], siegeTarget: false, arrivesAt: null, originPlotId: null, startedAt: null, travelMs: null });
    army.lastRecall = { at: new Date().toISOString(), progress, refundedMarchMs, totalCreditMs: this.playerMarchTimeCreditMs[clean] };
    this.scheduleSave();
    return army;
  }

  purchasePeerage(username, titleKey) {
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    const catalog = {
      baron: { title: 'Baron / Baroness', price: 10 },
      viscount: { title: 'Viscount / Viscountess', price: 25 },
      earl: { title: 'Earl / Countess', price: 50 },
      marquess: { title: 'Marquess / Marchioness', price: 100 },
      duke: { title: 'Duke / Duchess', price: 250 },
      elector: { title: 'Sovereign Elector', price: 500 }
    };
    const peerage = catalog[titleKey];
    if (!peerage) throw new Error('Choose a valid peerage');
    const job = this._enqueueNumTransfer({
      type: 'title_purchase', from: clean, to: TREASURY, amount: peerage.price,
      description: `Royal Peerage: ${peerage.title}`,
      snapshot: { username: clean, title: peerage.title }
    });
    return { title: peerage.title, price: peerage.price, pending: true, job: mintQueue.publicJob(job) };
  }

  recruitSoldiers(username, unitType, count) {
    const clean = String(username || '').replace(/^@/, '').toLowerCase();
    if (!this.playerTitles[clean]) throw new Error('Buy your first peerage to unlock soldier recruitment');
    const catalog = { levy: { name: 'Levy Spearman', price: 1 }, archer: { name: 'Bowman', price: 3 }, cavalry: { name: 'Light Cavalry', price: 8 } };
    if (!Array.isArray(this.playerArmies[clean])) this.playerArmies[clean] = [];
    const unit = catalog[unitType];
    const quantity = Math.floor(Number(count));
    if (!unit || quantity < 1 || quantity > 100) throw new Error('Recruit 1 to 100 valid soldiers at a time');
    const requiredBuilding = UNIT_REQUIRED_BUILDING[unitType];
    if (requiredBuilding && !this.plots.some(p => p.isClaimed && String(p.owner || '').replace(/^@/, '').toLowerCase() === clean &&
        (p.structures || []).some(s => s.type === requiredBuilding))) {
      throw new Error(`Build a ${requiredBuilding === 'stable' ? 'Stable' : 'Barracks'} on one of your settlements to recruit ${unit.name}s`);
    }
    const cost = +(unit.price * quantity).toFixed(4);
    const job = this._enqueueNumTransfer({
      type: 'soldier_recruit', from: clean, to: TREASURY, amount: cost,
      description: `Recruit ${quantity} ${unit.name}${quantity === 1 ? '' : 's'}`,
      snapshot: { username: clean, unitType, count: quantity, cost }
    });
    return { pending: true, unitType, count: quantity, cost, job: mintQueue.publicJob(job), army: this.getArmy(clean) };
  }

  // Soldiers eat 0.1 wood/hour from their home plot. Unfed soldiers accumulate unpaidDays and slowly lose hp (never below 1).
  _tickUpkeep(hours) {
    if (hours <= 0) return;
    for (const roster of Object.values(this.playerSoldiers)) {
      if (!Array.isArray(roster)) continue;
      for (const soldier of roster) {
        if (!soldier.type) continue;
        const home = this.getPlotById(soldier.homePlotId);
        const need = SOLDIER_WOOD_UPKEEP_PER_HOUR * hours;
        if (home?.stockpile && Number(home.stockpile.wood || 0) >= need) {
          home.stockpile.wood = +(Number(home.stockpile.wood) - need).toFixed(9);
          soldier.unpaidDays = Math.max(0, Number(soldier.unpaidDays || 0) - hours / 24);
        } else {
          soldier.unpaidDays = Number(soldier.unpaidDays || 0) + hours / 24;
          if (soldier.unpaidDays >= 1) soldier.hp = Math.max(1, Number(soldier.hp) - hours * 0.5);
        }
      }
    }
  }

  _applyBattleSettlement(job) {
    const report = job.snapshot?.report;
    if (!report || this.battleLog.some(b => b.battleId === report.battleId)) return;
    const plot = this.getPlotById(report.plotId);
    const armies = this.playerArmies[report.attacker] || [];
    const army = armies.find(a => a.id === report.armyId);
    if (!plot || !army) throw new Error('Battle target or army no longer exists; chain report confirmed but local settlement needs recovery');
    plot.health = Math.max(0, report.plotHealthBefore - report.plotDamage);
    const rosterByOwner = { [report.attacker]: this.playerSoldiers[report.attacker] || [], [report.defender]: this.playerSoldiers[report.defender] || [] };
    for (const event of report.casualtyEvents || []) {
      const owner = event.side === 'defender' ? report.defender : report.attacker;
      const roster = rosterByOwner[owner] || [];
      const soldier = roster.find(s => s.id === event.soldierId);
      if (!soldier) continue;
      soldier.hp = Math.max(0, soldier.hp - Number(event.damage || 0));
      if (soldier.hp <= 0) {
        roster.splice(roster.indexOf(soldier), 1);
        for (const formation of (Array.isArray(this.playerArmies[owner]) ? this.playerArmies[owner] : [])) formation.soldierIds = formation.soldierIds.filter(id => id !== soldier.id);
      }
    }
    for (const wear of report.equipmentWear || []) {
      const owner = wear.side === 'defender' ? report.defender : report.attacker;
      const soldier = (rosterByOwner[owner] || []).find(s => s.id === wear.soldierId);
      if (!soldier) continue;
      for (const slot of ['weapon', 'armor', 'helmet']) {
        const item = soldier[slot];
        if (!item || item.health === undefined) continue;
        item.health = Math.max(0, Number(item.health) - Number(wear[slot] || 0));
      }
      refreshSoldierMaxHp(soldier);
    }
    if (plot.isCastle) plot.garrison = Math.max(0, Number(report.defenderState?.garrison || 0) - Number(report.garrisonDamage || 0));
    const mint = job.steps.find(step => step.key === 'mint' && !step.compensation);
    const result = { ...report, assetId: job.assetId, txHash: mint?.txHash || null, blockHeight: mint?.confirmedHeight || null, confirmations: job.requiredConfirmations, chainStatus: 'confirmed', casualties: (report.casualtyEvents || []).filter(e => e.killed).length };
    this.battleLog.unshift(result); this.battleLog = this.battleLog.slice(0, 500);
    const attackerParty = this._partyForMember(report.attacker);
    const defenderParty = this._partyForMember(report.defender);
    const war = this.wars.find(item => item.status === 'ACTIVE' &&
      ((item.attacker.key === attackerParty.key && item.defender.key === defenderParty.key) ||
       (item.defender.key === attackerParty.key && item.attacker.key === defenderParty.key)));
    if (war) {
      const attackScore = war.attacker.key === attackerParty.key ? war.score.attacker : war.score.defender;
      const defenseScore = war.attacker.key === defenderParty.key ? war.score.attacker : war.score.defender;
      const capturedByAttacker = !!report.captured;
      if (capturedByAttacker) {
        attackScore.battlesWon += 1;
        attackScore.plotsCaptured += 1;
      } else {
        defenseScore.battlesWon += 1;
      }
      attackScore.troopsDefeated += (report.casualtyEvents || []).filter(event => event.side === 'defender' && event.killed).length;
      defenseScore.troopsDefeated += (report.casualtyEvents || []).filter(event => event.side === 'attacker' && event.killed).length;
    }
    for (const treaty of this.treaties) {
      if (treaty.type !== 'joint_attack' || treaty.status !== 'ACTIVE' ||
          Number(result.blockHeight || 0) > Number(treaty.expiryBlockHeight) ||
          treaty.terms?.target?.key !== defenderParty.key ||
          !treaty.parties.some(party => party.key === attackerParty.key)) continue;
      if (!treaty.fulfilledBy.includes(attackerParty.key)) treaty.fulfilledBy.push(attackerParty.key);
      if (treaty.parties.every(party => treaty.fulfilledBy.includes(party.key))) {
        treaty.status = 'FULFILLED';
        treaty.settledAtBlock = Number(result.blockHeight) || Number(chainAdapter.capabilitiesSnapshot().chainHeight) || 0;
        this._releaseTreatyDeposits(treaty);
      }
    }
    army.pendingBattleId = null; army.locationPlotId = plot.id; army.originPlotId = null; army.startedAt = null; army.travelMs = null;
    if (report.captured && army.soldierIds.length) {
      plot.controller = report.attacker;
      if (plot.isCastle) { plot.castleOwner = report.attacker; plot.garrison = Math.max(1, Math.floor(army.soldierIds.length / 2)); plot.building = { ...plot.building, name: `Castle Keep - ${plot.name}`, type: 'castle_keep', category: 'military', garrison: plot.garrison }; }
      plot.health = Math.floor((plot.maxHealth || (plot.isCastle ? 1000 : 100)) * 0.35);
      army.targetPlotId = null; army.route = []; army.status = 'idle'; army.arrivesAt = null; army.siegeTarget = false; plot.siege = null;
    } else if (!army.soldierIds.length) {
      army.targetPlotId = null; army.route = []; army.status = 'idle'; army.arrivesAt = null; army.siegeTarget = false; plot.siege = null;
    } else {
      army.status = 'besieging'; army.arrivesAt = new Date(Date.now() + SIEGE_BATTLE_INTERVAL_MS).toISOString();
      plot.siege = { attacker: report.attacker, armyId: army.id, nextBattleAt: army.arrivesAt };
    }
    this.scheduleSave();
  }
}
