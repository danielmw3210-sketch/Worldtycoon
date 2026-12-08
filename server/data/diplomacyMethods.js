import { randomUUID } from 'node:crypto';
import { CONFIG } from '../config.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { mintQueue } from '../numista/mintQueue.js';
import { chainLedger } from './chainLedger.js';
import { sha256Hex, canonicalJson, DEED_ASSET_TYPE, NUM_ASSET_ID, CURRENCY_ASSET_TYPE, normalizeNum, toUnits } from './deedRegistry.js';
import { userManager } from './users.js';

const cleanName = value => String(value || '').replace(/^@/, '').trim().toLowerCase();
const validNum = value => Number.isFinite(Number(value)) && Number(value) >= 0;

export class DiplomacyMethods {
  getGuildBadge(username) {
    const name = cleanName(username);
    const guild = Object.values(this.guilds || {}).find(item => item.members?.[name]);
    return guild ? { tag: guild.tag, color: guild.color, name: guild.name } : null;
  }

  listGuilds() {
    return Object.values(this.guilds || {}).map(guild => this._guildView(guild));
  }

  getGuild(id) {
    const guild = this.guilds?.[String(id)] || Object.values(this.guilds || {}).find(g => g.tag === String(id || '').toUpperCase());
    return guild ? this._guildView(guild) : null;
  }

  _guildView(guild) {
    const members = Object.entries(guild.members || {}).map(([username, role]) => ({ username, role }));
    const plots = this.plots.filter(plot => plot.isClaimed && members.some(member =>
      member.username === cleanName(plot.owner)));
    const formations = Object.values(this.playerArmies || {}).flat().filter(army =>
      members.some(member => member.username === army.owner));
    const troops = formations.reduce((sum, army) => sum + (army.soldierIds || []).length, 0);
    return {
      ...guild,
      members,
      power: {
        plots: plots.length,
        castles: plots.filter(plot => plot.isCastle).length,
        troops,
        treasuryNum: Number(guild.treasuryNum) || 0,
        treasuryPegged: chainLedger.getPeggedBalance(guild.treasuryAccount),
        resources: { ...(guild.resources || {}) }
      }
    };
  }

  createGuild(username, input = {}) {
    const founder = cleanName(username);
    if (!userManager.getUser(founder)) throw new Error('Registered player account required');
    const name = String(input.name || '').trim();
    const tag = String(input.tag || '').trim().toUpperCase();
    if (name.length < 3 || name.length > 40) throw new Error('Guild name must be 3–40 characters');
    if (!/^[A-Z]{3,5}$/.test(tag)) throw new Error('Guild tag must be 3–5 letters');
    if (Object.values(this.guilds).some(g => g.tag === tag || g.name.toLowerCase() === name.toLowerCase())) {
      throw new Error('Guild name or tag is already in use');
    }
    const fee = Number(CONFIG.GUILDS?.FOUNDING_FEE_NUM) || 0;
    if (chainLedger.getBalance(founder).available < fee) throw new Error(`Founding this guild costs ${fee} NUM`);
    const id = randomUUID();
    const guild = {
      id, name, tag, color: /^#[0-9a-f]{6}$/i.test(input.color || '') ? input.color : '#f59e0b',
      banner: String(input.banner || '').slice(0, 120),
      description: String(input.description || '').trim().slice(0, 500),
      leader: founder, members: { [founder]: 'Leader' }, invites: [], applications: [],
      treasuryNum: 0, treasuryAccount: `wtguild${id.replace(/-/g, '').slice(0, 12)}`,
      resources: {}, createdAt: new Date().toISOString()
    };
    const feeJob = fee > 0 ? this._enqueueNumTransfer({
      type: 'guild_found', from: founder, to: CONFIG.CHAIN.TREASURY_USERNAME || 'crown_treasury',
      amount: fee, description: `Guild founding fee · ${name}`,
      snapshot: { guildId: id }
    }) : null;
    this.guilds[id] = guild;
    this.scheduleSave();
    return { guild: this._guildView(guild), foundingFee: fee, foundingJob: feeJob ? mintQueue.publicJob(feeJob) : null };
  }

  _guildRole(guild, username) {
    return guild?.members?.[cleanName(username)] || null;
  }

  _requireGuildRole(guild, username, roles) {
    const role = this._guildRole(guild, username);
    if (!role || !roles.includes(role)) throw new Error('Guild Leader or Officer permission required');
    return role;
  }

  applyToGuild(username, guildId) {
    const guild = this.guilds?.[String(guildId)];
    if (!guild) throw new Error('Guild not found');
    const name = cleanName(username);
    if (Object.values(this.guilds).some(item => item.members?.[name])) throw new Error('Leave your current guild first');
    if (guild.applications.includes(name)) return { success: true, alreadyApplied: true };
    guild.applications.push(name);
    this.scheduleSave();
    return { success: true };
  }

  inviteToGuild(username, guildId, targetUsername) {
    const guild = this.guilds?.[String(guildId)];
    this._requireGuildRole(guild, username, ['Leader', 'Officer']);
    const target = cleanName(targetUsername);
    if (!userManager.getUser(target)) throw new Error('Player account not found');
    if (Object.values(this.guilds).some(item => item.members?.[target])) throw new Error('Player already belongs to a guild');
    if (!guild.invites.includes(target)) guild.invites.push(target);
    this.scheduleSave();
    return { success: true, guild: this._guildView(guild) };
  }

  joinGuild(username, guildId) {
    const guild = this.guilds?.[String(guildId)];
    if (!guild) throw new Error('Guild not found');
    const name = cleanName(username);
    if (!guild.invites.includes(name) && !guild.applications.includes(name)) throw new Error('Guild invite or application required');
    if (Object.values(this.guilds).some(item => item.members?.[name])) throw new Error('Player already belongs to a guild');
    guild.invites = guild.invites.filter(item => item !== name);
    guild.applications = guild.applications.filter(item => item !== name);
    guild.members[name] = 'Member';
    this.scheduleSave();
    return { success: true, guild: this._guildView(guild) };
  }

  manageGuildMember(username, guildId, targetUsername, action) {
    const guild = this.guilds?.[String(guildId)];
    const actorRole = this._requireGuildRole(guild, username, ['Leader', 'Officer']);
    const target = cleanName(targetUsername);
    const targetRole = guild?.members?.[target];
    if (action === 'approve') {
      if (actorRole !== 'Leader' && actorRole !== 'Officer') throw new Error('Officer permission required');
      if (!guild.applications.includes(target)) throw new Error('Application not found');
      guild.applications = guild.applications.filter(item => item !== target);
      guild.members[target] = 'Member';
    } else {
      if (!targetRole) throw new Error('Guild member not found');
      if (target === guild.leader) throw new Error('Guild Leader cannot be removed or demoted');
      if (actorRole !== 'Leader' && targetRole !== 'Member') throw new Error('Officers can only manage Members');
      if (action === 'promote') guild.members[target] = 'Officer';
      else if (action === 'demote') guild.members[target] = 'Member';
      else if (action === 'kick') delete guild.members[target];
      else throw new Error('Unsupported member action');
    }
    this.scheduleSave();
    return { success: true, guild: this._guildView(guild) };
  }

  leaveGuild(username, guildId) {
    const guild = this.guilds?.[String(guildId)];
    const name = cleanName(username);
    if (!guild?.members?.[name]) throw new Error('Guild membership required');
    if (name === guild.leader && Object.keys(guild.members).length > 1) throw new Error('Transfer leadership before leaving');
    if (name === guild.leader) delete this.guilds[guild.id];
    else delete guild.members[name];
    this.scheduleSave();
    return { success: true };
  }

  async _currentHeight() {
    return Number(await chainAdapter.getHeight()) || 0;
  }

  _party(value, actor) {
    if (!value || value.type === 'player') {
      const id = cleanName(value?.id || actor);
      if (!userManager.getUser(id)) throw new Error('Player account not found');
      return { type: 'player', id, key: `player:${id}` };
    }
    if (value.type !== 'guild') throw new Error('Party type must be player or guild');
    const rawGuild = String(value.id || '').trim();
    const guild = this.guilds?.[rawGuild] ||
      Object.values(this.guilds || {}).find(item => item.tag === rawGuild.toUpperCase() || item.name.toLowerCase() === rawGuild.toLowerCase());
    if (!guild) throw new Error('Guild not found');
    return { type: 'guild', id: guild.id, key: `guild:${guild.id}` };
  }

  _partyForMember(username) {
    const name = cleanName(username);
    const guild = Object.values(this.guilds).find(item => item.members?.[name]);
    return guild
      ? { type: 'guild', id: guild.id, key: `guild:${guild.id}` }
      : { type: 'player', id: name, key: `player:${name}` };
  }

  _partyCanAct(party, username) {
    if (party.type === 'player') return party.id === cleanName(username);
    const guild = this.guilds?.[party.id];
    return ['Leader', 'Officer'].includes(this._guildRole(guild, username));
  }

  _partyOwnsPlot(party, plot) {
    const owner = cleanName(plot?.owner);
    if (!owner) return false;
    return party.type === 'player'
      ? owner === party.id
      : !!this.guilds?.[party.id]?.members?.[owner];
  }

  _lockCollateral(payer, amount, treaty) {
    const value = normalizeNum(Number(amount) || 0);
    if (!validNum(value) || value > 1_000_000_000) throw new Error('Invalid collateral amount');
    if (!value) return { amount: 0, jobId: null };
    const job = this._enqueueNumTransfer({
      type: 'treaty_collateral', from: payer, to: treaty.escrowAccount, amount: value,
      description: `Lock ${value} NUM collateral for treaty ${treaty.id}`,
      snapshot: { treatyId: treaty.id, partyKey: treaty.partyKey }
    });
    return { amount: value, jobId: job.id };
  }

  _enqueueTreatyFunding(payer, treaty, collateralAmount, tributeAmount, partyKey) {
    const collateral = Number(collateralAmount) || 0;
    const tribute = Number(tributeAmount) || 0;
    const total = collateral + tribute;
    if (!(total > 0) || !Number.isFinite(total) || total > 1_000_000_000) {
      throw new Error('Invalid treaty funding amount');
    }
    if (chainLedger.getBalance(payer).available < total) {
      throw new Error('Insufficient NUM for collateral and the scheduled tribute');
    }

    const transfers = [
      { key: 'collateral', to: treaty.escrowAccount, amount: collateral },
      { key: 'tribute', to: treaty.tributeEscrowAccount, amount: tribute }
    ];
    const registrationSteps = this._registrationSteps([
      payer,
      treaty.escrowAccount,
      treaty.tributeEscrowAccount
    ]);
    let locked = false;
    try {
      chainLedger.lock(payer, total);
      locked = true;
      const job = mintQueue.enqueue({
        type: 'treaty_funding',
        username: payer,
        assetId: NUM_ASSET_ID,
        snapshot: {
          treatyId: treaty.id,
          partyKey,
          from: payer,
          amount: total,
          transfers
        },
        meta: { name: `Fund treaty ${treaty.id}` },
        steps: [
          ...registrationSteps,
          ...transfers.map(transfer => ({
            key: transfer.key,
            label: `Lock ${transfer.amount} NUM for treaty ${treaty.id}`,
            operation: {
              accountIndex: 0,
              kind: 'transfer',
              assetId: NUM_ASSET_ID,
              assetType: CURRENCY_ASSET_TYPE,
              from: payer,
              to: transfer.to,
              amountUnits: toUnits(transfer.amount)
            },
            compensate: {
              accountIndex: 0,
              kind: 'transfer',
              assetId: NUM_ASSET_ID,
              assetType: CURRENCY_ASSET_TYPE,
              from: transfer.to,
              to: payer,
              amountUnits: toUnits(transfer.amount)
            }
          }))
        ]
      });
      return { amount: collateral, jobId: job.id };
    } catch (err) {
      if (locked) chainLedger.unlock(payer, total);
      registrationSteps.forEach(step => this.pendingUsernameRegistrations.delete(step.operation.username));
      throw err;
    }
  }

  async proposeTreaty(username, input = {}) {
    const proposer = this._party(input.partyA, username);
    const counterparty = this._party(input.partyB, username);
    if (proposer.key === counterparty.key) throw new Error('Treaty parties must be different');
    if (!this._partyCanAct(proposer, username)) throw new Error('You may only propose on behalf of your own party');
    if (!['peace', 'joint_attack', 'trade_tribute'].includes(input.type)) throw new Error('Unsupported treaty type');
    const durationBlocks = Math.floor(Number(input.durationBlocks));
    if (!Number.isInteger(durationBlocks) || durationBlocks < 720 || durationBlocks > 21600) {
      throw new Error('Treaty duration must be 720–21,600 blocks');
    }
    let target = null;
    if (input.type === 'joint_attack') {
      if (!input.target?.id || !['player', 'guild'].includes(input.target.type)) {
        throw new Error('Joint Attack Treaty requires a target player or guild');
      }
      target = this._party(input.target, username);
      if ([proposer.key, counterparty.key].includes(target.key)) {
        throw new Error('Joint Attack target must be outside the treaty parties');
      }
    }
    const actor = cleanName(username);
    const firstDeposit = normalizeNum(Number(input.proposerDeposit ?? input.collateralNum ?? 0));
    if (!validNum(firstDeposit)) throw new Error('Invalid collateral amount');
    if (['peace', 'joint_attack', 'trade_tribute'].includes(input.type) && firstDeposit <= 0) {
      throw new Error('The proposing or obligated party must deposit positive NUM collateral');
    }
    let tributeTerms = null;
    if (input.type === 'trade_tribute') {
      const numAmount = normalizeNum(Number(input.tribute?.numAmount) || 0);
      const resource = String(input.tribute?.resource || '').toLowerCase();
      const resourceAmount = Number(input.tribute?.resourceAmount) || 0;
      if (!Number.isFinite(numAmount) || numAmount < 0 ||
          !Number.isFinite(resourceAmount) || resourceAmount < 0 ||
          (numAmount <= 0 && resourceAmount <= 0)) {
        throw new Error('Trade / Tribute Treaty requires a positive NUM or resource amount');
      }
      let resourcePlot = null;
      let destinationPlot = null;
      if (resourceAmount > 0) {
        if (!['wood', 'iron', 'tin', 'copper', 'silver', 'gold'].includes(resource)) {
          throw new Error('Choose a supported resource for the treaty');
        }
        resourcePlot = this.getPlotById(input.tribute?.sourcePlotId);
        destinationPlot = this.getPlotById(input.tribute?.destinationPlotId);
        if (!resourcePlot || !this._partyOwnsPlot(proposer, resourcePlot)) {
          throw new Error('The proposing party must own the resource source plot');
        }
        if (!destinationPlot || !this._partyOwnsPlot(counterparty, destinationPlot)) {
          throw new Error('The counterparty must own the resource destination plot');
        }
        if (Number(resourcePlot.stockpile?.[resource] || 0) < resourceAmount) {
          throw new Error(`Insufficient ${resource} in the source plot stockpile`);
        }
      }
      if (chainLedger.getBalance(actor).available < firstDeposit + numAmount) {
        throw new Error('Insufficient NUM for collateral and the scheduled tribute');
      }
      tributeTerms = {
        fromPartyKey: proposer.key,
        toPartyKey: counterparty.key,
        numAmount,
        resource,
        resourceAmount,
        sourcePlotId: resourcePlot?.id || null,
        destinationPlotId: destinationPlot?.id || null
      };
    }
    const block = await this._currentHeight();
    const id = randomUUID();
    const treaty = {
      id, type: input.type, status: 'PENDING_SIGNATURE',
      parties: [proposer, counterparty],
      signers: { [proposer.key]: actor },
      deposits: {},
      escrowAccount: `wtescrow${id.replace(/-/g, '').slice(0, 12)}`,
      tributeEscrowAccount: `wttribute${id.replace(/-/g, '').slice(0, 10)}`,
      terms: {
        target,
        tribute: tributeTerms,
        failureRecipient: input.failureRecipient || 'cosigner'
      },
      tributeState: tributeTerms ? {
        resourceState: tributeTerms.resourceAmount > 0 ? 'locked' : 'none',
        numState: tributeTerms.numAmount > 0 ? 'pending' : 'none'
      } : null,
      startBlockHeight: block,
      expiryBlockHeight: block + durationBlocks,
      createdAt: new Date().toISOString(),
      fulfilledBy: [],
      anchor: null
    };
    const numTribute = Number(tributeTerms?.numAmount) || 0;
    const proposerDeposit = numTribute > 0
      ? this._enqueueTreatyFunding(actor, treaty, firstDeposit, numTribute, proposer.key)
      : this._lockCollateral(actor, firstDeposit, {
        id: treaty.id, escrowAccount: treaty.escrowAccount, partyKey: proposer.key
      });
    treaty.deposits[proposer.key] = {
      payer: actor, amount: proposerDeposit.amount,
      jobId: proposerDeposit.jobId, state: proposerDeposit.amount ? 'pending' : 'locked'
    };
    if (numTribute > 0) treaty.tributeState.numJobId = proposerDeposit.jobId;
    if (tributeTerms?.resourceAmount > 0) {
      const sourcePlot = this.getPlotById(tributeTerms.sourcePlotId);
      sourcePlot.stockpile[tributeTerms.resource] = +(
        Number(sourcePlot.stockpile[tributeTerms.resource]) - tributeTerms.resourceAmount
      ).toFixed(6);
    }
    this.treaties.push(treaty);
    this.scheduleSave();
    return treaty;
  }

  async acceptTreaty(username, treatyId, collateralNum = 0) {
    const treaty = this.treaties.find(item => item.id === String(treatyId));
    if (!treaty || treaty.status !== 'PENDING_SIGNATURE') throw new Error('Treaty is not awaiting signature');
    if (await this._currentHeight() >= treaty.expiryBlockHeight) throw new Error('Treaty signing window has expired');
    const actor = cleanName(username);
    const party = treaty.parties.find(item => item.key !== Object.keys(treaty.signers)[0]);
    if (!party || !this._partyCanAct(party, actor)) throw new Error('Only the counterparty may sign this treaty');
    if (['peace', 'joint_attack'].includes(treaty.type) && Number(collateralNum) <= 0) {
      throw new Error('Both parties must deposit positive NUM collateral');
    }
    if (Object.values(treaty.deposits).some(item => item.state === 'pending')) {
      throw new Error('The proposing party collateral is still confirming; retry after its transfer settles');
    }
    if (treaty.tributeState?.numState === 'pending') {
      throw new Error('The scheduled NUM tribute is still confirming; retry after its transfer settles');
    }
    const collateral = this._lockCollateral(actor, collateralNum, {
      id: treaty.id, escrowAccount: treaty.escrowAccount, partyKey: party.key
    });
    treaty.signers[party.key] = actor;
    treaty.deposits[party.key] = {
      payer: actor, amount: collateral.amount, jobId: collateral.jobId,
      state: collateral.amount ? 'pending' : 'locked'
    };
    treaty.status = 'ACTIVE';
    const termsForHash = {
      parties: treaty.parties.map(item => item.key).sort(),
      type: treaty.type,
      terms: treaty.terms,
      startBlockHeight: treaty.startBlockHeight,
      expiryBlockHeight: treaty.expiryBlockHeight,
      depositAmount: Object.values(treaty.deposits).reduce((sum, item) => sum + item.amount, 0)
    };
    const treatyHash = sha256Hex(canonicalJson(termsForHash));
    const assetId = sha256Hex(`worldtycoon:treaty:v1:${treaty.id}`);
    let anchor;
    try {
      anchor = await chainAdapter.execute({
        kind: 'create_asset', accountIndex: 0, assetId, assetType: DEED_ASSET_TYPE,
        maxSupply: 1, metadataHash: treatyHash
      });
    } catch (error) {
      treaty.status = 'ANCHOR_FAILED';
      treaty.anchorError = error.message;
      this.scheduleSave();
      throw error;
    }
    treaty.canonicalHash = treatyHash;
    treaty.anchor = { assetId, txHash: anchor.txHash || null, acceptedAtHeight: anchor.acceptedAtHeight, status: 'submitted' };
    treaty.signedAt = new Date().toISOString();
    this.scheduleSave();
    return treaty;
  }

  _releaseTreatyDeposits(treaty, forfeitingParty = null, beneficiaryParty = null) {
    for (const [partyKey, deposit] of Object.entries(treaty.deposits || {})) {
      if (!['locked', 'escrowed'].includes(deposit.state) || deposit.amount <= 0) continue;
      const forfeited = partyKey === forfeitingParty;
      const receiverParty = forfeited ? beneficiaryParty : partyKey;
      const receivingParty = treaty.parties.find(party => party.key === receiverParty);
      const receiverDeposit = treaty.deposits[receiverParty];
      const guild = receivingParty?.type === 'guild' ? this.guilds[receivingParty.id] : null;
      const destination = guild?.treasuryAccount || receiverDeposit?.payer || CONFIG.CHAIN.TREASURY_USERNAME || 'crown_treasury';
      try {
        const job = this._enqueueNumTransfer({
          type: 'treaty_settlement', from: treaty.escrowAccount, to: destination, amount: deposit.amount,
          description: `${forfeited ? 'Forfeit' : 'Return'} treaty collateral`,
          snapshot: { treatyId: treaty.id, partyKey, forfeited, guildId: guild?.id || null }
        });
        deposit.settlementJobId = job.id;
        deposit.state = 'settlement_pending';
      } catch (error) {
        console.error(`[treaty] Could not queue settlement for ${treaty.id}: ${error.message}`);
      }
    }
  }

  _settleTreatyTribute(treaty) {
    const terms = treaty.terms?.tribute;
    const tribute = treaty.tributeState;
    if (!terms || !tribute) return false;
    let changed = false;
    if (tribute.resourceState === 'locked') {
      const plot = this.getPlotById(terms.destinationPlotId);
      if (!plot) {
        console.error(`[treaty] Resource destination ${terms.destinationPlotId} missing for ${treaty.id}`);
      } else {
        plot.stockpile ||= {};
        plot.stockpile[terms.resource] = +(
          Number(plot.stockpile[terms.resource] || 0) + Number(terms.resourceAmount || 0)
        ).toFixed(6);
        tribute.resourceState = 'delivered';
        changed = true;
      }
    }
    if (tribute.numState !== 'escrowed') return changed;
    const recipient = treaty.parties.find(party => party.key === terms.toPartyKey);
    const guild = recipient?.type === 'guild' ? this.guilds[recipient.id] : null;
    const receiver = guild?.treasuryAccount || recipient?.id;
    if (!receiver) throw new Error(`Treaty ${treaty.id} has no valid tribute recipient`);
    try {
      const job = this._enqueueNumTransfer({
        type: 'treaty_tribute_settlement',
        from: treaty.tributeEscrowAccount,
        to: receiver,
        amount: Number(terms.numAmount),
        description: `Settle scheduled NUM tribute for treaty ${treaty.id}`,
        snapshot: { treatyId: treaty.id, from: treaty.tributeEscrowAccount, to: receiver, amount: Number(terms.numAmount), guildId: guild?.id || null }
      });
      tribute.numSettlementJobId = job.id;
      tribute.numState = 'settlement_pending';
      changed = true;
    } catch (error) {
      console.error(`[treaty] Could not queue NUM tribute settlement for ${treaty.id}: ${error.message}`);
    }
    return changed;
  }

  _refundTreatyTribute(treaty) {
    const terms = treaty.terms?.tribute;
    const tribute = treaty.tributeState;
    if (!terms || !tribute) return false;
    let changed = false;
    if (tribute.resourceState === 'locked') {
      const plot = this.getPlotById(terms.sourcePlotId);
      if (plot) {
        plot.stockpile ||= {};
        plot.stockpile[terms.resource] = +(
          Number(plot.stockpile[terms.resource] || 0) + Number(terms.resourceAmount || 0)
        ).toFixed(6);
        tribute.resourceState = 'returned';
        changed = true;
      }
    }
    if (tribute.numState !== 'escrowed') return changed;
    const payer = treaty.signers?.[terms.fromPartyKey];
    if (!payer) throw new Error(`Treaty ${treaty.id} has no NUM tribute payer`);
    try {
      const job = this._enqueueNumTransfer({
        type: 'treaty_tribute_refund',
        from: treaty.tributeEscrowAccount,
        to: payer,
        amount: Number(terms.numAmount),
        description: `Return scheduled NUM tribute for treaty ${treaty.id}`,
        snapshot: { treatyId: treaty.id, from: treaty.tributeEscrowAccount, to: payer, amount: Number(terms.numAmount) }
      });
      tribute.numRefundJobId = job.id;
      tribute.numState = 'refund_pending';
      changed = true;
    } catch (error) {
      console.error(`[treaty] Could not queue NUM tribute refund for ${treaty.id}: ${error.message}`);
    }
    return changed;
  }

  breachPeaceTreaties(attackerParty, victimParty) {
    const nowHeight = Number(chainAdapter.capabilitiesSnapshot().chainHeight) || 0;
    const breached = [];
    for (const treaty of this.treaties) {
      if (treaty.type !== 'peace' || treaty.status !== 'ACTIVE' || nowHeight >= treaty.expiryBlockHeight) continue;
      const [a, b] = treaty.parties;
      if (!((a.key === attackerParty && b.key === victimParty) || (b.key === attackerParty && a.key === victimParty))) continue;
      this._releaseTreatyDeposits(treaty, attackerParty, victimParty);
      treaty.status = 'BREACHED';
      treaty.breachedBy = attackerParty;
      treaty.breachedAtBlock = nowHeight;
      treaty.oathbreakerCooldownUntil = nowHeight + 720;
      const oathbreaker = treaty.signers?.[attackerParty];
      if (oathbreaker) {
        this.playerReputation[oathbreaker] ||= { oathbreakerCount: 0, diplomaticPenalty: 0, cooldownUntilBlock: 0 };
        this.playerReputation[oathbreaker].oathbreakerCount += 1;
        this.playerReputation[oathbreaker].diplomaticPenalty -= 100;
        this.playerReputation[oathbreaker].cooldownUntilBlock = Math.max(
          this.playerReputation[oathbreaker].cooldownUntilBlock, nowHeight + 720
        );
        treaty.oathbreaker = oathbreaker;
      }
      breached.push(treaty);
    }
    if (breached.length) this.scheduleSave();
    return breached;
  }

  async declareWar(username, input = {}) {
    const attacker = this._party(input.attacker, username);
    const defender = this._party(input.defender, username);
    if (attacker.key === defender.key) throw new Error('Cannot declare war on your own party');
    if (!this._partyCanAct(attacker, username)) throw new Error('War declaration permission required');
    const declaredBlock = await this._currentHeight();
    const reputation = this.playerReputation[cleanName(username)];
    if (Number(reputation?.cooldownUntilBlock) > declaredBlock) {
      throw new Error(`Oathbreaker cooldown remains active until block ${reputation.cooldownUntilBlock}`);
    }
    const blockingTreaties = this.treaties.filter(treaty =>
      treaty.type === 'peace' && treaty.status === 'ACTIVE' &&
      treaty.parties.some(party => party.key === attacker.key) &&
      treaty.parties.some(party => party.key === defender.key) &&
      Number(treaty.expiryBlockHeight) > declaredBlock);
    const forfeitAmount = blockingTreaties.reduce((sum, treaty) =>
      sum + Number(treaty.deposits?.[attacker.key]?.amount || 0), 0);
    if (blockingTreaties.length && !input.breakTreaty) {
      throw new Error('An active Peace Treaty blocks war; confirm breakTreaty to forfeit collateral');
    }
    if (blockingTreaties.length && input.breakTreaty &&
        Math.abs(Number(input.confirmedForfeitNum) - forfeitAmount) > 0.000001) {
      throw new Error(`Confirm the exact treaty forfeiture amount: ${forfeitAmount} NUM`);
    }
    if (blockingTreaties.some(treaty =>
      Object.values(treaty.deposits).some(item => item.amount > 0 && item.state !== 'escrowed'))) {
      throw new Error('Treaty collateral is still confirming; retry the declaration when escrow is settled');
    }
    const breached = blockingTreaties.length
      ? this.breachPeaceTreaties(attacker.key, defender.key)
      : [];
    const war = {
      id: randomUUID(), attacker, defender, status: 'ACTIVE',
      declaredAt: new Date().toISOString(), declaredBlock,
      score: { attacker: { battlesWon: 0, plotsCaptured: 0, troopsDefeated: 0, numPlundered: 0 }, defender: { battlesWon: 0, plotsCaptured: 0, troopsDefeated: 0, numPlundered: 0 } },
      resolution: null
    };
    this.wars.push(war);
    this.scheduleSave();
    return { war, breachedTreaties: breached.map(treaty => treaty.id) };
  }

  isHostileAllowed(attackerUsername, defenderUsername, breakTreaty = false) {
    const attacker = this._partyForMember(attackerUsername);
    const defender = this._partyForMember(defenderUsername);
    if (attacker.key === defender.key) return false;
    const activeWar = this.wars.some(war => war.status === 'ACTIVE' &&
      ((war.attacker.key === attacker.key && war.defender.key === defender.key) ||
       (war.attacker.key === defender.key && war.defender.key === attacker.key)));
    if (activeWar) return true;
    const peace = this.treaties.find(treaty => treaty.type === 'peace' && treaty.status === 'ACTIVE' &&
      treaty.parties.some(party => party.key === attacker.key) &&
      treaty.parties.some(party => party.key === defender.key) &&
      treaty.expiryBlockHeight > Number(chainAdapter.capabilitiesSnapshot().chainHeight || 0));
    if (peace) {
      if (!breakTreaty) return false;
      this.breachPeaceTreaties(attacker.key, defender.key);
      this.scheduleSave();
      return true;
    }
    return false;
  }

  resolveWar(username, warId, resolution, reparations = {}) {
    const war = this.wars.find(item => item.id === String(warId) && item.status === 'ACTIVE');
    if (!war) throw new Error('Active war not found');
    const actingParty = [war.attacker, war.defender].find(party => this._partyCanAct(party, username));
    if (!actingParty) throw new Error('Only a belligerent party may resolve this war');
    if (!['peace', 'surrender'].includes(resolution)) throw new Error('Resolution must be peace or surrender');
    const pendingBattle = [...mintQueue.jobs, ...mintQueue.history].some(job => {
      if (job.type !== 'battle_settlement' ||
          ['reverted', 'failed', 'revert_failed'].includes(job.status)) return false;
      const report = job.snapshot?.report;
      if (!report) return false;
      if (job.status === 'confirmed' &&
          this.battleLog.some(battle => battle.battleId === report.battleId)) return false;
      if (report.attackerPartyKey && report.defenderPartyKey) {
        return (report.attackerPartyKey === war.attacker.key && report.defenderPartyKey === war.defender.key) ||
          (report.attackerPartyKey === war.defender.key && report.defenderPartyKey === war.attacker.key);
      }
      const attacker = this._partyForMember(report.attacker);
      const defender = this._partyForMember(report.defender);
      return (attacker.key === war.attacker.key && defender.key === war.defender.key) ||
        (attacker.key === war.defender.key && defender.key === war.attacker.key);
    });
    if (pendingBattle) throw new Error('Resolve all pending battle reports before ending this war');
    const opposingParty = actingParty.key === war.attacker.key ? war.defender : war.attacker;
    let reparation = null;
    let reparationJob = null;
    if (resolution === 'surrender') {
      const readAmount = (asset, precision) => {
        const raw = reparations?.[asset];
        if (raw === undefined || raw === null || raw === '') return 0;
        const amount = Number(raw);
        if (!Number.isFinite(amount) || amount < 0 ||
            Math.abs(amount * precision - Math.round(amount * precision)) > 1e-8) {
          throw new Error(`Reparations must be non-negative and use at most ${precision === 1e6 ? 6 : 3} decimal places`);
        }
        return amount;
      };
      const amounts = {
        NUM: normalizeNum(readAmount('NUM', 1e6)),
        sNUM: readAmount('sNUM', 1000),
        gNUM: readAmount('gNUM', 1000)
      };
      for (const [asset, amount] of Object.entries(amounts)) {
        if (!Number.isFinite(amount) || amount < 0) throw new Error(`Invalid ${asset} reparations amount`);
      }
      const requested = Object.entries(amounts).filter(([, amount]) => amount > 0);
      if (requested.length > 1) throw new Error('Choose one reparation asset per surrender');
      if (requested.length) {
        const [asset, amount] = requested[0];
        const sourceGuild = actingParty.type === 'guild' ? this.guilds[actingParty.id] : null;
        const targetGuild = opposingParty.type === 'guild' ? this.guilds[opposingParty.id] : null;
        const from = sourceGuild?.treasuryAccount || actingParty.id;
        const to = targetGuild?.treasuryAccount || opposingParty.id;
        if (asset === 'NUM') {
          if (chainLedger.getBalance(from).available < amount) {
            throw new Error('Insufficient NUM in the surrendering party treasury for reparations');
          }
          reparationJob = this._enqueueNumTransfer({
            type: 'war_reparation',
            from,
            to,
            amount,
            description: `War reparations · ${war.id}`,
            snapshot: {
              warId: war.id,
              from,
              to,
              sourceGuildId: sourceGuild?.id || null,
              targetGuildId: targetGuild?.id || null
            }
          });
          reparation = { asset, amount, from, to, state: 'pending', jobId: reparationJob.id };
        } else {
          chainLedger.transferPegged(from, to, asset, amount);
          reparation = { asset, amount, from, to, state: 'paid', at: new Date().toISOString() };
        }
      }
    } else if (Object.values(reparations || {}).some(value => Number(value) > 0)) {
      throw new Error('Reparations can only be included with surrender');
    }
    war.status = resolution === 'surrender' ? 'SURRENDERED' : 'PEACE';
    war.winner = resolution === 'surrender' ? opposingParty.key : null;
    war.surrenderedParty = resolution === 'surrender' ? actingParty.key : null;
    war.resolution = {
      type: resolution,
      by: cleanName(username),
      surrenderedParty: war.surrenderedParty,
      victoriousParty: war.winner,
      reparations: reparation,
      at: new Date().toISOString()
    };
    this.scheduleSave();
    return {
      ...war,
      reparationJob: reparationJob ? mintQueue.publicJob(reparationJob) : null
    };
  }

  launchWarBattle(username, warId, armyId, targetPlotId) {
    const war = this.wars.find(item => item.id === String(warId) && item.status === 'ACTIVE');
    if (!war) throw new Error('Active war not found');
    const memberParty = this._partyForMember(username);
    const actingParty = [war.attacker, war.defender].find(party => party.key === memberParty.key);
    if (!actingParty) throw new Error('Only a belligerent party may launch a battle');
    const army = (this.playerArmies[String(username).replace(/^@/, '').toLowerCase()] || [])
      .find(item => item.id === String(armyId));
    if (!army) throw new Error('Choose an army you command');
    const target = this.getPlotById(targetPlotId);
    if (!target?.isClaimed) throw new Error('Choose a claimed plot controlled by the opposing war party');
    const defender = String(target.controller || target.castleOwner || target.owner || '')
      .replace(/^@/, '').toLowerCase();
    const targetParty = this._partyForMember(defender);
    const opposingParty = actingParty.key === war.attacker.key ? war.defender : war.attacker;
    if (targetParty.key !== opposingParty.key) {
      throw new Error('Battle target must be controlled by the opposing party in this war');
    }
    return this.moveArmy(username, army.id, target.id, true, 'siege');
  }

  getWarBattles(username, warId) {
    const war = this.wars.find(item => item.id === String(warId));
    if (!war) throw new Error('War not found');
    const memberParty = this._partyForMember(username);
    if (![war.attacker, war.defender].some(party => party.key === memberParty.key)) {
      throw new Error('Only a belligerent party may view this war log');
    }
    return this.battleLog.filter(battle => {
      const attackerKey = battle.attackerPartyKey || this._partyForMember(battle.attacker).key;
      const defenderKey = battle.defenderPartyKey || this._partyForMember(battle.defender).key;
      return (attackerKey === war.attacker.key && defenderKey === war.defender.key) ||
        (attackerKey === war.defender.key && defenderKey === war.attacker.key);
    });
  }

  async tickDiplomacy() {
    const height = await this._currentHeight();
    let changed = false;
    for (const treaty of this.treaties) {
      if (treaty.status === 'PENDING_SIGNATURE' && height >= treaty.expiryBlockHeight) {
        treaty.status = 'EXPIRED';
        treaty.settledAtBlock = height;
        changed = true;
      }
      if (treaty.status === 'FULFILLED' || treaty.status === 'BREACHED') {
        this._releaseTreatyDeposits(treaty);
        if (treaty.status === 'FULFILLED' && this._settleTreatyTribute(treaty)) changed = true;
        continue;
      }
      if (['EXPIRED', 'ANCHOR_FAILED', 'COLLATERAL_FAILED'].includes(treaty.status)) {
        this._releaseTreatyDeposits(treaty);
        if (this._refundTreatyTribute(treaty)) changed = true;
        continue;
      }
      if (treaty.status !== 'ACTIVE' || height < treaty.expiryBlockHeight) continue;
      if (Object.values(treaty.deposits).some(deposit => deposit.state === 'pending')) continue;
      if (treaty.tributeState?.numState === 'pending') continue;
      if (Object.values(treaty.deposits).some(deposit => deposit.amount > 0 && deposit.state !== 'escrowed')) continue;
      if (treaty.type === 'joint_attack' && treaty.fulfilledBy.length < treaty.parties.length) {
        const missing = treaty.parties.filter(party => !treaty.fulfilledBy.includes(party.key));
        const loser = missing[0];
        const winner = treaty.parties.find(party => party.key !== loser.key);
        this._releaseTreatyDeposits(treaty, loser.key, winner.key);
        treaty.status = 'BREACHED';
        treaty.breachedBy = loser.key;
      } else {
        this._releaseTreatyDeposits(treaty);
        treaty.status = 'FULFILLED';
        this._settleTreatyTribute(treaty);
      }
      treaty.settledAtBlock = height;
      changed = true;
    }
    if (changed) this.scheduleSave();
  }

  getMarchingArmies() {
    const plotsById = new Map(this.plots.map(plot => [plot.id, plot]));
    return Object.values(this.playerArmies || {}).flat()
      .filter(army => ['marching', 'marching_to_siege', 'returning'].includes(army.status))
      .map(army => {
        const soldiers = (this.playerSoldiers[army.owner] || [])
          .filter(soldier => army.soldierIds?.includes(soldier.id));
        const troopComposition = soldiers.reduce((composition, soldier) => {
          composition[soldier.type] = (composition[soldier.type] || 0) + 1;
          return composition;
        }, {});
        return {
          id: army.id, name: army.name, owner: army.owner,
          guild: this.getGuildBadge(army.owner),
          originPlotId: army.originPlotId, targetPlotId: army.targetPlotId,
          originCoords: plotsById.get(army.originPlotId)?.coords || null,
          targetCoords: plotsById.get(army.targetPlotId)?.coords || null,
          departedAt: army.departedAt || army.startedAt,
          departedBlock: army.departedBlock || null,
          arrivesAt: army.arrivesAt, arrivalBlock: army.arrivalBlock || null,
          lastArrival: army.lastArrival || null,
          mission: army.mission || (army.siegeTarget ? 'siege' : 'march'),
          troopCount: soldiers.length, troopComposition, status: army.status,
          route: army.route || []
        };
      });
  }
}

