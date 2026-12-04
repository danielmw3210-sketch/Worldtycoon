import { randomUUID } from 'crypto';
let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* JSON persistence remains available on older Node runtimes. */ }
import fs from 'fs';
import { dataPath } from './dataPaths.js';
import {
  generateGridPlots,
  generateResourceDeposits,
  baseIncomeForPrice,
  incomePerHourFor
} from './plotGrid.js';
import { CONFIG } from '../config.js';
import { mintQueue } from '../numista/mintQueue.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { chainLedger } from './chainLedger.js';
import { ChainActivityStore, numToAtomic } from './chainActivityStore.js';
import { userManager } from './users.js';
import { ensureNativeCreditClaimsTable } from '../payment/nativeCreditIdempotency.js';
import { resolvePlayerRecipient } from './transferRecipients.js';
import {
  NUM_ASSET_ID,
  DEED_SCHEMA,
  deedAssetId,
  deedMetadata,
  metadataHash,
  readDeedMetadata,
  METADATA_DIR,
  toUnits
} from './deedRegistry.js';

import { TREASURY, REQUIRED_CONFIRMATIONS, FAILED_JOB_STATUSES, round, PLOT_RESOURCES, SIEGE_BATTLE_INTERVAL_MS, RESOURCE_OFFLINE_CAP_HOURS } from './gameRules.js';
import { ResourceMethods } from './resourcesMethods.js';
import { EquipmentMethods } from './equipmentMethods.js';
import { MilitaryMethods } from './militaryMethods.js';
import { EconomyMethods } from './economyMethods.js';
import { SettlementMethods } from './settlementMethods.js';
import { MarketplaceMethods } from './marketplaceMethods.js';
import { CoinMethods } from './coinMethods.js';
import { DiplomacyMethods } from './diplomacyMethods.js';

class GameStore {
  constructor() {
    this.plots = generateGridPlots();
    this.plots.forEach(plot => { plot.maxHealth = plot.isCastle ? 1000 : 100; plot.health = plot.maxHealth; plot.fortificationLevel ||= 0; });
    this.mintLedger = [];
    this.statePath = process.env.NUMISTA_STATE_FILE || dataPath('gameState.json');
    this.databasePath = process.env.NUMISTA_DATABASE_FILE || dataPath('gameState.sqlite');
    this.gameDb = null;
    if (DatabaseSync) {
      try {
        this.gameDb = new DatabaseSync(this.databasePath);
        this.gameDb.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS game_state (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS battle_events (asset_id TEXT PRIMARY KEY, report_json TEXT NOT NULL, tx_hash TEXT NOT NULL, block_height INTEGER NOT NULL, created_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS wallet_transfer_reservations (job_id TEXT PRIMARY KEY, from_username TEXT NOT NULL, to_username TEXT NOT NULL, amount REAL NOT NULL, status TEXT NOT NULL CHECK (status IN (\'reserved\', \'completed\', \'rolled_back\')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL); INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(1, CURRENT_TIMESTAMP);');
        ensureNativeCreditClaimsTable(this.gameDb);
        this.chainActivity = new ChainActivityStore(this.gameDb);
      } catch (err) { console.warn('[store] SQLite unavailable; using JSON persistence:', err.message); this.gameDb = null; }
    }
    this.chainActivity ||= null;
    this.seasonStartedAt = null;
    this._saveTimer = null;
    this.pendingMining = new Map();
    this.pendingUsernameRegistrations = new Set();
    this._deedReconcileAt = 0;
    this._deedReconcilePromise = null;
    this.playerTitles = {};
    this.playerArmies = {};
    this.playerSoldiers = {};
    this.playerCoinPurses = {};
    this.peggedListings = [];
    this.playerEquipment = {};
    this.battleLog = [];
    this.guilds = {};
    this.treaties = [];
    this.wars = [];
    this.playerReputation = {};
    this.playerMarchTimeCreditMs = {};
    this.pendingArmyPayments = new Set();
    this.nativeDepositRetries = new Set();
    this._recoveredTransferReservations = new Set();
    this._lastResourceSaveAt = 0;

    if (this.gameDb) chainLedger.configure({ database: this.gameDb });

    // Default Auction House Listings
    this.auctions = [
      {
        id: "auc-001",
        title: "Highland Lithium & Granite Mineral Rights",
        plotId: "UK-HIG-001",
        seller: "scots_pioneer",
        currentBid: 0,
        highestBidder: null,
        buyoutPrice: 250.00,
        endsAt: new Date(Date.now() + 86400000 * 2).toISOString(),
        bidsCount: 0,
        category: "Mineral Rights"
      },
      {
        id: "auc-002",
        title: "Ancient Cornish Tin & Silver Smelting Relic NFT",
        plotId: "UK-COR-001",
        seller: "bristol_syndicate",
        currentBid: 0,
        highestBidder: null,
        buyoutPrice: 190.00,
        endsAt: new Date(Date.now() + 86400000 * 1.5).toISOString(),
        bidsCount: 0,
        category: "Historic Relic"
      },
      {
        id: "auc-003",
        title: "Radcliffe Architectural Master Blueprint #04",
        plotId: "UK-OXF-001",
        seller: "crown_treasury",
        currentBid: 0,
        highestBidder: null,
        buyoutPrice: 110.00,
        endsAt: new Date(Date.now() + 86400000 * 3).toISOString(),
        bidsCount: 0,
        category: "Building Blueprint"
      }
    ];

    // Default Stock Market Equities
    this.stocks = [
      {
        ticker: "UK-REIT",
        name: "UK Crown Land & Property Trust",
        price: 14.85,
        change24h: +4.2,
        dividendYield: 7.8,
        marketCap: 489000,
        volume: 34100,
        history: [13.2, 13.8, 14.1, 13.9, 14.5, 14.85]
      },
      {
        ticker: "NUM-MINE",
        name: "Numista Sovereign Mining Guild",
        price: 28.40,
        change24h: +8.5,
        dividendYield: 9.4,
        marketCap: 920000,
        volume: 81200,
        history: [24.0, 25.1, 26.3, 25.8, 27.2, 28.40]
      },
      {
        ticker: "TH-CORP",
        name: "Thames & Clyde Shipping Cartel",
        price: 8.65,
        change24h: -1.2,
        dividendYield: 6.2,
        marketCap: 215000,
        volume: 18400,
        history: [9.1, 8.9, 8.8, 8.7, 8.8, 8.65]
      },
      {
        ticker: "BNK-LOMB",
        name: "Lombard & Royal Vaults Depository",
        price: 42.10,
        change24h: +2.9,
        dividendYield: 8.9,
        marketCap: 1450000,
        volume: 95400,
        history: [39.5, 40.2, 40.8, 41.3, 41.5, 42.10]
      }
    ];

    this.userBanks = {};
    this.userStocks = {};

    mintQueue.load();
    mintQueue.setHandlers({
      onConfirmed: job => this._onJobConfirmed(job),
      onReverted: job => this._onJobReverted(job)
    });

    this.loadState();
    this._recoverJobs();

    const simulationTimer = setInterval(() => this.tickSimulation(), 15000);
    if (simulationTimer.unref) simulationTimer.unref();
    const reconcileTimer = setInterval(() => {
      chainLedger.reconcile().catch(() => {});
    }, CONFIG.CHAIN.RECONCILE_MS);
    if (reconcileTimer.unref) reconcileTimer.unref();
  }

  /* ------------------------------------------------------------------ */
  /* Persistence (claims / levels / accrued income survive restarts)    */
  /* ------------------------------------------------------------------ */

  loadState() {
    try {
      let raw = null;
      if (this.gameDb) {
        const row = this.gameDb.prepare('SELECT payload FROM game_state WHERE id = 1').get();
        if (row?.payload) raw = JSON.parse(row.payload);
      }
      if (!raw && fs.existsSync(this.statePath)) raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      if (!raw) return;
      // Begin the new game progression cleanly while retaining chain balances
      // and deeds, which are restored by the chain-backed systems.
      if (raw.gameVersion !== 3) {
        console.log('[store] Starting fresh game progression (version 3)');
        return;
      }
      this.seasonStartedAt = raw.seasonStartedAt || raw.savedAt || new Date().toISOString();
      if (Array.isArray(raw.mints)) this.mintLedger = raw.mints;
      if (raw.userBanks && typeof raw.userBanks === 'object') this.userBanks = raw.userBanks;
      if (raw.userStocks && typeof raw.userStocks === 'object') this.userStocks = raw.userStocks;
      if (raw.playerTitles && typeof raw.playerTitles === 'object') this.playerTitles = raw.playerTitles;
      if (raw.playerArmies && typeof raw.playerArmies === 'object') this.playerArmies = raw.playerArmies;
      Object.entries(this.playerArmies).forEach(([owner, formations]) => { if (!Array.isArray(formations)) this.playerArmies[owner] = []; });
      if (raw.playerSoldiers && typeof raw.playerSoldiers === 'object') this.playerSoldiers = raw.playerSoldiers;
      if (raw.playerCoinPurses && typeof raw.playerCoinPurses === 'object') this.playerCoinPurses = raw.playerCoinPurses;
      if (raw.playerEquipment && typeof raw.playerEquipment === 'object') this.playerEquipment = raw.playerEquipment;
      if (Array.isArray(raw.battleLog)) this.battleLog = raw.battleLog;
      if (raw.guilds && typeof raw.guilds === 'object') this.guilds = raw.guilds;
      if (Array.isArray(raw.treaties)) this.treaties = raw.treaties;
      if (Array.isArray(raw.wars)) this.wars = raw.wars;
      if (raw.playerReputation && typeof raw.playerReputation === 'object') this.playerReputation = raw.playerReputation;
      if (raw.playerMarchTimeCreditMs && typeof raw.playerMarchTimeCreditMs === 'object') this.playerMarchTimeCreditMs = raw.playerMarchTimeCreditMs;
      if (Array.isArray(raw.auctions)) this.auctions = raw.auctions;
      if (Array.isArray(raw.peggedListings)) this.peggedListings = raw.peggedListings;

      const byId = new Map(this.plots.map(p => [p.id, p]));
      let restored = 0;
      (raw.plots || []).forEach(saved => {
        const plot = byId.get(saved.id);
        if (!plot) return;
        plot.isClaimed = !!saved.isClaimed;
        plot.owner = saved.owner || null;
        plot.isCastle = !!saved.isCastle;
        plot.castleOwner = saved.castleOwner || null;
        plot.controller = saved.controller || plot.castleOwner || null;
        plot.garrison = Number(saved.garrison) || 0;
        plot.health = Number(saved.health) || (saved.isCastle ? 1000 : 100);
        plot.maxHealth = Number(saved.maxHealth) || plot.health;
        plot.fortificationLevel = Number(saved.fortificationLevel) || 0;
        plot.siege = saved.siege || null;
        plot.marketListing = saved.marketListing || null;
        plot.marketSaleJobId = saved.marketSaleJobId || null;
        if (saved.building) {
          plot.building = saved.building;
          if (plot.building.type === 'town_hall' && plot.building.stats) {
            plot.building.stats.treasuryBalance = 0;
            plot.building.stats.totalTaxesCollected = 0;
          }
        }
        plot.stockpile = saved.stockpile || plot.stockpile;
        plot.resourceDeposits = saved.resourceDeposits || plot.resourceDeposits;
        plot.resourceSeed = saved.resourceSeed || plot.resourceSeed;
        plot.structures = saved.structures || plot.structures;
        plot.lastResourceAt = saved.lastResourceAt || null;
        plot.mintReservations = saved.mintReservations || {};
        if (saved.pendingJobId || saved.nftState?.stage === 'pending') { plot.pendingJobId = null; plot.nftState = { ...this._normaliseNftState(plot, saved.nftState), stage: 'onchain', mintedAt: new Date().toISOString() }; }
        plot.nftState = this._normaliseNftState(plot, saved.nftState);
        if (plot.isClaimed) restored++;
      });

      const legacy = this.plots.filter(p => p.nftState?.stage === 'legacy_simulated').length;
      console.log(`[store] Restored ${restored} claimed plots from disk` +
        (legacy ? ` (${legacy} legacy simulated deed(s) marked)` : ''));
      if (this.gameDb && !this.gameDb.prepare('SELECT 1 AS present FROM game_state WHERE id = 1').get()) this.saveState();
    } catch (err) {
      console.warn('[store] Failed to load game state:', err.message);
    }
  }

  /**
   * The previous build "bridged" deeds by embedding fake tx_extra data. Those
   * records were never on chain. Normalise them so nothing pretends to be a
   * confirmed NFT.
   */
  _normaliseNftState(plot, saved) {
    const assetId = deedAssetId(plot.id);
    if (!saved) {
      // A claim from before the asset-mint queue existed has no chain deed.
      // Mark it legacy rather than pretending it is minted (or unminted).
      const legacy = !!plot.isClaimed;
      return {
        stage: legacy ? 'legacy_simulated' : 'unminted',
        assetId,
        tokenId: assetId,
        metadataHash: null,
        mintedAt: null,
        txHash: null,
        blockHeight: null,
        confirmations: 0,
        jobId: null,
        legacy
      };
    }

    let stage = saved.stage || 'unminted';
    if (stage === 'offchain' || stage === 'pending') stage = stage === 'pending' ? 'pending' : 'unminted';
    if (stage === 'unminted' && plot.isClaimed) stage = 'legacy_simulated';

    // Only a mint that went through a tracked queue job is a real chain deed.
    // Pre-Phase-0 records (seeded demo plots, tx_extra "bridges") are legacy.
    const realMint = stage === 'onchain' && !!saved.jobId && !!saved.txHash && !!saved.assetId;
    if (stage === 'onchain' && !realMint) stage = 'legacy_simulated';

    return {
      stage: realMint ? 'onchain' : stage,
      assetId,
      tokenId: assetId,
      metadataHash: saved.metadataHash || null,
      mintedAt: realMint ? (saved.mintedAt || null) : null,
      // Legacy/pre-Phase-0 records never carried a real chain tx.
      txHash: realMint ? (saved.txHash || null) : null,
      blockHeight: realMint ? (saved.blockHeight || null) : null,
      confirmations: realMint ? (saved.confirmations || REQUIRED_CONFIRMATIONS) : 0,
      jobId: realMint ? (saved.jobId || null) : null,
      confirmedAt: realMint ? (saved.confirmedAt || null) : null,
      legacy: !realMint && stage === 'legacy_simulated'
    };
  }

  /**
   * Deterministic building for a plot. Used both when a claim is first
   * submitted and when claimed plots are rebuilt from chain data after a
   * restart, so a recovered deed has the same property as the original claim.
   */
  _claimBuilding(plot, cost = null) {
    const price = Number(cost) || Number(plot.price) || CONFIG.ECONOMY.PLOT_CLAIM_PRICE_NUM;
    const baseIncomePerHour = baseIncomeForPrice(price, plot.rarity, 0.2);
    return {
      type: 'peasant_lodge',
      category: 'housing',
      level: 1,
      description: 'A humble homestead. It provides a small steady income and can be expanded into a local settlement.',
      adminOnly: false,
      variableYield: false,
      baseIncomePerHour,
      incomePerHour: incomePerHourFor(baseIncomePerHour, 1),
      stats: {
        accruedIncome: 0,
        totalIncomeCollected: 0,
        claimedAt: new Date().toISOString()
      },
      name: `Peasant Lodge - ${plot.label}`
    };
  }

  _applySettlementMilestone(plot, level) {
    if (plot.building?.type !== 'peasant_lodge' || ![5, 10].includes(Number(level))) return;
    const isCastle = Number(level) === 10;
    const previousMaxHealth = Math.max(1, Number(plot.maxHealth) || 100);
    const healthRatio = Math.max(0, Math.min(1, Number(plot.health ?? previousMaxHealth) / previousMaxHealth));
    const maxHealth = isCastle ? 1000 : 500;
    const owner = String(plot.owner || '').replace(/^@/, '').toLowerCase();

    plot.building.settlementForm = isCastle ? 'castle' : 'motte_and_bailey';
    plot.building.name = `${isCastle ? 'Castle Keep' : 'Motte-and-Bailey'} - ${plot.label}`;
    plot.building.description = isCastle
      ? 'A fortified stone castle, raised from a developed settlement.'
      : 'A timber-and-earth stronghold protecting a developed settlement.';
    plot.maxHealth = maxHealth;
    plot.health = Math.max(1, Math.round(maxHealth * healthRatio));

    if (isCastle) {
      plot.isCastle = true;
      plot.castleOwner = owner;
      plot.controller = owner;
    }
  }

  /**
   * Rebuild deed ownership from the chain.
   *
   * The queue journal and metadata files are only used as an index of which
   * asset IDs to look at. The chain is authoritative: an asset only becomes a
   * claimed plot when `get_numista_asset` says it exists and the recorded owner
   * actually holds one unit. This makes the runtime stateless across restarts
   * without ever pretending an off-chain record is a minted deed.
   */
  async reconcileChainDeeds({ force = false } = {}) {
    if (chainAdapter.mode !== 'live' && chainAdapter.mode !== 'simulate') return 0;
    if (this._deedReconcilePromise) return this._deedReconcilePromise;
    if (!force && Date.now() - this._deedReconcileAt < 15000) return 0;

    this._deedReconcilePromise = (async () => {
      this._deedReconcileAt = Date.now();
      const candidates = new Map();

      for (const job of [...mintQueue.jobs, ...mintQueue.history]) {
        if (job.type !== 'claim' || !job.plotId || !job.assetId) continue;
        const mint = job.steps?.find(step => step.key === 'mint' && !step.compensation);
        if (!mint || mint.status !== 'confirmed') continue;
        candidates.set(job.plotId, {
          plotId: job.plotId,
          assetId: job.assetId,
          username: String(job.username || '').toLowerCase() || null,
          job,
          mint
        });
      }

      // Metadata is an immutable chain-adjacent index. If the in-memory queue
      // was lost, it still tells us which asset IDs may be deeds.
      try {
        if (fs.existsSync(METADATA_DIR)) {
          for (const name of fs.readdirSync(METADATA_DIR)) {
            if (!name.endsWith('.json')) continue;
            const assetId = name.slice(0, -5);
            const payload = readDeedMetadata(assetId);
            if (payload?.metadata?.schema !== DEED_SCHEMA) continue;
            const plotId = payload?.metadata?.plotId;
            if (!plotId || candidates.has(plotId)) continue;
            candidates.set(plotId, { plotId, assetId, username: null, job: null, mint: null });
          }
        }
      } catch (err) {
        console.warn('[store] Could not scan deed metadata:', err.message);
      }

      let applied = 0;
      for (const candidate of candidates.values()) {
        const plot = this.getPlotById(candidate.plotId);
        if (!plot) continue;

        const asset = await chainAdapter.getAsset(candidate.assetId).catch(() => null);
        if (!asset) continue;

        let owner = candidate.username;
        let balance = owner
          ? Number(await chainAdapter.getAssetBalance(candidate.assetId, owner).catch(() => 0))
          : 0;

        if (balance < 1) {
          owner = null;
          for (const username of userManager.allUsernames()) {
            const units = Number(await chainAdapter.getAssetBalance(candidate.assetId, username).catch(() => 0));
            if (units >= 1) {
              owner = username;
              balance = units;
              break;
            }
          }
        }
        if (!owner || balance < 1) continue;

        const localOwner = String(plot.owner || '').replace(/^@/, '').toLowerCase();
        if (!plot.isCastle && plot.isClaimed && localOwner && localOwner !== owner) {
          // Secondary-market sales update the local owner before the deed
          // transfer is mirrored on-chain. Do not clobber that newer owner.
          continue;
        }

        const building = candidate.job?.snapshot?.building || this._claimBuilding(plot, candidate.job?.snapshot?.cost);
        const metadata = deedMetadata({ ...plot, buildingType: building?.type || null });
        const hash = candidate.job?.snapshot?.metadataHash || readDeedMetadata(candidate.assetId || deedAssetId(plot.id))?.metadataHash || metadataHash(metadata);
        const mintedAt = candidate.mint?.submittedAt || asset.created_at || new Date().toISOString();

        const recoveringPlot = !plot.isClaimed;
        plot.isClaimed = true;
        plot.owner = plot.isCastle ? (plot.castleOwner || TREASURY) : owner;
        plot.building = plot.building || building;
        if (!plot.structures?.length) plot.structures = [{ type: 'peasant_lodge', name: 'Peasant Lodge', level: 1 }];
        if (recoveringPlot && candidate.job?.snapshot?.resourceDeposits) {
          plot.resourceSeed = candidate.job.snapshot.resourceSeed;
          plot.resourceDeposits = { ...candidate.job.snapshot.resourceDeposits };
          if (candidate.job.snapshot.stockpile) plot.stockpile = { ...candidate.job.snapshot.stockpile };
        }
        plot.stockpile ||= { wood: 24, iron: 6, tin: 0, copper: 0, silver: 0, gold: 0 };
        plot.lastResourceAt ||= new Date().toISOString();
        plot.pendingJobId = null;
        plot.nftState = {
          stage: 'onchain',
          assetId: candidate.assetId,
          tokenId: candidate.assetId,
          metadataHash: hash,
          mintedAt,
          txHash: candidate.mint?.txHash || asset.tx_hash || null,
          blockHeight: candidate.mint?.confirmedHeight || asset.block_height || null,
          confirmations: Number(candidate.job?.requiredConfirmations) || REQUIRED_CONFIRMATIONS,
          jobId: candidate.job?.id || null,
          confirmedAt: candidate.mint?.submittedAt || null
        };
        applied += 1;
      }

      if (applied) console.log(`[store] Reconciled ${applied} on-chain deed(s) from chain data`);
      return applied;
    })().finally(() => {
      this._deedReconcilePromise = null;
    });

    return this._deedReconcilePromise;
  }

  saveState() {
    try {
      const payload = {
        gameVersion: 3,
        seasonStartedAt: this.seasonStartedAt || new Date().toISOString(),
        savedAt: new Date().toISOString(),
        mints: this.mintLedger,
        userBanks: this.userBanks,
        userStocks: this.userStocks,
        playerTitles: this.playerTitles,
        playerArmies: this.playerArmies,
        playerSoldiers: this.playerSoldiers,
        playerCoinPurses: this.playerCoinPurses,
        playerEquipment: this.playerEquipment,
        battleLog: this.battleLog,
        guilds: this.guilds,
        treaties: this.treaties,
        wars: this.wars,
        playerReputation: this.playerReputation,
        playerMarchTimeCreditMs: this.playerMarchTimeCreditMs,
        auctions: this.auctions,
        peggedListings: this.peggedListings,
        plots: this.plots
          .filter(p => p.isClaimed || p.pendingJobId || p.nftState?.stage !== 'unminted')
          .map(p => ({
            id: p.id,
            isClaimed: p.isClaimed,
            owner: p.owner,
            isCastle: !!p.isCastle,
            castleOwner: p.castleOwner || null,
            controller: p.controller || p.castleOwner || null,
            garrison: Number(p.garrison) || 0,
            health: Number(p.health) || (p.isCastle ? 1000 : 100),
            maxHealth: Number(p.maxHealth) || (p.isCastle ? 1000 : 100),
            fortificationLevel: Number(p.fortificationLevel) || 0,
            siege: p.siege || null,
            marketListing: p.marketListing || null,
            marketSaleJobId: p.marketSaleJobId || null,
            pendingJobId: p.pendingJobId || null,
            building: p.building,
            stockpile: p.stockpile,
            resourceDeposits: p.resourceDeposits,
            resourceSeed: p.resourceSeed,
            structures: p.structures,
            lastResourceAt: p.lastResourceAt,
            mintReservations: p.mintReservations || {},
            nftState: p.nftState
          }))
      };
      const serialized = JSON.stringify(payload);
      if (this.gameDb) {
        this.gameDb.exec('BEGIN IMMEDIATE');
        try {
          this.gameDb.prepare('INSERT INTO game_state(id, payload, updated_at) VALUES(1, ?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at').run(serialized, payload.savedAt);
          const putBattle = this.gameDb.prepare('INSERT INTO battle_events(asset_id, report_json, tx_hash, block_height, created_at) VALUES(?, ?, ?, ?, ?) ON CONFLICT(asset_id) DO UPDATE SET report_json=excluded.report_json, tx_hash=excluded.tx_hash, block_height=excluded.block_height');
          for (const battle of this.battleLog) if (battle.assetId && battle.txHash) putBattle.run(battle.assetId, JSON.stringify(battle), battle.txHash, Number(battle.blockHeight) || 0, battle.at || payload.savedAt);
          this.gameDb.exec('COMMIT');
        } catch (err) { this.gameDb.exec('ROLLBACK'); throw err; }
      }
      fs.writeFileSync(this.statePath, serialized, 'utf8');
      return true;
    } catch (err) {
      console.warn('[store] Failed to save game state:', err.message);
      return false;
    }
  }

  scheduleSave() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.saveState();
    }, 500);
  }

  /**
   * Re-apply journal outcomes that were written to disk before a restart.
   */
  _recoverTransferReservations() {
    if (!this.gameDb) return;

    const jobs = [...mintQueue.jobs, ...mintQueue.history].filter(job => job.type === 'transfer');
    const jobsById = new Map(jobs.map(job => [job.id, job]));
    const getReservation = this.gameDb.prepare(
      'SELECT job_id, from_username, to_username, amount, status FROM wallet_transfer_reservations WHERE job_id = ?'
    );
    const insertReservation = this.gameDb.prepare(
      `INSERT INTO wallet_transfer_reservations
       (job_id, from_username, to_username, amount, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'reserved', ?, ?)`
    );
    const timestamp = new Date().toISOString();

    for (const job of jobs) {
      let reservation = getReservation.get(job.id);
      const needsRecovery = ['queued', 'confirming', 'reverting', 'confirmed', 'reverted', 'failed', 'revert_failed']
        .includes(job.status) && (!job.gameApplied || ['queued', 'confirming', 'reverting'].includes(job.status));

      if (!reservation && needsRecovery) {
        this._runTransferTransaction(() => {
          const amount = Number(job.snapshot?.amount) || 0;
          const from = String(job.snapshot?.from || job.username || '').toLowerCase();
          const to = String(job.snapshot?.to || '').toLowerCase();
          if (job.snapshot?.durableTransferReservationVersion === 1) {
            chainLedger.lock(from, amount);
          } else {
            chainLedger.restoreLock(from, amount);
          }
          insertReservation.run(job.id, from, to, amount, timestamp, timestamp);
          mintQueue._saveNow();
        });
        this._recoveredTransferReservations.add(job.id);
        reservation = getReservation.get(job.id);
      } else if (reservation?.status === 'reserved' && !this._recoveredTransferReservations.has(job.id)) {
        this._runTransferTransaction(() => {
          chainLedger.restoreLock(reservation.from_username, Number(reservation.amount) || 0);
        });
        this._recoveredTransferReservations.add(job.id);
      }

      if (reservation?.status !== 'reserved') continue;
      if (job.status === 'confirmed') {
        job.gameApplied = false;
        this._onJobConfirmed(job);
      } else if (['reverted', 'failed', 'revert_failed'].includes(job.status)) {
        job.gameApplied = false;
        this._onJobReverted(job);
      }
    }

    const orphaned = this.gameDb.prepare(
      "SELECT job_id, from_username, amount FROM wallet_transfer_reservations WHERE status = 'reserved'"
    ).all().filter(row => !jobsById.has(row.job_id));
    for (const reservation of orphaned) {
      this._runTransferTransaction(() => {
        chainLedger.restoreLock(reservation.from_username, Number(reservation.amount) || 0);
        chainLedger.unlock(reservation.from_username, Number(reservation.amount) || 0);
        this.gameDb.prepare(
          "UPDATE wallet_transfer_reservations SET status = 'rolled_back', updated_at = ? WHERE job_id = ? AND status = 'reserved'"
        ).run(new Date().toISOString(), reservation.job_id);
      });
    }
  }

  _runTransferTransaction(callback) {
    if (!this.gameDb) throw new Error('Durable wallet transfers require the SQLite database');
    return this._runAtomicDbTransaction(callback);
  }

  _runAtomicDbTransaction(callback) {
    if (!this.gameDb) return callback();
    if (chainLedger.inDatabaseTransaction) return callback();
    const queuedJobIds = new Set(mintQueue.jobs.map(job => job.id));
    const pendingRegistrations = new Set(this.pendingUsernameRegistrations);
    try {
      return chainLedger.withDatabaseTransaction(callback);
    } catch (error) {
      mintQueue.jobs = mintQueue.jobs.filter(job => queuedJobIds.has(job.id));
      this.pendingUsernameRegistrations.clear();
      for (const username of pendingRegistrations) this.pendingUsernameRegistrations.add(username);
      mintQueue._saveNow();
      throw error;
    }
  }

  _createAtomicSwap({
    swapId,
    swapType,
    assetKey,
    seller,
    buyer = null,
    amount = null,
    expiresAt = null,
    payload = {}
  }) {
    if (!this.chainActivity) return null;
    return this._runAtomicDbTransaction(() => this.chainActivity.createAtomicSwap({
      swapId,
      nonce: randomUUID(),
      swapType,
      assetKey,
      seller,
      buyer,
      amountAtomic: amount == null ? null : numToAtomic(amount),
      expiresAt,
      payload
    }));
  }

  _ensureAtomicSwap(options) {
    if (!this.chainActivity) return null;
    const existing = this.chainActivity.getAtomicSwap(options.swapId);
    return existing || this._createAtomicSwap(options);
  }

  _recordAtomicSwapJob(swapId, job, { operation, buyer, amount, payload, confirmBuyer = true }) {
    if (!this.chainActivity) return null;
    return this.chainActivity.updateLockedAtomicSwap(swapId, {
      nonce: randomUUID(),
      operation,
      buyer,
      amountAtomic: numToAtomic(amount),
      jobId: job.id,
      payload,
      confirmBuyer
    });
  }

  _completeAtomicSwap(swapId) {
    if (!this.chainActivity) return;
    const swap = this.chainActivity.getAtomicSwap(swapId);
    if (!swap || swap.state === 'completed') return;
    if (swap.state !== 'locked') throw new Error(`Atomic swap ${swapId} cannot complete from ${swap.state}`);
    this.chainActivity.transitionAtomicSwap(swapId, 'locked', 'completed');
  }

  _expireAtomicSwap(swapId) {
    if (!this.chainActivity) return;
    const swap = this.chainActivity.getAtomicSwap(swapId);
    if (!swap || ['completed', 'expired', 'refunded'].includes(swap.state)) return;
    this.chainActivity.transitionAtomicSwap(swapId, swap.state, 'expired');
  }

  _refundAndReopenAtomicSwap(swapId, {
    buyer = undefined,
    amountAtomic = undefined
  } = {}) {
    if (!this.chainActivity) return null;
    return this._runAtomicDbTransaction(() => {
      const swap = this.chainActivity.getAtomicSwap(swapId);
      if (!swap || swap.state !== 'locked') return null;
      this.chainActivity.transitionAtomicSwap(swapId, 'locked', 'refunded');
      return this.chainActivity.createAtomicSwap({
        swapId: `${swapId}:retry:${randomUUID()}`,
        nonce: randomUUID(),
        swapType: swap.swap_type,
        assetKey: swap.asset_key,
        seller: swap.seller,
        buyer: buyer === undefined ? swap.buyer : buyer,
        amountAtomic: amountAtomic === undefined ? swap.amount_atomic : amountAtomic,
        expiresAt: swap.expires_at,
        payload: swap.payload
      });
    });
  }

  _auctionSwapId(auction) {
    return auction?.atomicSwapId || auction?.id;
  }

  _plotListingSwapId(plot) {
    return plot?.marketListing?.atomicSwapId || `plot-listing:${plot?.id}`;
  }

  _recoverAtomicSwapGameState(job) {
    const snapshot = job.snapshot || {};
    if (job.type === 'auction_bid') {
      const auction = this.auctions.find(item => item.id === snapshot.auctionId);
      if (auction && Number(auction.currentBid) < Number(snapshot.bidAmount)) {
        auction.currentBid = Number(snapshot.bidAmount) || auction.currentBid;
        auction.highestBidder = snapshot.username;
        auction.bidsCount += 1;
      }
      if (auction) {
        auction.pendingBidJobId = null;
        auction.escrowOnChain = true;
      }
    } else if (job.type === 'auction_settlement' || job.type === 'auction_buyout') {
      const auction = this.auctions.find(item => item.id === snapshot.auctionId);
      if (auction && auction.status !== 'settled') {
        const buyer = job.type === 'auction_settlement' ? snapshot.previousBidder : snapshot.from;
        this._transferAuctionAsset(auction, buyer);
      }
    } else if (job.type === 'plot_sale') {
      const plot = this.getPlotById(snapshot.plotId);
      if (plot && String(plot.owner || '').replace(/^@/, '').toLowerCase() ===
        String(snapshot.to || '').replace(/^@/, '').toLowerCase()) {
        const buyer = String(snapshot.from || '').toLowerCase();
        plot.owner = buyer;
        if (plot.isCastle) {
          plot.castleOwner = buyer;
          plot.controller = buyer;
        }
        plot.marketListing = null;
        plot.marketSaleJobId = null;
      }
    }
    this.scheduleSave();
  }

  _recoverAtomicSwapRollbackState(job) {
    const snapshot = job.snapshot || {};
    if (job.type === 'auction_bid') {
      const auction = this.auctions.find(item => item.id === snapshot.auctionId);
      if (auction) auction.pendingBidJobId = null;
    } else if (job.type === 'auction_settlement' || job.type === 'auction_buyout') {
      const auction = this.auctions.find(item => item.id === snapshot.auctionId);
      if (auction) {
        auction.status = 'active';
        auction.settlementJobId = null;
      }
    } else if (job.type === 'plot_sale') {
      const plot = this.getPlotById(snapshot.plotId);
      if (plot?.marketSaleJobId === job.id) plot.marketSaleJobId = null;
    }
    this.scheduleSave();
  }

  _runAtomicSwapCallback(job, phase, callback) {
    if (!this.chainActivity) return callback();
    const active = this._atomicSwapCallbacks || (this._atomicSwapCallbacks = new Set());
    if (active.has(job.id)) return callback();

    const snapshot = job.snapshot || {};
    const swapId = job.type === 'plot_sale'
      ? snapshot.atomicSwapId || `plot-listing:${snapshot.plotId}`
      : snapshot.atomicSwapId || snapshot.auctionId;
    if (this.chainActivity.hasAtomicSwapSettlement(job.id, phase)) {
      if (phase === 'confirmed') this._recoverAtomicSwapGameState(job);
      else this._recoverAtomicSwapRollbackState(job);
      job.gameApplied = true;
      mintQueue._saveSoon();
      return;
    }

    const auctionIndex = this.auctions.findIndex(item => item.id === snapshot.auctionId);
    const plotIndex = this.plots.findIndex(item => item.id === snapshot.plotId);
    const auctionBefore = auctionIndex >= 0 ? structuredClone(this.auctions[auctionIndex]) : null;
    const plotBefore = plotIndex >= 0 ? structuredClone(this.plots[plotIndex]) : null;
    active.add(job.id);
    try {
      return this._runAtomicDbTransaction(() => {
        if (this.chainActivity.hasAtomicSwapSettlement(job.id, phase)) {
          if (phase === 'confirmed') this._recoverAtomicSwapGameState(job);
          else this._recoverAtomicSwapRollbackState(job);
          job.gameApplied = true;
          return;
        }
        const result = callback();
        if (phase === 'confirmed') {
          if (['plot_sale', 'auction_buyout', 'auction_settlement'].includes(job.type)) {
            this._completeAtomicSwap(swapId);
          }
        }
        this.chainActivity.recordAtomicSwapSettlement({ jobId: job.id, phase, swapId });
        return result;
      });
    } catch (error) {
      if (auctionBefore) this.auctions[auctionIndex] = auctionBefore;
      if (plotBefore) this.plots[plotIndex] = plotBefore;
      if (phase === 'confirmed') job.gameApplied = false;
      throw error;
    } finally {
      active.delete(job.id);
    }
  }

  async recoverAtomicSwaps() {
    if (!this.chainActivity) return;
    for (const auction of this.auctions || []) {
      if (!auction?.id || auction.status && !['active', 'buyout_pending', 'settlement_pending'].includes(auction.status)) continue;
      if (!auction.assetRef || !['Land Plot', 'Pre-1920 Coin', 'Peerage Title'].includes(auction.category)) continue;
      const assetKey = `${auction.category}:${auction.assetRef}`;
      const activeSwap = this.chainActivity.getActiveAtomicSwapByAsset(assetKey);
      auction.atomicSwapId = activeSwap?.swap_id || auction.atomicSwapId || auction.id;
      this._ensureAtomicSwap({
        swapId: auction.atomicSwapId,
        swapType: 'auction',
        assetKey,
        seller: auction.seller,
        buyer: auction.highestBidder || null,
        amount: auction.highestBidder ? auction.currentBid : null,
        expiresAt: auction.endsAt,
        payload: { category: auction.category, assetRef: auction.assetRef }
      });
    }
    for (const plot of this.plots || []) {
      const listing = plot.marketListing;
      if (!listing || !plot.id) continue;
      const assetKey = `Land Plot:${plot.id}`;
      const activeSwap = this.chainActivity.getActiveAtomicSwapByAsset(assetKey);
      listing.atomicSwapId = activeSwap?.swap_id || listing.atomicSwapId || `plot-listing:${plot.id}`;
      this._ensureAtomicSwap({
        swapId: listing.atomicSwapId,
        swapType: 'plot_sale',
        assetKey,
        seller: listing.seller,
        amount: listing.priceNum,
        payload: { plotId: plot.id }
      });
    }

    const persistedSwaps = this.gameDb.prepare(
      'SELECT swap_id, swap_type, buyer, amount_atomic, state, job_id FROM atomic_swaps WHERE job_id IS NOT NULL'
    ).all();
    for (const swap of persistedSwaps) {
      const job = mintQueue.getJob(swap.job_id);
      if (!job) continue;
      const auction = this.auctions.find(item =>
        item.id === swap.swap_id || item.atomicSwapId === swap.swap_id
      );
      const plot = swap.swap_type === 'plot_sale'
        ? this.plots.find(item => item.marketListing?.atomicSwapId === swap.swap_id) ||
          this.getPlotById(String(swap.swap_id).replace(/^plot-listing:/, ''))
        : null;
      if (swap.state === 'completed' && job.status === 'confirmed') {
        this._recoverAtomicSwapGameState(job);
        continue;
      }
      if (job.type === 'auction_bid' && auction) {
        if (['failed', 'reverted', 'revert_failed'].includes(job.status)) {
          this.chainActivity.clearAtomicSwapJob(swap.swap_id, job.id);
        } else {
          if (swap.buyer) auction.highestBidder = swap.buyer;
          if (swap.amount_atomic) auction.currentBid = Number(BigInt(swap.amount_atomic)) / 1e12;
        }
        if (!['confirmed', 'failed', 'reverted', 'revert_failed'].includes(job.status)) {
          auction.pendingBidJobId = job.id;
        }
      } else if (job.type === 'auction_settlement' && auction) {
        if (['failed', 'reverted', 'revert_failed'].includes(job.status)) {
          this.chainActivity.clearAtomicSwapJob(swap.swap_id, job.id);
          auction.status = 'active';
          auction.settlementJobId = null;
        } else {
          auction.settlementJobId = job.id;
          auction.status = 'settlement_pending';
        }
      } else if (job.type === 'auction_buyout' && auction) {
        if (['failed', 'reverted', 'revert_failed'].includes(job.status)) {
          this.chainActivity.clearAtomicSwapJob(swap.swap_id, job.id);
          auction.status = 'active';
          auction.settlementJobId = null;
        } else {
          auction.settlementJobId = job.id;
          auction.status = 'buyout_pending';
        }
      } else if (job.type === 'plot_sale' && plot) {
        if (['failed', 'reverted', 'revert_failed'].includes(job.status)) {
          this.chainActivity.clearAtomicSwapJob(swap.swap_id, job.id);
          plot.marketSaleJobId = null;
        } else {
          plot.marketSaleJobId = job.id;
        }
      }
    }

    const now = Date.now();
    const active = this.gameDb.prepare(
      "SELECT swap_id, swap_type, buyer, expires_at FROM atomic_swaps WHERE state IN ('pending', 'locked')"
    ).all();
    for (const swap of active) {
      if (swap.buyer || !swap.expires_at || Date.parse(swap.expires_at) > now) continue;
      this._expireAtomicSwap(swap.swap_id);
      if (swap.swap_type === 'auction') {
        const auction = this.auctions.find(item =>
          item.id === swap.swap_id || item.atomicSwapId === swap.swap_id
        );
        if (auction && !auction.highestBidder) auction.status = 'expired';
      }
    }
    await this.sweepExpiredAuctions();
  }

  _settleTransferReservation(job, confirmed) {
    const settled = this._runTransferTransaction(() => {
      const reservation = this.gameDb.prepare(
        'SELECT from_username, to_username, amount, status FROM wallet_transfer_reservations WHERE job_id = ?'
      ).get(job.id);
      if (!reservation || reservation.status !== 'reserved') return false;

      const from = reservation.from_username;
      const to = reservation.to_username;
      const amount = Number(reservation.amount) || 0;
      const timestamp = new Date().toISOString();

      if (confirmed) {
        this._recordRegistrations(job);
        const step = job.steps.find(item => item.key === 'transfer');
        const reference = step?.txHash || job.id;
        const debitReason = `in_game_transfer_debit:${from}`;
        const creditReason = `in_game_transfer_credit:${to}`;
        const debitExists = this.chainActivity?.hasLedgerEntry(debitReason, reference) || false;
        const creditExists = this.chainActivity?.hasLedgerEntry(creditReason, reference) || false;
        if (debitExists !== creditExists) {
          throw new Error(`Transfer ${job.id} has an incomplete durable ledger entry`);
        }
        if (!debitExists && this.chainActivity) {
          this.chainActivity.insertLedgerEntry({
            userId: from,
            deltaAtomic: `-${numToAtomic(amount)}`,
            reason: debitReason,
            refTxid: reference
          });
          this.chainActivity.insertLedgerEntry({
            userId: to,
            deltaAtomic: numToAtomic(amount),
            reason: creditReason,
            refTxid: reference
          });
        }
        if (!debitExists) {
          const spent = chainLedger.settleSpend(from, amount);
          if (Math.abs(spent - amount) > 0.000001) {
            throw new Error(`Transfer ${job.id} reservation is incomplete`);
          }
          chainLedger.receiveChain(to, amount);
          chainLedger.recordChainMove({
            username: from,
            amount: -amount,
            description: `Sent to @${to}`,
            txHash: step?.txHash,
            height: step?.confirmedHeight,
            jobId: job.id
          });
          chainLedger.recordChainMove({
            username: to,
            amount,
            description: `Received from @${from}`,
            txHash: step?.txHash,
            height: step?.confirmedHeight,
            jobId: job.id
          });
        } else {
          chainLedger.unlock(from, amount);
        }
      } else {
        const unlocked = chainLedger.unlock(from, amount);
        if (Math.abs(unlocked - amount) > 0.000001) {
          throw new Error(`Transfer ${job.id} reservation could not be fully released`);
        }
        chainLedger.recordChainMove({
          username: from,
          amount: 0,
          description: `Transfer to @${to} reverted`,
          status: 'reverted',
          jobId: job.id
        });
      }

      this.gameDb.prepare(
        'UPDATE wallet_transfer_reservations SET status = ?, updated_at = ? WHERE job_id = ? AND status = ?'
      ).run(confirmed ? 'completed' : 'rolled_back', timestamp, job.id, 'reserved');
      return true;
    });
    if (settled) {
      job.gameApplied = true;
      mintQueue._saveNow();
      this.scheduleSave();
    }
    return settled;
  }

  _settleDepositJob(job) {
    if (this.seasonStartedAt && Date.parse(job.createdAt || 0) < Date.parse(this.seasonStartedAt)) {
      job.gameApplied = true;
      mintQueue._saveSoon();
      return;
    }

    const username = String(job.username || '').toLowerCase();
    const amount = Number(job.snapshot?.amount) || 0;
    const snapshot = job.snapshot || {};
    const mintStep = job.steps.find(step => step.key === 'mint');
    const reference = snapshot.nativeTxHash || snapshot.depositTxHash || job.id;
    const reason = `native_deposit:${username}`;
    const txids = [
      ...(Array.isArray(snapshot.depositTxHashes) ? snapshot.depositTxHashes : []),
      snapshot.depositTxHash,
      snapshot.nativeTxHash
    ];

    const apply = () => {
      const alreadyCredited = this.chainActivity?.hasLedgerEntry(reason, reference) || false;
      if (!alreadyCredited && this.chainActivity) {
        this.chainActivity.insertLedgerEntry({
          userId: username,
          deltaAtomic: numToAtomic(amount),
          reason,
          refTxid: reference
        });
      }
      if (!alreadyCredited) {
        chainLedger.dropPending(username, amount);
        chainLedger.receiveChain(username, amount);
        chainLedger.recordChainMove({
          username,
          amount,
          description: `Native NUM deposit settled (${snapshot.depositTxHash?.slice(0, 10) || 'chain'}...)`,
          txHash: mintStep?.txHash || snapshot.depositTxHash,
          height: mintStep?.confirmedHeight,
          jobId: job.id,
          assetId: job.assetId
        });
      }
      this.chainActivity?.markTransactionsCredited(txids, username);
    };

    if (this.gameDb) chainLedger.withDatabaseTransaction(apply);
    else apply();
    job.gameApplied = true;
    this._recordRegistrations(job);
    mintQueue._saveNow();
    this.scheduleSave();
  }

  recoverPendingCrownCoinJobs() {
    const jobs = [...mintQueue.jobs, ...mintQueue.history];
    let restored = 0;
    let queueChanged = false;
    for (const coin of this.mintLedger.flatMap(entry => entry.coins || [entry])) {
      if (!['melt_pending', 'withdraw_pending'].includes(coin.status)) continue;
      const type = coin.status === 'melt_pending' ? 'crown_coin_melt' : 'crown_coin_withdraw';
      const job = jobs.find(item => item.id === coin.pendingJobId) ||
        mintQueue.jobs.find(item => item.type === type && item.snapshot?.serial === coin.serial);
      if (!job) {
        const transaction = coin.pendingJobId
          ? chainLedger.getCrownBridgeTransaction(coin.pendingJobId)
          : null;
        if (transaction?.state === 'reserved') {
          chainLedger.refundCrownCoinWithdrawal(transaction.jobId, coin.serial,
            transaction.username, transaction.asset, transaction.amount);
          coin.status = 'locked';
        } else if (transaction?.state === 'completed') {
          coin.owner = transaction.username;
          coin.status = 'owned';
        } else if (transaction?.state === 'credited') {
          coin.owner = TREASURY;
          coin.status = 'locked';
        } else {
          coin.status = coin.status === 'melt_pending' ? 'owned' : 'locked';
        }
        delete coin.pendingJobId;
        delete coin.pendingOwner;
        restored += 1;
        continue;
      }

      if (coin.status === 'melt_pending' && job.type === 'crown_coin_melt' &&
          job.status === 'confirmed' && job.gameApplied &&
          !chainLedger.getCrownBridgeTransaction(job.id)) {
        chainLedger.adoptPreCreditedCrownCoinMelt(
          job.id, coin.serial, job.snapshot.username, job.snapshot.asset, job.snapshot.amount
        );
      }

      if (coin.status === 'withdraw_pending') {
        let transaction = chainLedger.getCrownBridgeTransaction(job.id);
        if (!transaction && job.snapshot?.bridgeVersion === 1) {
          if (job.steps.some(step => step.status !== 'pending')) {
            console.error(`[crown-bridge] Withdrawal ${job.id} has no pegged reservation after chain processing began; manual reconciliation required`);
            continue;
          }
          mintQueue.jobs = mintQueue.jobs.filter(item => item.id !== job.id);
          queueChanged = true;
          coin.status = 'locked';
          delete coin.pendingJobId;
          delete coin.pendingOwner;
          restored += 1;
          continue;
        }
        if (!transaction) {
          const legacyState = job.status === 'confirmed'
            ? 'completed'
            : job.status === 'revert_failed' ? 'reserved'
              : FAILED_JOB_STATUSES.has(job.status) ? 'refunded' : 'reserved';
          transaction = chainLedger.adoptPreDebitedCrownCoinWithdrawal(
            job.id, coin.serial, job.snapshot.username, job.snapshot.asset, job.snapshot.amount, legacyState
          );
        }
      }

      coin.pendingJobId = job.id;
      if (job.status === 'confirmed') this._onJobConfirmed(job);
      else if (FAILED_JOB_STATUSES.has(job.status)) this._onJobReverted(job);
      restored += 1;
    }

    if (queueChanged && !mintQueue._saveNow()) {
      throw new Error('Could not persist Crown Coin bridge recovery');
    }
    if (restored && !this.saveState()) {
      throw new Error('Could not persist recovered Crown Coin bridge state');
    }
    return restored;
  }

  _recoverJobs() {
    this._recoverTransferReservations();
    const all = [...mintQueue.jobs, ...mintQueue.history];
    let recovered = 0;
    for (const job of all) {
      if (job.type === 'transfer') continue;
      if (['guild_found', 'guild_treasury_deposit', 'guild_treasury_withdraw', 'war_reparation', 'treaty_collateral', 'treaty_settlement', 'treaty_tribute', 'treaty_tribute_settlement', 'treaty_tribute_refund'].includes(job.type) &&
          !['confirmed', 'reverted', 'failed', 'revert_failed'].includes(job.status) && !job.gameApplied) {
        chainLedger.restoreLock(job.snapshot?.from || job.username, Number(job.snapshot?.amount) || 0);
      }
      if (['plot_metal_mint', 'plot_resource_mint'].includes(job.type) && !job.gameApplied &&
          !FAILED_JOB_STATUSES.has(job.status) && job.status !== 'reverted') {
        const plot = this.getPlotById(job.plotId);
        const resource = job.snapshot?.resource || job.snapshot?.metal;
        const amount = Number(job.snapshot?.amount ?? job.snapshot?.weightGrams) || 0;
        if (plot && PLOT_RESOURCES.includes(resource) && !plot.mintReservations?.[job.id]) {
          const stockpile = plot.stockpile || (plot.stockpile = {});
          const taken = Math.min(amount, Number(stockpile[resource] || 0));
          stockpile[resource] = +(Number(stockpile[resource] || 0) - taken).toFixed(9);
          (plot.mintReservations ||= {})[job.id] = { resource, amount: taken };
          recovered++;
        }
      }
      if (!['confirmed', 'reverted', 'failed', 'revert_failed'].includes(job.status)) {
        job.steps
          .filter(step => step.operation?.kind === 'register_username' && step.status !== 'confirmed')
          .forEach(step => this.pendingUsernameRegistrations.add(step.operation.username));

        // A claim still waiting for confirmations must keep the plot reserved
        // across a restart, otherwise the UI shows it as unclaimed and another
        // claim could be submitted for the same deed.
        if (job.type === 'claim' && job.plotId && !job.gameApplied && Date.parse(job.createdAt || 0) >= Date.parse(this.seasonStartedAt || 0)) {
          const plot = this.getPlotById(job.plotId);
          const owner = String(job.username || '').toLowerCase();
          if (plot && owner && !plot.pendingJobId &&
              (!plot.owner || String(plot.owner).replace(/^@/, '').toLowerCase() === owner)) {
            plot.isClaimed = true;
            plot.owner = owner;
            plot.building = plot.building || job.snapshot?.building || this._claimBuilding(plot, job.snapshot?.cost);
            plot.pendingJobId = job.id;
            plot.nftState = {
              stage: 'pending',
              assetId: job.assetId,
              tokenId: job.assetId,
              metadataHash: job.snapshot?.metadataHash || null,
              mintedAt: null,
              txHash: null,
              blockHeight: null,
              confirmations: 0,
              jobId: job.id,
              pendingSince: job.createdAt || new Date().toISOString()
            };
            recovered++;
          }
        }
      }
      if (job.gameApplied && !(job.type === 'battle_settlement' && job.status === 'confirmed' && !this.battleLog.some(b => b.battleId === job.snapshot?.report?.battleId))) continue;
      if (job.status === 'confirmed') {
        this._onJobConfirmed(job);
        recovered++;
      } else if (FAILED_JOB_STATUSES.has(job.status)) {
        this._onJobReverted(job);
        recovered++;
      }
    }
    if (recovered) {
      console.log(`[store] Recovered ${recovered} mint job(s) after restart`);
      this.scheduleSave();
    }
  }

  tickSimulation(elapsedMs = null) {
    if (!this._diplomacyTickPromise) {
      this._diplomacyTickPromise = this.tickDiplomacy()
        .catch(err => console.error('[diplomacy] Tick failed:', err.message))
        .finally(() => { this._diplomacyTickPromise = null; });
    }
    const upkeepNow = Date.now();
    this._tickUpkeep(Math.min((elapsedMs ?? (upkeepNow - (this._lastUpkeepAt || upkeepNow))) / 3600000, RESOURCE_OFFLINE_CAP_HOURS));
    this._lastUpkeepAt = upkeepNow;
    Object.values(this.userBanks).forEach(bank => {
      if (bank.depositedNum > 0) {
        const annualRate = bank.apy;
        const secondsPerYear = 365 * 86400;
        const accrued = (bank.depositedNum * annualRate * 15) / secondsPerYear;
        bank.accruedInterest += accrued;
      }
    });

    this.stocks.forEach(stock => {
      const deltaPercent = (Math.random() - 0.48) * 0.02;
      stock.price = Math.max(0.5, +(stock.price * (1 + deltaPercent)).toFixed(2));
      stock.history.push(stock.price);
      if (stock.history.length > 20) stock.history.shift();
      const first = stock.history[0];
      stock.change24h = +(((stock.price - first) / first) * 100).toFixed(1);
    });

    const tickHours = 15 / 3600;
    const accrualCapHours = CONFIG.ECONOMY.INCOME_ACCRUAL_CAP_HOURS || 24;

    this.plots.forEach(plot => {
      if (plot.isClaimed && plot.health == null) { plot.maxHealth = plot.isCastle ? 1000 : 100; plot.health = plot.maxHealth; }
      // Income properties accrue rent every tick until the owner collects.
      if (plot.isClaimed && plot.building?.incomePerHour > 0) {
        const stats = plot.building.stats || (plot.building.stats = {});
        const cap = plot.building.incomePerHour * accrualCapHours;
        const current = Number(stats.accruedIncome) || 0;
        stats.accruedIncome = +Math.min(cap, current + plot.building.incomePerHour * tickHours).toFixed(6);
      }
      if (plot.isClaimed && plot.nftState?.stage !== 'pending') this._tickPlotResources(plot, elapsedMs);
    });

    let militaryChanged = false;
    Object.entries(this.playerArmies).forEach(([owner, armies]) => {
      if (!Array.isArray(armies)) return;
      armies.forEach(army => {
        if (army.status !== 'idle' && army.arrivesAt && Date.parse(army.arrivesAt) <= Date.now()) {
          army.locationPlotId = army.targetPlotId;
          army.lastArrival = {
            plotId: army.targetPlotId,
            arrivedAt: new Date().toISOString(),
            arrivalBlock: army.arrivalBlock || null,
            observedBlock: Number(chainAdapter.capabilitiesSnapshot().chainHeight) || null
          };
          if (army.siegeTarget) this.resolveSiege(army);
          else { army.targetPlotId = null; army.route = []; army.status = 'idle'; army.arrivesAt = null; army.originPlotId = null; army.startedAt = null; army.travelMs = null; }
          militaryChanged = true;
        }
      });
    });
    if (militaryChanged) this.scheduleSave();

    if (Date.now() - this._lastResourceSaveAt > 60000) {
      this._lastResourceSaveAt = Date.now();
      this.scheduleSave();
    }

    this._flushMiningRewards();
  }

  /* ------------------------------------------------------------------ */
  /* Queries                                                            */
  /* ------------------------------------------------------------------ */

  getAllPlots() {
    return this.plots;
  }

  getPlotById(id) {
    return this.plots.find(p => p.id === id);
  }

  getJobForPlot(plotId) {
    return mintQueue.getJobForPlot(plotId);
  }

  rollD6() {
    return 1 + Math.floor(Math.random() * 6);
  }

  /* ------------------------------------------------------------------ */
  /* Mining rewards (batched into on-chain treasury transfers)          */
  /* ------------------------------------------------------------------ */

  creditMiningReward(username, amount, reference = '') {
    const clean = String(username || '').toLowerCase();
    const value = Number(amount) || 0;
    if (value <= 0) return null;

    const current = this.pendingMining.get(clean) || { amount: 0, shares: 0, lastRef: null };
    current.amount = round(current.amount + value);
    current.shares += 1;
    current.lastRef = reference || current.lastRef;
    this.pendingMining.set(clean, current);

    this._flushMiningRewards();
    return { pendingMining: current.amount };
  }

  _flushMiningRewards() {
    const threshold = CONFIG.ECONOMY.MINING_PAYOUT_THRESHOLD || 1;
    for (const [username, reward] of [...this.pendingMining.entries()]) {
      if (reward.amount < threshold) continue;
      if (mintQueue.jobs.some(j => j.type === 'mining' && j.username === username)) continue;

      const amount = +reward.amount.toFixed(4);
      if (chainLedger.getBalance(TREASURY).available < amount) continue;

      try {
        const job = this._enqueueNumTransfer({
          type: 'mining',
          from: TREASURY,
          to: username,
          amount,
          description: `Pay ${amount} NUM browser mining reward`,
          snapshot: { username, shares: reward.shares }
        });
        chainLedger.addPending(username, amount);
        this.pendingMining.delete(username);
        if (job) this.scheduleSave();
      } catch (err) {
        console.error(`[mining] Could not queue @${username} reward:`, err.message);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Username transfers & external credits                              */
  /* ------------------------------------------------------------------ */

  transferToUser(fromUsername, toUsername, amount) {
    const from = String(fromUsername || '').toLowerCase();
    const recipientId = String(toUsername || '').trim().replace(/^@/, '');
    const recipient = resolvePlayerRecipient(recipientId);
    const to = String(recipient?.username || recipientId).toLowerCase();
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount)) throw new Error('Enter a valid transfer amount');
    const value = +numericAmount.toFixed(4);

    if (!from || !to) throw new Error('Sender and recipient are required');
    if (from === to) throw new Error('You cannot transfer to yourself');
    if (!recipient) throw new Error(`@${to} is not a registered player`);
    if (!(value > 0)) throw new Error('Enter a valid transfer amount');
    return this._runTransferTransaction(() => {
      if (chainLedger.getBalance(from).available < value) {
        throw new Error('Insufficient balance');
      }

      const job = this._enqueueNumTransfer({
        type: 'transfer',
        from,
        to,
        amount: value,
        description: `Transfer ${value} NUM to @${to}`,
        snapshot: { amount: value, to, from, durableTransferReservationVersion: 1 },
        meta: { name: `@${from} â†’ @${to}` }
      });
      const timestamp = new Date().toISOString();
      this.gameDb.prepare(
        `INSERT INTO wallet_transfer_reservations
         (job_id, from_username, to_username, amount, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'reserved', ?, ?)`
      ).run(job.id, from, to, value, timestamp, timestamp);
      this._recoveredTransferReservations.add(job.id);
      mintQueue._saveNow();

      return {
        pending: true,
        amount: value,
        to,
        job: mintQueue.publicJob(job),
        walletBalance: chainLedger.getBalance(from).available
      };
    });
  }

  creditExternal() {
    throw new Error('NUM cannot be credited without verified payment settlement');
  }

  /* ------------------------------------------------------------------ */
  /* Job callbacks                                                      */
  /* ------------------------------------------------------------------ */

  _onJobConfirmed(job) {
    if (['auction_bid', 'auction_settlement', 'auction_buyout', 'plot_sale'].includes(job.type) &&
        !this._atomicSwapCallbacks?.has(job.id)) {
      return this._runAtomicSwapCallback(job, 'confirmed', () => this._onJobConfirmed(job));
    }
    if (job.type === 'transfer') return this._settleTransferReservation(job, true);
    if (job.type === 'deposit' && !job.gameApplied) return this._settleDepositJob(job);
    if (job.gameApplied && ![
      'battle_settlement', 'gpu_crown_mint', 'crown_coin_melt', 'crown_coin_withdraw'
    ].includes(job.type)) return;
    if (job.type === 'battle_settlement' && this.battleLog.some(b => b.battleId === job.snapshot?.report?.battleId)) return;
    if (this.seasonStartedAt && Date.parse(job.createdAt || 0) < Date.parse(this.seasonStartedAt)) {
      // Retired-season transactions may settle on chain, but their old game
      // effects do not carry into the current world.
      job.gameApplied = true;
      mintQueue._saveSoon();
      return;
    }
    job.gameApplied = true;
    this._recordRegistrations(job);

    const username = job.username;
    const found = key => job.steps.find(s => s.key === key && !s.compensation);

    if (job.type === 'gpu_crown_mint') {
      const coin = job.snapshot?.coin;
      if (coin && !this.mintLedger.some(entry => (entry.coins || [entry]).some(item => item.serial === coin.serial))) {
        coin.status = 'owned';
        delete coin.pendingJobId;
        this.mintLedger.unshift(coin);
      }
      this.scheduleSave();
      mintQueue._saveSoon();
      return;
    }
    if (job.type === 'crown_coin_melt') {
      const coin = this.mintLedger.flatMap(entry => entry.coins || [entry]).find(item => item.serial === job.snapshot?.serial);
      if (coin && coin.status === 'melt_pending') {
        chainLedger.creditCrownCoinMelt(
          job.id, coin.serial, job.snapshot.username, job.snapshot.asset, Number(job.snapshot.amount)
        );
        coin.owner = TREASURY;
        coin.status = 'locked';
        delete coin.pendingJobId;
      }
      this.scheduleSave();
      mintQueue._saveSoon();
      return;
    }
    if (job.type === 'crown_coin_withdraw') {
      const coin = this.mintLedger.flatMap(entry => entry.coins || [entry]).find(item => item.serial === job.snapshot?.serial);
      if (coin && coin.status === 'withdraw_pending') {
        chainLedger.completeCrownCoinWithdrawal(
          job.id, coin.serial, job.snapshot.username, job.snapshot.asset, Number(job.snapshot.amount)
        );
        coin.owner = job.snapshot.username;
        coin.status = 'owned';
        delete coin.pendingJobId;
        delete coin.pendingOwner;
      }
      this.scheduleSave();
      mintQueue._saveSoon();
      return;
    }

    try {
      if (job.type === 'army_silver_payroll') {
        const snapshot = job.snapshot || {};
        const army = (this.playerArmies[username] || []).find(item => item.id === snapshot.armyId);
        const target = this.getPlotById(snapshot.targetPlotId);
        const soldiers = (this.playerSoldiers[username] || []).filter(s => snapshot.soldierIds?.includes(s.id));
        if (!army || army.status !== 'payroll_pending' || !target || !soldiers.length) {
          if (army) {
            army.status = 'payroll_recovery';
            army.payrollError = 'Silver payment confirmed, but the army or destination could not be restored.';
            this.scheduleSave();
          }
          console.error(`[army] Confirmed silver payroll ${job.id} could not start its march`);
          return;
        }
        const from = this.getPlotById(army.locationPlotId);
        if (!from) {
          army.status = 'payroll_recovery';
          army.payrollError = 'Silver payment confirmed, but the army origin plot is missing.';
          this.scheduleSave();
          return;
        }
        const plan = {
          army,
          from,
          target,
          soldiers,
          route: snapshot.route || [target.id],
          distance: Number(snapshot.distanceTiles) || 1,
          speed: Math.max(1, Math.min(...soldiers.map(s => Number(s.speed) || 1)))
        };
        const transfer = job.steps.find(step => step.key.startsWith('silver_pay_') && !step.compensation);
        plan.departedBlock = Number(transfer?.confirmedHeight) || Number(chainAdapter.capabilitiesSnapshot().chainHeight) || 0;
        this._startArmyMarch(plan, true, {
          jobId: job.id,
          silverFineGrams: Number(snapshot.silverFineGrams) || 0,
          distanceTiles: Number(snapshot.distanceTiles) || 0,
          txHash: transfer?.txHash || null,
          paidAt: new Date().toISOString()
        }, 'siege');
        army.payrollJobId = null;
        army.payrollError = null;
        return;
      }
      if (job.type === 'battle_settlement') {
        this._applyBattleSettlement(job);
        this.scheduleSave();
        return;
      }
      if (job.type === 'equipment_mint') {
        const item = this._findEquipmentItem(username, job.snapshot?.itemId);
        if (item) { item.assetId = job.assetId; item.minted = true; delete item.minting; }
        this.scheduleSave();
        return;
      }
      if (job.type === 'plot_metal_mint' || job.type === 'plot_resource_mint') {
        const plot = this.getPlotById(job.plotId);
        if (plot?.mintReservations) delete plot.mintReservations[job.id];
        this.scheduleSave();
        return;
      }
      if (job.type === 'currency_mint') {
        const amount = Number(job.snapshot?.amount) || 0;
        const mintStep = found('mint');
        chainLedger.dropPending(username, amount);
        chainLedger.receiveChain(username, amount);
        chainLedger.recordChainMove({
          username,
          amount,
          description: `Native NUM conversion settled (${mintStep?.txHash?.slice(0, 10) || 'chain'}...)`,
          txHash: mintStep?.txHash,
          height: mintStep?.confirmedHeight,
          jobId: job.id,
          assetId: job.assetId
        });
        this.scheduleSave();
        return;
      }

      if (job.type === 'treasury_block_reward') {
        const amount = Number(job.snapshot?.amount) || 0;
        const mintStep = found('mint');
        chainLedger.dropPending(username, amount);
        chainLedger.receiveChain(username, amount);
        chainLedger.recordChainMove({
          username,
          amount,
          description: `Block reward (#${job.snapshot?.fromHeight}-#${job.snapshot?.toHeight})`,
          txHash: mintStep?.txHash,
          height: mintStep?.confirmedHeight,
          jobId: job.id,
          assetId: job.assetId
        });
        this.scheduleSave();
        return;
      }

      if (job.type === 'deposit') {
        const amount = Number(job.snapshot?.amount) || 0;
        const mintStep = found('mint');
        chainLedger.dropPending(username, amount);
        chainLedger.receiveChain(username, amount);
        chainLedger.recordChainMove({
          username,
          amount,
          description: `Native NUM deposit settled (${job.snapshot?.depositTxHash?.slice(0, 10) || 'chain'}...)`,
          txHash: mintStep?.txHash || job.snapshot?.depositTxHash,
          height: mintStep?.confirmedHeight,
          jobId: job.id,
          assetId: job.assetId
        });
        this.scheduleSave();
        return;
      }

      if (job.type === 'plot_sale' || job.type === 'auction_buyout' || job.type === 'pegged_trade') {
        const snapshot = job.snapshot || {};
        const peggedListing = job.type === 'pegged_trade'
          ? this.peggedListings.find(item => item.id === snapshot.peggedListingId && item.status === 'pending' && item.jobId === job.id)
          : null;
        if (job.type === 'pegged_trade' && !peggedListing) throw new Error('Pegged listing is no longer pending settlement');
        const from = String(snapshot.from || username || '').toLowerCase();
        const to = String(snapshot.to || '').toLowerCase();
        const gross = Number(snapshot.amount) || 0;
        const sellerAmount = Number(snapshot.sellerAmount) || 0;
        const taxAmount = Number(snapshot.taxAmount) || 0;
        chainLedger.settleSpend(from, gross);
        chainLedger.receiveChain(to, sellerAmount);
        if (taxAmount > 0) chainLedger.receiveChain(TREASURY, taxAmount);
        const payment = job.steps.find(step => step.key === 'seller_payment');
        const tax = job.steps.find(step => step.key === 'market_tax');
        chainLedger.recordChainMove({
          username: from, amount: -gross, description: `Marketplace purchase: ${snapshot.assetRef}`,
          txHash: payment?.txHash || tax?.txHash, jobId: job.id, plotId: snapshot.plotId
        });
        if (sellerAmount > 0) chainLedger.recordChainMove({
          username: to, amount: sellerAmount, description: `Marketplace sale: ${snapshot.assetRef}`,
          txHash: payment?.txHash, jobId: job.id, plotId: snapshot.plotId
        });
        if (taxAmount > 0) chainLedger.recordChainMove({
          username: TREASURY, amount: taxAmount, description: `Marketplace tax: ${snapshot.assetRef}`,
          txHash: tax?.txHash, jobId: job.id, plotId: snapshot.plotId
        });

        const auction = snapshot.auctionId
          ? this.auctions.find(item => item.id === snapshot.auctionId)
          : null;
        if (auction) this._transferAuctionAsset(auction, from);
        else {
          const plot = this.getPlotById(snapshot.plotId);
          if (plot && String(plot.owner || '').replace(/^@/, '').toLowerCase() === to) {
            plot.owner = from;
            if (plot.isCastle) {
              plot.castleOwner = from;
              plot.controller = from;
            }
            plot.marketListing = null;
            plot.marketSaleJobId = null;
          }
        }
        if (peggedListing) {
          chainLedger.transferPegged('__pegged_market_escrow__', from, snapshot.peggedAsset, Number(snapshot.peggedAmount));
          peggedListing.status = 'sold';
          peggedListing.updatedAt = new Date().toISOString();
        }
        this.scheduleSave();
        return;
      }

      if (job.type === 'claim') {
        const plot = this.getPlotById(job.plotId);
        if (!plot) return;
        const payment = found('payment');
        const mint = found('mint');
        const amount = job.snapshot?.cost || 0;

        chainLedger.settleSpend(username, amount);
        chainLedger.receiveChain(TREASURY, amount);
        job.steps
          .filter(step => step.operation?.kind === 'register_username' && step.status === 'confirmed')
          .forEach(step => chainLedger.markUsernameRegistered(step.operation.username, {
            key: step.operation.key,
            jobId: job.id
          }));
        if (payment) {
          chainLedger.recordChainMove({
            username,
            amount: -amount,
            description: `Land deed purchase: ${plot.name}`,
            txHash: payment.txHash,
            height: payment.confirmedHeight,
            jobId: job.id,
            plotId: plot.id,
            assetId: job.assetId
          });
          chainLedger.recordChainMove({
            username: TREASURY,
            amount,
            description: `Deed payment received: ${plot.name}`,
            txHash: payment.txHash,
            height: payment.confirmedHeight,
            jobId: job.id,
            plotId: plot.id,
            assetId: NUM_ASSET_ID
          });
        }
        if (mint) {
          chainLedger.recordChainMove({
            username,
            amount: 0,
            description: `Deed minted on-chain: ${plot.name}`,
            txHash: mint.txHash,
            height: mint.confirmedHeight,
            jobId: job.id,
            plotId: plot.id,
            assetId: job.assetId,
            direction: 'deed'
          });
        }

        plot.isClaimed = true;
        plot.owner = plot.isCastle ? (plot.castleOwner || TREASURY) : username;
        plot.building = plot.building || job.snapshot?.building || this._claimBuilding(plot, amount);
        if (job.snapshot?.resourceDeposits) {
          plot.resourceSeed = job.snapshot.resourceSeed;
          plot.resourceDeposits = { ...job.snapshot.resourceDeposits };
          if (job.snapshot.stockpile) plot.stockpile = { ...job.snapshot.stockpile };
        }
        plot.pendingJobId = null;
        plot.nftState = {
          stage: 'onchain',
          assetId: job.assetId,
          tokenId: job.assetId,
          metadataHash: job.snapshot?.metadataHash ||
            plot.nftState?.metadataHash ||
            readDeedMetadata(job.assetId)?.metadataHash ||
            metadataHash(deedMetadata({ ...plot, buildingType: plot.building?.type || null })),
          mintedAt: new Date().toISOString(),
          txHash: mint?.txHash || null,
          blockHeight: mint?.confirmedHeight || null,
          confirmations: job.requiredConfirmations,
          jobId: job.id,
          confirmedAt: new Date().toISOString()
        };

        this.scheduleSave();
        return;
      }

      if (job.type === 'treaty_funding') {
        const snapshot = job.snapshot || {};
        chainLedger.settleSpend(snapshot.from, Number(snapshot.amount) || 0);
        for (const funding of snapshot.transfers || []) {
          chainLedger.receiveChain(funding.to, funding.amount);
          const transfer = job.steps.find(step => step.key === funding.key && !step.compensation);
          chainLedger.recordChainMove({
            username: snapshot.from,
            amount: -Number(funding.amount || 0),
            description: `Treaty funding: ${funding.key}`,
            txHash: transfer?.txHash,
            height: transfer?.confirmedHeight,
            jobId: job.id
          });
          chainLedger.recordChainMove({
            username: funding.to,
            amount: Number(funding.amount || 0),
            description: `Treaty funding: ${funding.key}`,
            txHash: transfer?.txHash,
            height: transfer?.confirmedHeight,
            jobId: job.id
          });
        }
        const treaty = this.treaties.find(item => item.id === snapshot.treatyId);
        const deposit = treaty?.deposits?.[snapshot.partyKey];
        if (deposit) deposit.state = 'escrowed';
        if (treaty?.tributeState) treaty.tributeState.numState = 'escrowed';
        this.scheduleSave();
        return;
      }

      if (['income', 'town_hall', 'bank_interest', 'mining'].includes(job.type)) {
        const amount = Number(job.snapshot?.amount) || 0;
        const from = job.snapshot?.from || TREASURY;
        const to = job.snapshot?.to || job.snapshot?.username || username;
        chainLedger.settleSpend(from, amount);
        chainLedger.dropPending(to, amount);
        chainLedger.receiveChain(to, amount);
        const transfer = job.steps.find(s => s.key === 'transfer' && !s.compensation);
        chainLedger.recordChainMove({
          username: from,
          amount: -amount,
          description: job.type === 'income'
            ? `Rental income paid: ${job.meta?.name || job.plotId || 'property'}`
            : job.type === 'town_hall'
              ? `Town Hall dividend paid: ${job.meta?.name || 'municipality'}`
              : job.type === 'mining'
                ? 'Browser mining reward paid'
                : 'Bank interest paid',
          txHash: transfer?.txHash,
          height: transfer?.confirmedHeight,
          jobId: job.id,
          plotId: job.plotId,
          assetId: job.assetId
        });
        chainLedger.recordChainMove({
          username: to,
          amount,
          description: job.type === 'income'
            ? `Rental income: ${job.meta?.name || job.plotId || 'property'}`
            : job.type === 'town_hall'
              ? `Town Hall tax dividend: ${job.meta?.name || 'municipality'}`
              : job.type === 'mining'
                ? 'Browser mining reward'
                : 'Bank staking yield',
          txHash: transfer?.txHash,
          height: transfer?.confirmedHeight,
          jobId: job.id,
          plotId: job.plotId,
          assetId: job.assetId
        });

        if (job.type === 'income' && job.plotId) {
          const plot = this.getPlotById(job.plotId);
          if (plot?.building?.stats) {
            plot.building.stats.totalIncomeCollected = +((Number(plot.building.stats.totalIncomeCollected) || 0) + amount).toFixed(4);
            plot.building.stats.lastCollectedAt = new Date().toISOString();
          }
        }
        if (job.type === 'income' && Array.isArray(job.snapshot?.plotAccruals)) {
          const collectedAt = new Date().toISOString();
          for (const saved of job.snapshot.plotAccruals) {
            const plot = this.getPlotById(saved.plotId);
            if (!plot?.building?.stats) continue;
            plot.building.stats.totalIncomeCollected = +((Number(plot.building.stats.totalIncomeCollected) || 0) + Number(saved.payout || 0)).toFixed(4);
            plot.building.stats.lastCollectedAt = collectedAt;
          }
        }
        if (job.type === 'town_hall' && job.plotId) {
          const plot = this.getPlotById(job.plotId);
          if (plot?.building?.stats) {
            plot.building.stats.treasuryBalance = 0;
            plot.building.stats.subsidiesDistributed =
              (plot.building.stats.subsidiesDistributed || 0) + amount;
          }
        }

        this.scheduleSave();
        return;
      }

      if (job.type === 'upgrade') {
        const plot = this.getPlotById(job.plotId);
        const amount = Number(job.snapshot?.cost) || 0;
        chainLedger.settleSpend(username, amount);
        chainLedger.receiveChain(TREASURY, amount);
        const payment = job.steps.find(s => s.key === 'payment');
        chainLedger.recordChainMove({
          username,
          amount: -amount,
          description: `Upgrade to L${job.meta?.level || '?'}: ${plot?.name || job.plotId}`,
          txHash: payment?.txHash,
          height: payment?.confirmedHeight,
          jobId: job.id,
          plotId: job.plotId
        });
        if (plot) this._applySettlementMilestone(plot, job.meta?.level);
        this.scheduleSave();
        return;
      }

      if (['bank_deposit', 'bank_withdraw', 'auction_bid', 'auction_settlement', 'stock_buy', 'stock_sell', 'mint_issue', 'predecimal_mint', 'soldier_recruit', 'title_purchase', 'onramp_purchase', 'guild_found', 'guild_treasury_deposit', 'guild_treasury_withdraw', 'war_reparation', 'treaty_collateral', 'treaty_settlement', 'treaty_tribute', 'treaty_tribute_settlement', 'treaty_tribute_refund'].includes(job.type)) {
        const amount = Number(job.snapshot?.amount) || 0;
        const from = job.snapshot?.from;
        const to = job.snapshot?.to;
        chainLedger.settleSpend(from, amount);
        chainLedger.receiveChain(to, amount);
        const transfer = job.steps.find(s => s.key === 'transfer' && !s.compensation);
        chainLedger.recordChainMove({
          username: from,
          amount: -amount,
          description: job.meta?.name || `Sent to @${to}`,
          txHash: transfer?.txHash,
          height: transfer?.confirmedHeight,
          jobId: job.id
        });
        chainLedger.recordChainMove({
          username: to,
          amount,
          description: `Received from @${from}`,
          txHash: transfer?.txHash,
          height: transfer?.confirmedHeight,
          jobId: job.id
        });

        if (job.type === 'guild_found') {
          const guild = this.guilds[job.snapshot?.guildId];
          if (guild) guild.foundingFeeJobId = job.id;
        } else if (job.type === 'guild_treasury_deposit' || job.type === 'guild_treasury_withdraw') {
          const guild = this.guilds[job.snapshot?.guildId];
          if (guild) guild.treasuryNum = Math.max(0, +(
            Number(guild.treasuryNum || 0) +
            (job.type === 'guild_treasury_deposit' ? amount : -amount)
          ).toFixed(6));
        } else if (job.type === 'war_reparation') {
          const sourceGuild = this.guilds[job.snapshot?.sourceGuildId];
          const targetGuild = this.guilds[job.snapshot?.targetGuildId];
          if (sourceGuild) sourceGuild.treasuryNum = Math.max(0, +(Number(sourceGuild.treasuryNum || 0) - amount).toFixed(6));
          if (targetGuild) targetGuild.treasuryNum = +(Number(targetGuild.treasuryNum || 0) + amount).toFixed(6);
          const war = this.wars.find(item => item.id === job.snapshot?.warId);
          if (war?.resolution?.reparations?.jobId === job.id) {
            war.resolution.reparations.state = 'paid';
            war.resolution.reparations.paidAt = new Date().toISOString();
          }
        } else if (job.type === 'treaty_collateral') {
          const treaty = this.treaties.find(item => item.id === job.snapshot?.treatyId);
          const deposit = treaty?.deposits?.[job.snapshot?.partyKey];
          if (deposit) deposit.state = 'escrowed';
        } else if (job.type === 'treaty_settlement') {
          const treaty = this.treaties.find(item => item.id === job.snapshot?.treatyId);
          const deposit = treaty?.deposits?.[job.snapshot?.partyKey];
          if (deposit) deposit.state = job.snapshot?.forfeited ? 'forfeited' : 'returned';
          const guild = this.guilds[job.snapshot?.guildId];
          if (guild) guild.treasuryNum = +(
            Number(guild.treasuryNum || 0) + amount
          ).toFixed(6);
        } else if (job.type === 'treaty_tribute') {
          const treaty = this.treaties.find(item => item.id === job.snapshot?.treatyId);
          if (treaty?.tributeState) treaty.tributeState.numState = 'escrowed';
        } else if (job.type === 'treaty_tribute_settlement') {
          const treaty = this.treaties.find(item => item.id === job.snapshot?.treatyId);
          if (treaty?.tributeState) treaty.tributeState.numState = 'paid';
          const guild = this.guilds[job.snapshot?.guildId];
          if (guild) guild.treasuryNum = +(
            Number(guild.treasuryNum || 0) + amount
          ).toFixed(6);
        } else if (job.type === 'treaty_tribute_refund') {
          const treaty = this.treaties.find(item => item.id === job.snapshot?.treatyId);
          if (treaty?.tributeState) treaty.tributeState.numState = 'refunded';
        }

        if (job.type === 'bank_deposit' || job.type === 'bank_withdraw') {
          const bank = this._userBank(job.snapshot?.username || from);
          bank.depositedNum = Math.max(0, +(bank.depositedNum + (job.type === 'bank_deposit' ? amount : -amount)).toFixed(4));
        } else if (job.type === 'auction_bid') {
          const auc = this.auctions.find(item => item.id === job.snapshot?.auctionId);
          const refundAmount = Number(job.snapshot?.refundAmount) || 0;
          const previousBidder = job.snapshot?.previousBidder;
          if (refundAmount > 0) {
            chainLedger.settleSpend(TREASURY, refundAmount);
            chainLedger.receiveChain(previousBidder, refundAmount);
            const refund = job.steps.find(s => s.key === 'refund_previous_bid');
            chainLedger.recordChainMove({
              username: TREASURY,
              amount: -refundAmount,
              description: `Refund previous bid on auction #${auc?.id || job.snapshot?.auctionId}`,
              txHash: refund?.txHash,
              height: refund?.confirmedHeight,
              jobId: job.id
            });
            chainLedger.recordChainMove({
              username: previousBidder,
              amount: refundAmount,
              description: `Outbid refund for auction #${auc?.id || job.snapshot?.auctionId}`,
              txHash: refund?.txHash,
              height: refund?.confirmedHeight,
              jobId: job.id
            });
          }
          if (auc) {
            auc.currentBid = Number(job.snapshot?.bidAmount) || 0;
            auc.highestBidder = job.snapshot?.username;
            auc.bidsCount += 1;
            auc.pendingBidJobId = null;
            auc.escrowOnChain = true;
          }
          if (this.chainActivity?.getAtomicSwap(job.snapshot?.auctionId)?.state === 'locked') {
            this.chainActivity.confirmAtomicSwapBid(job.snapshot.auctionId, {
              buyer: job.snapshot.username,
              amountAtomic: numToAtomic(job.snapshot.bidAmount),
              jobId: job.id
            });
          }
        } else if (job.type === 'auction_settlement') {
          const auc = this.auctions.find(item => item.id === job.snapshot?.auctionId);
          if (auc) this._transferAuctionAsset(auc, job.snapshot?.previousBidder);
        } else if (job.type === 'auction_refund') {
          const auc = this.auctions.find(item => item.id === job.snapshot?.auctionId);
          if (auc) {
            auc.status = 'refunded';
            auc.settlementJobId = null;
            auc.settlementError = null;
          }
          const swapId = job.snapshot?.atomicSwapId;
          if (swapId && this.chainActivity?.getAtomicSwap(swapId)?.state === 'locked') {
            this.chainActivity.transitionAtomicSwap(swapId, 'locked', 'refunded');
          }
        } else if (job.type === 'stock_buy' || job.type === 'stock_sell') {
          const portfolio = this.userStocks[job.snapshot?.username] || (this.userStocks[job.snapshot?.username] = {});
          const delta = Number(job.snapshot?.shares) || 0;
          portfolio[job.snapshot?.ticker] = Math.max(0, (Number(portfolio[job.snapshot?.ticker]) || 0) +
            (job.type === 'stock_buy' ? delta : -delta));
        } else if (job.type === 'mint_issue') {
          const coin = job.snapshot?.coin;
          if (coin) {
            this.mintLedger.unshift(coin);
          }
        } else if (job.type === 'predecimal_mint') {
          const coinBatch = job.snapshot?.coin;
          if (coinBatch && !this.mintLedger.some(batch => batch.id === coinBatch.id)) {
            this.mintLedger.unshift(coinBatch);
            const coinOwner = String(coinBatch.mintedBy || '').replace(/^@/, '').toLowerCase();
            if (coinOwner) this.playerCoinPurses[coinOwner] = round(Number(this.playerCoinPurses[coinOwner] || 0) + Number(coinBatch.amountNum || 0), 6);
          }
        } else if (job.type === 'soldier_recruit') {
          const recruitUser = String(job.snapshot?.username || from || '').toLowerCase();
          const specs = { levy: { name: 'Levy Spearman', hp: 100, attack: 6, defense: 2, speed: 1 }, archer: { name: 'Bowman', hp: 75, attack: 8, defense: 1, speed: 1 }, cavalry: { name: 'Light Cavalry', hp: 130, attack: 12, defense: 5, speed: 2 } };
          const spec = specs[job.snapshot?.unitType];
          if (spec) {
            const roster = this.playerSoldiers[recruitUser] || (this.playerSoldiers[recruitUser] = []);
            this.playerArmies[recruitUser] ||= [];
            for (let i = 0; i < Number(job.snapshot?.count || 0); i++) {
              roster.push({ id: randomUUID(), name: `${spec.name} ${roster.length + 1}`, type: job.snapshot.unitType, hp: spec.hp, maxHp: spec.hp, baseMaxHp: spec.hp, attack: spec.attack, defense: spec.defense, speed: spec.speed, weapon: null, armor: null, helmet: null, homePlotId: this.plots.find(p => p.isClaimed && String(p.owner || '').replace(/^@/, '').toLowerCase() === recruitUser)?.id || this.plots.find(p => p.isCastle)?.id || null, armyId: null, recruitedAt: new Date().toISOString() });
            }
          }
        } else if (job.type === 'title_purchase') {
          const titleUsername = String(job.snapshot?.username || from || '').replace(/^@/, '').toLowerCase();
          const title = job.snapshot?.title || String(job.meta?.name || '').match(/Royal (?:Peerage|Title):\s*(.+)$/i)?.[1];
          if (titleUsername && title) this.playerTitles[titleUsername] = title;
        }

        this.scheduleSave();
        return;
      }
    } finally {
      // Queue persistence records that this job's game effects are applied.
      mintQueue._saveSoon();
    }
  }

  async _recoverFailedNativeDeposit(job) {
    if (this.nativeDepositRetries.has(job.id)) return;
    this.nativeDepositRetries.add(job.id);
    const username = String(job.username || '').toLowerCase();
    const amount = Number(job.snapshot?.amount) || 0;
    const maxAttempts = 5;
    const attempts = Number(job.snapshot?.recoveryAttempts) || 0;

    try {
      if (!(amount > 0) || !username) throw new Error('Deposit recovery record is incomplete');
      if (!['live', 'simulate'].includes(chainAdapter.mode)) throw new Error(`Chain unavailable: ${chainAdapter.reason}`);
      const currentUnits = Number(await chainAdapter.getAssetBalance(job.assetId, username));
      const baselineUnits = Number(job.snapshot?.balanceBeforeUnits) || 0;
      const credited = Math.min(amount, Math.max(0, currentUnits - baselineUnits) / CONFIG.CHAIN.UNITS_PER_NUM);
      if (credited > 0) {
        chainLedger.settlePending(username, credited);
        chainLedger.recordChainMove({
          username,
          amount: credited,
          description: 'Native NUM deposit recovered after mint job failure',
          txHash: job.steps.find(step => step.key === 'mint')?.txHash || job.snapshot?.nativeTxHash,
          jobId: job.id,
          assetId: job.assetId
        });
      }

      const remaining = +(amount - credited).toFixed(4);
      if (remaining <= 0) {
        job.gameApplied = true;
        mintQueue._saveSoon();
        return;
      }
      if (attempts >= maxAttempts) {
        job.gameApplied = true;
        console.error(`[deposit] Recovery retries exhausted for ${job.id}; ${remaining} NUM remains pending`);
        mintQueue._saveSoon();
        return;
      }

      const steps = job.steps
        .filter(step => !step.compensation && step.operation)
        .map(step => ({
          key: step.key,
          label: step.label,
          operation: step.key === 'mint'
            ? { ...step.operation, amountUnits: toUnits(remaining) }
            : { ...step.operation }
        }));
      if (!steps.some(step => step.key === 'mint')) throw new Error('Deposit recovery job has no mint operation');
      const next = mintQueue.enqueue({
        type: 'deposit',
        username,
        assetId: job.assetId,
        snapshot: {
          ...job.snapshot,
          amount: remaining,
          balanceBeforeUnits: currentUnits,
          recoveryAttempts: attempts + 1
        },
        meta: { name: `Retry native NUM deposit conversion (${attempts + 1}/${maxAttempts})` },
        steps
      });
      job.gameApplied = true;
      mintQueue._saveSoon();
      console.warn(`[deposit] Queued recovery job ${next.id} for failed deposit ${job.id}`);
    } catch (err) {
      job.snapshot ||= {};
      job.snapshot.recoveryAttempts = attempts + 1;
      if (attempts + 1 >= maxAttempts) {
        job.gameApplied = true;
        console.error(`[deposit] Could not recover ${job.id}; its balance remains pending: ${err.message}`);
        mintQueue._saveSoon();
      } else {
        console.error(`[deposit] Recovery attempt ${attempts + 1}/${maxAttempts} failed for ${job.id}: ${err.message}`);
        const timer = setTimeout(() => this._recoverFailedNativeDeposit(job), 5000);
        timer.unref?.();
        mintQueue._saveSoon();
      }
    } finally {
      this.nativeDepositRetries.delete(job.id);
    }
  }

  _onJobReverted(job) {
    if (['auction_bid', 'auction_settlement', 'auction_buyout', 'plot_sale'].includes(job.type) &&
        !this._atomicSwapCallbacks?.has(job.id)) {
      return this._runAtomicSwapCallback(job, 'reverted', () => this._onJobReverted(job));
    }
    if (job.type === 'transfer') return this._settleTransferReservation(job, false);
    if (!job.gameApplied && this.seasonStartedAt && Date.parse(job.createdAt || 0) < Date.parse(this.seasonStartedAt)) {
      job.gameApplied = true;
      mintQueue._saveSoon();
      return;
    }
    if (job.type === 'deposit') {
      this._recoverFailedNativeDeposit(job);
      return;
    }
    if (job.type === 'currency_mint' || job.type === 'treasury_block_reward') {
      chainLedger.dropPending(job.username, Number(job.snapshot?.amount) || 0);
      return;
    }
    if (job.type === 'pegged_trade') {
      if (job.status === 'revert_failed') {
        console.error(`[pegged-market] Sale ${job.id} has uncertain chain status; buyer NUM remains reserved`);
        return;
      }
      chainLedger.unlock(job.snapshot?.from, Number(job.snapshot?.amount) || 0);
      const listing = this.peggedListings.find(item => item.id === job.snapshot?.peggedListingId && item.jobId === job.id);
      if (listing) {
        listing.status = 'active';
        delete listing.buyer;
        delete listing.jobId;
        listing.updatedAt = new Date().toISOString();
      }
      job.gameApplied = true;
      this.scheduleSave();
      mintQueue._saveSoon();
      return;
    }
    if (job.type === 'crown_coin_melt' || job.type === 'crown_coin_withdraw') {
      if (job.status === 'revert_failed') {
        console.error(`[crown-bridge] ${job.type} ${job.id} has uncertain chain status; coin and balance remain reserved`);
        return;
      }
      const coin = this.mintLedger.flatMap(entry => entry.coins || [entry]).find(item => item.serial === job.snapshot?.serial);
      if (job.type === 'crown_coin_melt' && coin?.status === 'melt_pending') {
        coin.status = 'owned';
        delete coin.pendingJobId;
      } else if (job.type === 'crown_coin_withdraw' && coin?.status === 'withdraw_pending') {
        chainLedger.refundCrownCoinWithdrawal(
          job.id, coin.serial, job.snapshot.username, job.snapshot.asset, Number(job.snapshot.amount)
        );
        coin.status = 'locked';
        delete coin.pendingJobId;
        delete coin.pendingOwner;
      }
      this.scheduleSave();
      return;
    }
    if (job.gameApplied) return;
    job.gameApplied = true;
    this._recordRegistrations(job);
    const username = job.username;
    const found = key => job.steps.find(s => s.key === key && !s.compensation);
    const settlementUncertain = job.status === 'revert_failed';

    if (settlementUncertain && job.type === 'army_silver_payroll') {
      const army = (this.playerArmies[username] || []).find(item => item.id === job.snapshot?.armyId);
      if (army) {
        army.status = 'payroll_recovery';
        army.payrollError = 'Silver payment rollback needs reconciliation; this army is blocked from marching.';
        this.scheduleSave();
      }
      console.error(`[army] Silver payroll ${job.id} could not be fully refunded; dispatch blocked`);
      return;
    }

    try {
      if (settlementUncertain) {
        console.error(`[ledger] Job ${job.id} has a failed on-chain compensation; reserved balances remain locked for reconciliation`);
        return;
      }

      if (job.type === 'army_silver_payroll') {
        const army = (this.playerArmies[username] || []).find(item => item.id === job.snapshot?.armyId);
        if (army) {
          army.status = 'idle';
          army.pendingDispatch = null;
          army.payrollJobId = null;
          army.payrollError = job.failure || 'Silver payment failed; no march started.';
          this.scheduleSave();
        }
        return;
      }

      if (job.type === 'battle_settlement') {
        const armies = this.playerArmies[username] || [];
        const army = armies.find(a => a.id === job.snapshot?.report?.armyId);
        if (army) { army.pendingBattleId = null;         army.status = 'besieging'; army.arrivesAt = new Date(Date.now() + SIEGE_BATTLE_INTERVAL_MS).toISOString(); }
        const plot = this.getPlotById(job.snapshot?.report?.plotId);
        if (plot) plot.siege = army ? { attacker: username, armyId: army.id, nextBattleAt: army.arrivesAt } : null;
        this.scheduleSave();
        return;
      }

      if (job.type === 'treaty_funding') {
        const snapshot = job.snapshot || {};
        chainLedger.unlock(snapshot.from, Number(snapshot.amount) || 0);
        const treaty = this.treaties.find(item => item.id === snapshot.treatyId);
        const deposit = treaty?.deposits?.[snapshot.partyKey];
        if (deposit) deposit.state = 'failed';
        if (treaty) treaty.status = 'COLLATERAL_FAILED';
        if (treaty?.tributeState) {
          treaty.tributeState.numState = 'failed';
          const terms = treaty.terms?.tribute;
          if (terms && treaty.tributeState.resourceState === 'locked') {
            const plot = this.getPlotById(terms.sourcePlotId);
            if (plot) {
              plot.stockpile ||= {};
              plot.stockpile[terms.resource] = +(
                Number(plot.stockpile[terms.resource] || 0) + Number(terms.resourceAmount || 0)
              ).toFixed(6);
              treaty.tributeState.resourceState = 'returned';
            }
          }
        }
        this.scheduleSave();
        return;
      }

      if (job.type === 'equipment_mint') {
        const item = this._findEquipmentItem(username, job.snapshot?.itemId);
        if (item && item.minting === job.id) delete item.minting;
        this.scheduleSave();
        return;
      }

      if (job.type === 'plot_metal_mint' || job.type === 'plot_resource_mint') {
        const plot = this.getPlotById(job.plotId);
        const reservation = plot?.mintReservations?.[job.id];
        if (reservation && PLOT_RESOURCES.includes(reservation.resource)) {
          const stockpile = plot.stockpile || (plot.stockpile = {});
          stockpile[reservation.resource] = +(Number(stockpile[reservation.resource] || 0) + Number(reservation.amount || 0)).toFixed(9);
        }
        if (reservation) delete plot.mintReservations[job.id];
        this.scheduleSave();
        return;
      }

      if (job.type === 'treasury_block_reward') {
        const amount = Number(job.snapshot?.amount) || 0;
        const mintStep = found('mint');
        chainLedger.dropPending(username, amount);
        chainLedger.receiveChain(username, amount);
        chainLedger.recordChainMove({
          username,
          amount,
          description: `Block reward (#${job.snapshot?.fromHeight}-#${job.snapshot?.toHeight})`,
          txHash: mintStep?.txHash,
          height: mintStep?.confirmedHeight,
          jobId: job.id,
          assetId: job.assetId
        });
        this.scheduleSave();
        return;
      }

      if (job.type === 'deposit') {
        const amount = Number(job.snapshot?.amount) || 0;
        const mintStep = found('mint');
        chainLedger.dropPending(username, amount);
        chainLedger.receiveChain(username, amount);
        chainLedger.recordChainMove({
          username,
          amount,
          description: `Native NUM deposit settled (${job.snapshot?.depositTxHash?.slice(0, 10) || 'chain'}...)`,
          txHash: mintStep?.txHash || job.snapshot?.depositTxHash,
          height: mintStep?.confirmedHeight,
          jobId: job.id,
          assetId: job.assetId
        });
        this.scheduleSave();
        return;
      }

      if (job.type === 'claim') {
        const plot = this.getPlotById(job.plotId);
        const amount = Number(job.snapshot?.cost) || 0;
        chainLedger.unlock(username, amount);
        if (plot) {
          plot.isClaimed = false;
          plot.owner = null;
          plot.building = null;
          plot.resourceSeed = plot.id;
          plot.resourceDeposits = generateResourceDeposits(plot.id, plot.rarity);
          plot.stockpile = { wood: 24, iron: 6, tin: 0, copper: 0, silver: 0, gold: 0 };
          plot.structures = [];
          plot.pendingJobId = null;
          plot.nftState = {
            stage: 'failed',
            assetId: deedAssetId(plot.id),
            tokenId: deedAssetId(plot.id),
            metadataHash: null,
            mintedAt: null,
            txHash: null,
            blockHeight: null,
            confirmations: 0,
            failure: job.failure,
            jobId: job.id
          };
        }
        if (amount > 0) {
          chainLedger.recordChainMove({
            username,
            amount,
            description: `Deed claim reverted: ${job.meta?.name || job.plotId}`,
            txHash: null,
            status: 'reverted',
            jobId: job.id,
            plotId: job.plotId
          });
        }
        this.scheduleSave();
        return;
      }

      if (job.type === 'income') {
        const amount = Number(job.snapshot?.amount) || 0;
        chainLedger.unlock(TREASURY, amount);
        chainLedger.dropPending(job.snapshot?.username || job.snapshot?.to || username, amount);
        if (Array.isArray(job.snapshot?.plotAccruals)) {
          for (const saved of job.snapshot.plotAccruals) {
            const savedPlot = this.getPlotById(saved.plotId);
            const stats = savedPlot?.building?.stats;
            if (!stats) continue;
            // Preserve income earned while the payout was confirming.
            stats.accruedIncome = +(Number(stats.accruedIncome || 0) + Number(saved.accrued || 0)).toFixed(6);
          }
        }
        const plot = this.getPlotById(job.plotId);
        if (!Array.isArray(job.snapshot?.plotAccruals) && plot?.building?.stats && job.snapshot) {
          plot.building.stats.accruedIncome = +(Number(plot.building.stats.accruedIncome || 0) + Number(job.snapshot.accrued || 0)).toFixed(6);
        }
        chainLedger.recordChainMove({
          username,
          amount: 0,
          description: `Income collection reverted: ${job.meta?.name || job.plotId}`,
          status: 'reverted',
          jobId: job.id,
          plotId: job.plotId
        });
        this.scheduleSave();
        return;
      }

      if (job.type === 'upgrade') {
        const amount = Number(job.snapshot?.cost) || 0;
        chainLedger.unlock(username, amount);
        const plot = this.getPlotById(job.plotId);
        if (plot?.building && job.snapshot) {
          plot.building.level = job.snapshot.levelBefore;
          plot.building.incomePerHour = job.snapshot.incomeBefore;
          if (plot.structures?.[0]) plot.structures[0].level = job.snapshot.levelBefore;
        }
        chainLedger.recordChainMove({
          username,
          amount: 0,
          description: `Upgrade reverted: ${plot?.name || job.plotId}`,
          status: 'reverted',
          jobId: job.id,
          plotId: job.plotId
        });
        this.scheduleSave();
        return;
      }

      if (job.type === 'soldier_recruit') {
        chainLedger.unlock(username, Number(job.snapshot?.cost || job.snapshot?.amount) || 0);
        this.scheduleSave();
        return;
      }

      if (job.type === 'title_purchase') {
        chainLedger.unlock(username, Number(job.snapshot?.amount) || Number(job.snapshot?.price) || 0);
        this.scheduleSave();
        return;
      }

      if (job.type === 'plot_sale' || job.type === 'auction_buyout') {
        const snapshot = job.snapshot || {};
        chainLedger.unlock(snapshot.from || username, Number(snapshot.amount) || 0);
        const auction = snapshot.auctionId
          ? this.auctions.find(item => item.id === snapshot.auctionId)
          : null;
        if (auction) {
          auction.status = 'active';
          auction.settlementJobId = null;
          const reopened = this._refundAndReopenAtomicSwap(
            snapshot.atomicSwapId || this._auctionSwapId(auction),
            { buyer: null, amountAtomic: null }
          );
          if (reopened) auction.atomicSwapId = reopened.swap_id;
        } else {
          const plot = this.getPlotById(snapshot.plotId);
          if (plot?.marketSaleJobId === job.id) plot.marketSaleJobId = null;
          const reopened = this._refundAndReopenAtomicSwap(
            snapshot.atomicSwapId || this._plotListingSwapId(plot),
            {
              buyer: null,
              amountAtomic: plot?.marketListing?.priceNum == null
                ? null
                : numToAtomic(plot.marketListing.priceNum)
            }
          );
          if (reopened && plot?.marketListing) plot.marketListing.atomicSwapId = reopened.swap_id;
        }
        this.scheduleSave();
        return;
      }

      if (job.type === 'auction_settlement') {
        chainLedger.unlock(job.snapshot?.from || TREASURY, Number(job.snapshot?.amount) || 0);
        const auction = this.auctions.find(item => item.id === job.snapshot?.auctionId);
        if (auction) {
          auction.status = 'active';
          auction.settlementJobId = null;
          auction.settlementError = job.failure || 'Settlement failed';
          const reopened = this._refundAndReopenAtomicSwap(
            job.snapshot.atomicSwapId || this._auctionSwapId(auction),
            {
              buyer: auction.highestBidder || null,
              amountAtomic: numToAtomic(Number(auction.currentBid) || 0)
            }
          );
          if (reopened) auction.atomicSwapId = reopened.swap_id;
          if (auction.category === 'Crown Coin' && auction.highestBidder) {
            try {
              this._queueAuctionRefund(
                auction,
                `Crown Coin transfer failed during settlement; refund queued: ${job.failure || 'asset transfer failed'}`
              );
            } catch (error) {
              auction.settlementError = `Crown Coin settlement failed and escrow refund could not be queued: ${error.message}`;
              console.error(`[auction] Could not refund ${auction.id}:`, error.message);
            }
          }
        }
        this.scheduleSave();
        return;
      }

      if (job.type === 'auction_refund') {
        chainLedger.unlock(job.snapshot?.from || TREASURY, Number(job.snapshot?.amount) || 0);
        const auction = this.auctions.find(item => item.id === job.snapshot?.auctionId);
        if (auction) {
          auction.status = 'refund_failed';
          auction.settlementJobId = null;
          auction.settlementError = job.failure || 'Auction escrow refund failed';
        }
        const swapId = job.snapshot?.atomicSwapId;
        if (swapId) this.chainActivity?.clearAtomicSwapJob(swapId, job.id);
        this.scheduleSave();
        return;
      }

      if (job.type === 'town_hall') {
        const amount = Number(job.snapshot?.amount) || 0;
        chainLedger.unlock(TREASURY, amount);
        chainLedger.dropPending(job.snapshot?.username || job.snapshot?.to || username, amount);
        const plot = this.getPlotById(job.plotId);
        if (plot?.building?.stats) {
          plot.building.stats.treasuryBalance = +((plot.building.stats.treasuryBalance || 0) + amount).toFixed(2);
        }
        this.scheduleSave();
        return;
      }

      if (job.type === 'bank_interest') {
        const amount = Number(job.snapshot?.accruedBefore) || 0;
        chainLedger.unlock(TREASURY, Number(job.snapshot?.amount) || 0);
        chainLedger.dropPending(job.snapshot?.username || job.snapshot?.to || username, Number(job.snapshot?.amount) || 0);
        const bank = this._userBank(job.snapshot?.username || username);
        bank.accruedInterest = +(bank.accruedInterest + amount).toFixed(6);
        return;
      }

      if (job.type === 'mining') {
        const amount = Number(job.snapshot?.amount) || 0;
        const recipient = job.snapshot?.username || job.snapshot?.to || username;
        chainLedger.unlock(TREASURY, amount);
        chainLedger.dropPending(recipient, amount);
        const current = this.pendingMining.get(recipient) || { amount: 0, shares: 0 };
        current.amount = round(current.amount + amount);
        this.pendingMining.set(recipient, current);
        return;
      }

      if (['bank_deposit', 'bank_withdraw', 'stock_buy', 'stock_sell', 'mint_issue', 'predecimal_mint', 'onramp_purchase', 'guild_found', 'guild_treasury_deposit', 'guild_treasury_withdraw', 'war_reparation', 'treaty_collateral', 'treaty_settlement', 'treaty_tribute', 'treaty_tribute_settlement', 'treaty_tribute_refund'].includes(job.type)) {
        chainLedger.unlock(job.snapshot?.from, Number(job.snapshot?.amount) || 0);
        if (job.type === 'guild_found') {
          delete this.guilds[job.snapshot?.guildId];
        } else if (job.type === 'war_reparation') {
          const war = this.wars.find(item => item.id === job.snapshot?.warId);
          if (war?.resolution?.reparations?.jobId === job.id) {
            war.resolution.reparations.state = 'failed';
            war.resolution.reparations.failure = job.failure || 'NUM transfer failed';
          }
        } else if (job.type === 'treaty_collateral') {
          const treaty = this.treaties.find(item => item.id === job.snapshot?.treatyId);
          const deposit = treaty?.deposits?.[job.snapshot?.partyKey];
          if (deposit) deposit.state = 'failed';
          if (treaty) treaty.status = 'COLLATERAL_FAILED';
        } else if (job.type === 'treaty_settlement') {
          const treaty = this.treaties.find(item => item.id === job.snapshot?.treatyId);
          const deposit = treaty?.deposits?.[job.snapshot?.partyKey];
          if (deposit) deposit.state = 'escrowed';
        } else if (job.type === 'treaty_tribute') {
          const treaty = this.treaties.find(item => item.id === job.snapshot?.treatyId);
          if (treaty?.terms?.tribute && treaty.tributeState) {
            const tribute = treaty.tributeState;
            const terms = treaty.terms.tribute;
            tribute.numState = 'failed';
            const plot = this.getPlotById(terms.sourcePlotId);
            if (plot && tribute.resourceState === 'locked') {
              plot.stockpile ||= {};
              plot.stockpile[terms.resource] = +(
                Number(plot.stockpile[terms.resource] || 0) + Number(terms.resourceAmount || 0)
              ).toFixed(6);
              tribute.resourceState = 'returned';
            }
            treaty.status = 'COLLATERAL_FAILED';
          }
        } else if (job.type === 'treaty_tribute_settlement') {
          const treaty = this.treaties.find(item => item.id === job.snapshot?.treatyId);
          if (treaty?.tributeState) treaty.tributeState.numState = 'escrowed';
        } else if (job.type === 'treaty_tribute_refund') {
          const treaty = this.treaties.find(item => item.id === job.snapshot?.treatyId);
          if (treaty?.tributeState) treaty.tributeState.numState = 'escrowed';
        }
        this.scheduleSave();
        return;
      }

      if (job.type === 'auction_bid') {
        chainLedger.unlock(job.snapshot?.from, Number(job.snapshot?.amount) || 0);
        if (Number(job.snapshot?.refundAmount) > 0) chainLedger.unlock(TREASURY, Number(job.snapshot.refundAmount));
        if (this.chainActivity?.getAtomicSwap(job.snapshot?.auctionId)?.state === 'locked') {
          this.chainActivity.clearAtomicSwapJob(job.snapshot.auctionId, job.id);
        }
        const auc = this.auctions.find(item => item.id === job.snapshot?.auctionId);
        if (auc) auc.pendingBidJobId = null;
        this.scheduleSave();
        return;
        return;
      }
    } finally {
      mintQueue._saveSoon();
    }
  }
}

for (const Mixin of [ResourceMethods, EquipmentMethods, MilitaryMethods, EconomyMethods, SettlementMethods, MarketplaceMethods, CoinMethods, DiplomacyMethods]) {
  for (const name of Object.getOwnPropertyNames(Mixin.prototype)) {
    if (name !== 'constructor') Object.defineProperty(GameStore.prototype, name, Object.getOwnPropertyDescriptor(Mixin.prototype, name));
  }
}

export const gameStore = new GameStore();
