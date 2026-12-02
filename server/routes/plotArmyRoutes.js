import { gameStore } from '../data/store.js';

export function registerPlotArmyRoutes(app, { requireSessionUser, toPublicPlot }) {
app.post('/api/plots/:id/build', (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const plot = gameStore.buildPlotStructure(req.params.id, username, req.body?.structureType);
    res.json({ success: true, plot: toPublicPlot(plot) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/army', (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;
  res.json({ army: gameStore.getArmy(username) });
});

app.post('/api/army/recruit', (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    res.json({ success: true, ...gameStore.recruitSoldiers(username, req.body?.unitType, req.body?.count) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/soldiers', (req, res) => { const username = requireSessionUser(req, res); if (!username) return; res.json({ soldiers: gameStore.playerSoldiers[username] || [], equipment: gameStore.getEquipment(username), army: gameStore.getArmy(username) }); });
app.post('/api/soldiers/:id/equip', (req, res) => { try { const username = requireSessionUser(req, res); if (!username) return; res.json({ success: true, ...gameStore.equipSoldier(username, req.params.id, req.body?.itemId) }); } catch (err) { res.status(400).json({ error: err.message }); } });
app.post('/api/soldiers/:id/heal', (req, res) => { try { const username = requireSessionUser(req, res); if (!username) return; res.json({ success: true, ...gameStore.healSoldier(username, req.params.id) }); } catch (err) { res.status(400).json({ error: err.message }); } });
app.post('/api/plots/:id/craft', (req, res) => { try { const username = requireSessionUser(req, res); if (!username) return; const out = gameStore.craftEquipment(req.params.id, username, req.body?.recipe); res.json({ success: true, ...out, plot: toPublicPlot(out.plot) }); } catch (err) { res.status(400).json({ error: err.message }); } });
app.post('/api/plots/:id/repair-equipment', (req, res) => { try { const username = requireSessionUser(req, res); if (!username) return; const out = gameStore.repairEquipment(req.params.id, username, req.body?.itemId); res.json({ success: true, ...out, plot: toPublicPlot(out.plot) }); } catch (err) { res.status(400).json({ error: err.message }); } });
app.post('/api/plots/:id/mint-equipment', (req, res) => { try { const username = requireSessionUser(req, res); if (!username) return; res.json({ success: true, ...gameStore.mintEquipment({ plotId: req.params.id, username, itemId: req.body?.itemId }) }); } catch (err) { res.status(400).json({ error: err.message }); } });
app.post('/api/plots/:id/metal-mint', (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const result = gameStore.mintPlotMetal({
      plotId: req.params.id,
      username,
      metal: req.body?.metal,
      form: req.body?.form,
      weightGrams: req.body?.weightGrams,
      purity: req.body?.purity
    });
    res.json({ success: true, ...result, plot: toPublicPlot(gameStore.getPlotById(req.params.id)) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post('/api/plots/:id/resource-mint', (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const result = gameStore.mintPlotResource({
      plotId: req.params.id,
      username,
      resource: req.body?.resource,
      amount: req.body?.amount
    });
    res.json({ success: true, ...result, plot: toPublicPlot(gameStore.getPlotById(req.params.id)) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post('/api/army/create', (req, res) => { try { const username = requireSessionUser(req, res); if (!username) return; res.json({ success: true, army: gameStore.createArmy(username, req.body?.name, req.body?.soldierIds) }); } catch (err) { res.status(400).json({ error: err.message }); } });
app.post('/api/army/:id/recall', (req, res) => { try { const username = requireSessionUser(req, res); if (!username) return; res.json({ success: true, army: gameStore.recallArmy(username, req.params.id) }); } catch (err) { res.status(400).json({ error: err.message }); } });
app.get('/api/army/:id/march-estimate', async (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const estimate = await gameStore.getArmyMarchEstimate(username, req.params.id, req.query.targetPlotId);
    res.json({ estimate });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post('/api/army/:id/move', async (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const mission = req.body?.mission || (req.body?.siege ? 'siege' : 'march');
    if (!['march', 'raid', 'siege', 'reinforce'].includes(mission)) {
      return res.status(400).json({ error: 'Mission must be march, raid, siege, or reinforce' });
    }
    const result = await gameStore.moveArmy(username, req.params.id, req.body?.targetPlotId, mission === 'siege', mission);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post('/api/plots/:id/repair', (req, res) => { try { const username = requireSessionUser(req, res); if (!username) return; const plot = gameStore.repairPlot(req.params.id, username); res.json({ success: true, plot: toPublicPlot(plot) }); } catch (err) { res.status(400).json({ error: err.message }); } });
app.post('/api/plots/:id/fortify', (req, res) => { try { const username = requireSessionUser(req, res); if (!username) return; const plot = gameStore.fortifyPlot(req.params.id, username); res.json({ success: true, plot: toPublicPlot(plot) }); } catch (err) { res.status(400).json({ error: err.message }); } });

// Town Hall: claim collected municipal taxes
app.post('/api/plots/:id/town-hall/claim-taxes', (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const result = gameStore.claimTownHallTaxes(req.params.id, username);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Income properties: collect accrued rent / utility yield
app.post('/api/plots/collect-all-income', (req, res) => { try { const username = requireSessionUser(req, res); if (!username) return; res.json(gameStore.collectAllIncome(username)); } catch (err) { res.status(400).json({ error: err.message }); } });

app.get('/api/castles', (req, res) => {
  res.json({ castles: gameStore.getConquerableCastles().map(toPublicPlot) });
});

app.post('/api/castles/:id/conquer', async (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    if (!req.body?.armyId) return res.status(400).json({ error: 'Choose an army to march on this castle' });
    const result = await gameStore.moveArmy(username, req.body.armyId, req.params.id, true);
    res.json({ success: true, ...result, message: 'Silver payroll is submitted; the army marches after confirmation.' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/plots/:id/collect-income', (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const result = gameStore.collectPlotIncome(req.params.id, username);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Income properties: upgrade one level (max 5)
app.post('/api/plots/:id/upgrade', (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const result = gameStore.upgradePlot(req.params.id, username);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ----------------------------------------------------
// MINT QUEUE / DEED METADATA
// ----------------------------------------------------
}
