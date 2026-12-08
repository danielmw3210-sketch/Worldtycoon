import { CONFIG } from '../config.js';
import { mintQueue } from '../numista/mintQueue.js';
import { gameStore } from '../data/store.js';
import { chainLedger } from '../data/chainLedger.js';

export function registerDiplomacyRoutes(app, { requireSessionUser }) {
  const withUser = (req, res) => requireSessionUser(req, res);
  const fail = (res, error) => res.status(400).json({ error: error.message });

  app.get('/api/guilds', (_req, res) => res.json({
    guilds: gameStore.listGuilds(),
    foundingFeeNum: Number(CONFIG.GUILDS.FOUNDING_FEE_NUM) || 0
  }));
  app.get('/api/leaderboard', (_req, res) => {
    const standings = new Map();
    gameStore.plots.filter(plot => plot.isClaimed && plot.owner).forEach(plot => {
      const username = String(plot.owner).replace(/^@/, '').toLowerCase();
      const standing = standings.get(username) || { username, plots: 0, castles: 0, troops: 0 };
      standing.plots += 1;
      if (plot.isCastle) standing.castles += 1;
      standings.set(username, standing);
    });
    Object.entries(gameStore.playerSoldiers || {}).forEach(([username, soldiers]) => {
      const standing = standings.get(username);
      if (standing) standing.troops = Array.isArray(soldiers) ? soldiers.length : 0;
    });
    const players = [...standings.values()]
      .map(player => ({ ...player, guild: gameStore.getGuildBadge(player.username) }))
      .sort((a, b) => b.plots - a.plots || b.castles - a.castles || b.troops - a.troops || a.username.localeCompare(b.username))
      .slice(0, 100);
    res.json({ players });
  });
  app.get('/api/guilds/:id', (req, res) => {
    const guild = gameStore.getGuild(req.params.id);
    if (!guild) return res.status(404).json({ error: 'Guild not found' });
    res.json({ guild });
  });
  app.post('/api/guilds', (req, res) => {
    try {
      const username = withUser(req, res);
      if (!username) return;
      res.json({ success: true, ...gameStore.createGuild(username, req.body || {}) });
    } catch (error) { fail(res, error); }
  });
  app.post('/api/guilds/:id/apply', (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try { res.json(gameStore.applyToGuild(username, req.params.id)); } catch (error) { fail(res, error); }
  });
  app.post('/api/guilds/:id/invite', (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try { res.json(gameStore.inviteToGuild(username, req.params.id, req.body?.targetUsername)); } catch (error) { fail(res, error); }
  });
  app.post('/api/guilds/:id/join', (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try { res.json(gameStore.joinGuild(username, req.params.id)); } catch (error) { fail(res, error); }
  });
  app.post('/api/guilds/:id/members/:username/:action', (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try {
      res.json(gameStore.manageGuildMember(username, req.params.id, req.params.username, req.params.action));
    } catch (error) { fail(res, error); }
  });
  app.post('/api/guilds/:id/leave', (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try { res.json(gameStore.leaveGuild(username, req.params.id)); } catch (error) { fail(res, error); }
  });
  app.post('/api/guilds/:id/treasury/deposit', (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try {
      const guild = gameStore.guilds?.[req.params.id];
      if (!guild?.members?.[username]) throw new Error('Guild membership required');
      const amount = Number(req.body?.amount);
      const asset = String(req.body?.asset || 'NUM');
      if (!Number.isFinite(amount) || amount <= 0) throw new Error(`Enter a positive ${asset} amount`);
      if (asset !== 'NUM') {
        if (!['sNUM', 'gNUM'].includes(asset)) throw new Error('Asset must be NUM, sNUM, or gNUM');
        chainLedger.transferPegged(username, guild.treasuryAccount, asset, amount);
        return res.json({
          success: true, pending: false, asset, amount,
          balances: chainLedger.getPeggedBalance(username),
          guild: gameStore.getGuild(req.params.id)
        });
      }
      const job = gameStore._enqueueNumTransfer({
        type: 'guild_treasury_deposit', from: username, to: guild.treasuryAccount, amount,
        description: `Contribute ${amount} NUM to [${guild.tag}] Treasury`,
        snapshot: { guildId: guild.id }
      });
      res.json({ success: true, pending: true, job: mintQueue.publicJob(job), guild: gameStore.getGuild(req.params.id) });
    } catch (error) { fail(res, error); }
  });
  app.post('/api/guilds/:id/treasury/withdraw', (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try {
      const guild = gameStore.guilds?.[req.params.id];
      gameStore._requireGuildRole(guild, username, ['Leader', 'Officer']);
      const amount = Number(req.body?.amount);
      const asset = String(req.body?.asset || 'NUM');
      if (!Number.isFinite(amount) || amount <= 0) throw new Error(`Enter a positive ${asset} amount`);
      if (asset !== 'NUM') {
        if (!['sNUM', 'gNUM'].includes(asset)) throw new Error('Asset must be NUM, sNUM, or gNUM');
        chainLedger.transferPegged(guild.treasuryAccount, username, asset, amount);
        return res.json({
          success: true, pending: false, asset, amount,
          balances: chainLedger.getPeggedBalance(username),
          guild: gameStore.getGuild(req.params.id)
        });
      }
      if (!Number.isFinite(amount) || amount <= 0 || amount > Number(guild.treasuryNum || 0)) {
        throw new Error('Insufficient guild treasury balance');
      }
      const job = gameStore._enqueueNumTransfer({
        type: 'guild_treasury_withdraw', from: guild.treasuryAccount, to: username, amount,
        description: `Withdraw ${amount} NUM from [${guild.tag}] Treasury`,
        snapshot: { guildId: guild.id }
      });
      res.json({ success: true, pending: true, job: mintQueue.publicJob(job), guild: gameStore.getGuild(req.params.id) });
    } catch (error) { fail(res, error); }
  });
  app.post('/api/guilds/:id/treasury/resources', (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try {
      const guild = gameStore.guilds?.[req.params.id];
      if (!guild?.members?.[username]) throw new Error('Guild membership required');
      const plot = gameStore.getPlotById(req.body?.plotId);
      const resource = String(req.body?.resource || '').toLowerCase();
      const amount = Number(req.body?.amount);
      if (!plot || String(plot.owner || '').replace(/^@/, '').toLowerCase() !== username) throw new Error('Choose a plot you own');
      if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(Number(plot.stockpile?.[resource])) ||
          Number(plot.stockpile[resource]) < amount) throw new Error('Insufficient plot resource stockpile');
      plot.stockpile[resource] = +(Number(plot.stockpile[resource]) - amount).toFixed(6);
      guild.resources[resource] = +(Number(guild.resources[resource] || 0) + amount).toFixed(6);
      gameStore.scheduleSave();
      res.json({ success: true, guild: gameStore.getGuild(req.params.id) });
    } catch (error) { fail(res, error); }
  });

  app.get('/api/treaties', async (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try {
      await gameStore.tickDiplomacy();
      res.json({ treaties: gameStore.treaties.filter(treaty =>
        Object.values(treaty.signers || {}).includes(username) ||
        treaty.parties.some(party => gameStore._partyCanAct(party, username))) });
    } catch (error) { res.status(503).json({ error: `Treaty block-height check failed: ${error.message}` }); }
  });
  app.post('/api/treaties', async (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try { res.json({ success: true, treaty: await gameStore.proposeTreaty(username, req.body || {}) }); }
    catch (error) { fail(res, error); }
  });
  app.post('/api/treaties/:id/accept', async (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try {
      res.json({ success: true, treaty: await gameStore.acceptTreaty(username, req.params.id, req.body?.collateralNum) });
    } catch (error) { fail(res, error); }
  });
  app.get('/api/wars', (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    const memberParty = gameStore._partyForMember(username);
    res.json({ wars: gameStore.wars.filter(war =>
      gameStore._partyCanAct(war.attacker, username) ||
      gameStore._partyCanAct(war.defender, username) ||
      war.attacker?.key === memberParty.key ||
      war.defender?.key === memberParty.key) });
  });
  app.post('/api/wars', async (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try { res.json({ success: true, ...await gameStore.declareWar(username, req.body || {}) }); }
    catch (error) { fail(res, error); }
  });
  app.post('/api/wars/:id/resolve', (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try {
      const result = gameStore.resolveWar(username, req.params.id, req.body?.resolution, req.body?.reparations);
      res.json({ success: true, war: result.war || result, reparationJob: result.reparationJob || null });
    }
    catch (error) { fail(res, error); }
  });
  app.post('/api/wars/:id/battles', async (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try {
      const result = await gameStore.launchWarBattle(username, req.params.id, req.body?.armyId, req.body?.targetPlotId);
      res.json({ success: true, ...result });
    } catch (error) { fail(res, error); }
  });
  app.get('/api/wars/:id/battles', (req, res) => {
    const username = withUser(req, res);
    if (!username) return;
    try {
      const battles = gameStore.getWarBattles(username, req.params.id)
        .slice(0, Math.min(100, Math.max(1, Number(req.query.limit) || 25)));
      res.json({ battles });
    } catch (error) { fail(res, error); }
  });

  app.get('/api/army/marches', (_req, res) => res.json({ marches: gameStore.getMarchingArmies() }));
}
