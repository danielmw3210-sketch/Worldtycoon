import React from 'react';
import { X, Shield, Users, ScrollText, Swords } from 'lucide-react';
import { useGame } from '../context/GameContext';
import WarRoomCard from './WarRoomCard';

const panelClass = 'rounded-xl border border-slate-700 bg-[#0f1724] p-3';
const inputClass = 'w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-sm text-white outline-none focus:border-amber-500';
const buttonClass = 'rounded-lg border border-amber-700/60 bg-amber-600/20 px-3 py-2 text-xs font-bold text-amber-200 hover:bg-amber-600/30 disabled:opacity-50';

export default function DiplomacyModal() {
  const { user, setActiveModal, addToast, refreshWallet } = useGame();
  const [warBattlesById, setWarBattlesById] = React.useState({});
  const [armies, setArmies] = React.useState([]);
  const [plots, setPlots] = React.useState([]);
  const [tab, setTab] = React.useState('guilds');
  const [guilds, setGuilds] = React.useState([]);
  const [treaties, setTreaties] = React.useState([]);
  const [wars, setWars] = React.useState([]);
  const [leaderboard, setLeaderboard] = React.useState([]);
  const [busy, setBusy] = React.useState(false);
  const [foundingFee, setFoundingFee] = React.useState(0);
  const [guildForm, setGuildForm] = React.useState({ name: '', tag: '', color: '#f59e0b', description: '' });
  const [inviteName, setInviteName] = React.useState('');
  const [deposit, setDeposit] = React.useState('1');
  const [depositAsset, setDepositAsset] = React.useState('NUM');
  const [treatyForm, setTreatyForm] = React.useState({ type: 'peace', partyType: 'player', partyId: '', durationBlocks: '720', target: '', tributeNum: '0', tributeResource: 'wood', tributeResourceAmount: '0', sourcePlotId: '', destinationPlotId: '' });
  const [warForm, setWarForm] = React.useState({ partyType: 'player', partyId: '', breakTreaty: false });
  const addToastRef = React.useRef(addToast);
  addToastRef.current = addToast;

  const request = React.useCallback(async (url, options = {}) => {
    const response = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${user?.token || ''}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Diplomacy request failed');
    return data;
  }, [user?.token]);

  const refresh = React.useCallback(async () => {
    const [guildData, treatyData, warData, leaderboardData, armyData, plotData] = await Promise.all([
      fetch('/api/guilds').then(res => res.json()),
      request('/api/treaties'),
      request('/api/wars'),
      fetch('/api/leaderboard').then(res => res.json()),
      request('/api/army').catch(() => ({ army: { armies: [] } })),
      fetch('/api/plots').then(res => res.json()).catch(() => ({ plots: [] }))
    ]);
    setArmies(armyData.army?.armies || []);
    setPlots(plotData.plots || []);
    setGuilds(guildData.guilds || []);
    setFoundingFee(guildData.foundingFeeNum || 0);
    setTreaties(treatyData.treaties || []);
    setWars(warData.wars || []);
    setLeaderboard(leaderboardData.players || []);
    const warLogs = await Promise.all((warData.wars || []).map(async war => {
      try {
        const data = await request(`/api/wars/${war.id}/battles?limit=100`);
        return [war.id, data.battles || []];
      } catch {
        return [war.id, []];
      }
    }));
    setWarBattlesById(Object.fromEntries(warLogs));
  }, [request]);

  React.useEffect(() => {
    refresh().catch(error => addToastRef.current(error.message, 'error'));
    const timer = setInterval(() => refresh().catch(error => addToastRef.current(error.message, 'error')), 10000);
    return () => clearInterval(timer);
  }, [refresh]);

  const myGuild = guilds.find(guild => guild.members?.some(member => member.username === user?.username));
  const myParty = myGuild && ['Leader', 'Officer'].includes(myGuild.members.find(member => member.username === user.username)?.role)
    ? { type: 'guild', id: myGuild.id }
    : null;
  const selectedWarDefenderKey = `${warForm.partyType}:${warForm.partyId}`;
  const selectedPeaceTreaties = treaties.filter(treaty => treaty.type === 'peace' && treaty.status === 'ACTIVE' &&
    treaty.parties.some(party => party.key === selectedWarDefenderKey) &&
    treaty.parties.some(party => party.key === (myParty ? `guild:${myParty.id}` : `player:${user?.username}`)));
  const forfeitAmount = selectedPeaceTreaties.reduce((sum, treaty) =>
    sum + Number(treaty.deposits?.[myParty ? `guild:${myParty.id}` : `player:${user?.username}`]?.amount || 0), 0);
  const busyAction = async action => {
    setBusy(true);
    try { await action(); await refresh(); await refreshWallet(); }
    catch (error) { addToast(error.message, 'error'); }
    finally { setBusy(false); }
  };
  const submitGuild = event => {
    event.preventDefault();
    busyAction(async () => {
      await request('/api/guilds', { method: 'POST', body: JSON.stringify(guildForm) });
      addToast(`Guild founded · ${foundingFee} NUM founding fee`, 'success');
    });
  };
  const submitTreaty = event => {
    event.preventDefault();
    const partyB = treatyForm.partyType === 'guild'
      ? { type: 'guild', id: treatyForm.partyId }
      : { type: 'player', id: treatyForm.partyId.replace(/^@/, '').trim().toLowerCase() };
    const target = treatyForm.type === 'joint_attack'
      ? (treatyForm.target.startsWith('guild:')
        ? { type: 'guild', id: treatyForm.target.slice(6) }
        : { type: 'player', id: treatyForm.target.trim().toLowerCase() })
      : null;
    busyAction(async () => {
      await request('/api/treaties', {
        method: 'POST',
        body: JSON.stringify({
          type: treatyForm.type, partyA: myParty, partyB,
          durationBlocks: Number(treatyForm.durationBlocks),
          proposerDeposit: Number(deposit), target,
          tribute: treatyForm.type === 'trade_tribute' ? {
            numAmount: Number(treatyForm.tributeNum),
            resource: treatyForm.tributeResource,
            resourceAmount: Number(treatyForm.tributeResourceAmount),
            sourcePlotId: treatyForm.sourcePlotId,
            destinationPlotId: treatyForm.destinationPlotId
          } : undefined
        })
      });
      addToast('Treaty proposed; collateral reserved pending the counterparty signature', 'success');
    });
  };
  const submitWar = event => {
    event.preventDefault();
    const defender = warForm.partyType === 'guild'
      ? { type: 'guild', id: warForm.partyId }
      : { type: 'player', id: warForm.partyId.replace(/^@/, '').trim().toLowerCase() };
    const matchingPeace = selectedPeaceTreaties.length > 0;
    const penalty = forfeitAmount;
    busyAction(async () => {
      await request('/api/wars', {
        method: 'POST',
        body: JSON.stringify({
          attacker: myParty, defender, breakTreaty: warForm.breakTreaty,
          confirmedForfeitNum: warForm.breakTreaty ? penalty : 0
        })
      });
      addToast('War declared', 'success');
    });
    if (matchingPeace && !warForm.breakTreaty) addToast(`Peace Treaty blocks this declaration. Breaking it forfeits ${penalty} NUM.`, 'error');
  };
  const contributeToTreasury = (guild, withdraw = false) => busyAction(async () => {
    const amount = Number(deposit);
    if (!(amount > 0)) throw new Error('Enter a positive contribution amount');
    const endpoint = `/api/guilds/${guild.id}/treasury/${withdraw ? 'withdraw' : 'deposit'}`;
    const result = await request(endpoint, {
      method: 'POST',
      body: JSON.stringify({ amount, asset: depositAsset })
    });
    addToast(result.pending
      ? `${amount} NUM contribution queued; it will be reflected after chain confirmation`
      : `${amount} ${depositAsset} ${withdraw ? 'withdrawn from' : 'contributed to'} the guild treasury`,
    result.pending ? 'info' : 'success');
  });
  const launchWarBattle = (war, armyId, targetPlotId) => busyAction(async () => {
    const result = await request(`/api/wars/${war.id}/battles`, {
      method: 'POST',
      body: JSON.stringify({ armyId, targetPlotId })
    });
    addToast(result.pending
      ? `Battle dispatch queued; ${Number(result.silverFineGrams || 0).toFixed(3)} silver payroll awaits confirmation`
      : 'Army is marching to the opposing war territory',
    result.pending ? 'info' : 'success');
  });

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm">
      <section className="max-h-[92vh] w-full max-w-4xl overflow-hidden rounded-2xl border border-slate-700 bg-[#111824] shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-700 px-5 py-4">
          <div className="flex items-center gap-3">
            <Shield className="h-5 w-5 text-amber-400" />
            <div><h2 className="font-bold text-white">Guilds & Diplomacy</h2><p className="text-xs text-slate-400">Treaties are anchored by their canonical hash on Numista.</p></div>
          </div>
          <button onClick={() => setActiveModal(null)} aria-label="Close diplomacy panel" className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white"><X className="h-4 w-4" /></button>
        </header>
        <nav className="flex gap-2 border-b border-slate-800 px-4 py-2">
          {[['guilds', Users, 'Guilds'], ['treaties', ScrollText, 'Treaties'], ['wars', Swords, 'War Room']].map(([key, Icon, label]) => (
            <button key={key} onClick={() => setTab(key)} className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold ${tab === key ? 'bg-amber-600/20 text-amber-200' : 'text-slate-400 hover:bg-slate-800'}`}><Icon className="h-4 w-4" />{label}</button>
          ))}
        </nav>

        <div className="max-h-[72vh] space-y-4 overflow-y-auto p-4 text-slate-200">
          {tab === 'guilds' && (
            <>
              {!myGuild && <form onSubmit={submitGuild} className={`${panelClass} grid gap-2 sm:grid-cols-2`}>
                <h3 className="sm:col-span-2 text-sm font-bold text-white">Found a Guild · {foundingFee} NUM</h3>
                <input className={inputClass} required minLength={3} maxLength={40} placeholder="Guild name" value={guildForm.name} onChange={event => setGuildForm({ ...guildForm, name: event.target.value })} />
                <input className={inputClass} required minLength={3} maxLength={5} pattern="[A-Za-z]{3,5}" placeholder="3–5 letter tag" value={guildForm.tag} onChange={event => setGuildForm({ ...guildForm, tag: event.target.value.toUpperCase() })} />
                <input className={inputClass} type="color" aria-label="Guild banner color" value={guildForm.color} onChange={event => setGuildForm({ ...guildForm, color: event.target.value })} />
                <input className={inputClass} maxLength={500} placeholder="Description" value={guildForm.description} onChange={event => setGuildForm({ ...guildForm, description: event.target.value })} />
                <button disabled={busy} className={`${buttonClass} sm:col-span-2`}>Create Guild</button>
              </form>}
              {myGuild && <div className={panelClass}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-bold text-white"><span style={{ color: myGuild.color }}>[{myGuild.tag}]</span> {myGuild.name} <span className="text-xs text-slate-400">· Treasury {Number(myGuild.power?.treasuryNum || 0).toFixed(3)} NUM · {Number(myGuild.power?.treasuryPegged?.sNUM || 0).toFixed(3)} sNUM · {Number(myGuild.power?.treasuryPegged?.gNUM || 0).toFixed(3)} gNUM · {myGuild.power?.plots || 0} plots · {myGuild.power?.troops || 0} troops</span></h3>
                  <button className={buttonClass} onClick={() => busyAction(() => request(`/api/guilds/${myGuild.id}/leave`, { method: 'POST' }))}>Leave Guild</button>
                </div>
                <p className="mb-3 text-xs text-slate-400">{myGuild.description || 'No description'} · {myGuild.power?.castles || 0} castles</p>
                <div className="mb-3 flex flex-wrap gap-2">
                  {myGuild.members?.map(member => <span key={member.username} className="rounded bg-slate-800 px-2 py-1 text-xs"><b className="text-amber-200">{member.role}</b> @{member.username}
                    {myGuild.members.find(item => item.username === user.username)?.role === 'Leader' && member.role !== 'Leader' && <span className="ml-2">
                      <button className="text-cyan-300" onClick={() => busyAction(() => request(`/api/guilds/${myGuild.id}/members/${member.username}/${member.role === 'Member' ? 'promote' : 'demote'}`, { method: 'POST' }))}>{member.role === 'Member' ? 'Promote' : 'Demote'}</button>
                      <button className="ml-2 text-rose-300" onClick={() => busyAction(() => request(`/api/guilds/${myGuild.id}/members/${member.username}/kick`, { method: 'POST' }))}>Kick</button>
                    </span>}
                  </span>)}
                </div>
                {myGuild.members.find(item => item.username === user.username)?.role !== 'Member' && <div className="flex flex-wrap gap-2">
                  <form className="flex gap-2" onSubmit={event => { event.preventDefault(); busyAction(async () => { await request(`/api/guilds/${myGuild.id}/invite`, { method: 'POST', body: JSON.stringify({ targetUsername: inviteName }) }); setInviteName(''); }); }}>
                    <input className={inputClass} placeholder="Player username" value={inviteName} onChange={event => setInviteName(event.target.value)} />
                    <button className={buttonClass}>Invite</button>
                  </form>
                  <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); contributeToTreasury(myGuild); }}>
                    <select className={inputClass} aria-label="War chest contribution asset" value={depositAsset} onChange={event => setDepositAsset(event.target.value)}><option value="NUM">NUM</option><option value="sNUM">sNUM</option><option value="gNUM">gNUM</option></select>
                    <input className={inputClass} type="number" min="0.001" step="0.001" value={deposit} onChange={event => setDeposit(event.target.value)} aria-label="War chest contribution amount" />
                    <button className={buttonClass}>Contribute to War Chest</button>
                    {['Leader', 'Officer'].includes(myGuild.members.find(item => item.username === user.username)?.role) &&
                      <button type="button" className={buttonClass} onClick={() => contributeToTreasury(myGuild, true)}>Withdraw</button>}
                  </form>
                </div>}
                <p className="mt-2 text-[11px] text-slate-500">NUM deposits and withdrawals settle on chain; sNUM / gNUM contributions and withdrawals update the pegged ledger immediately.</p>
                {myGuild.applications?.length > 0 && <div className="mt-3 flex flex-wrap gap-2">{myGuild.applications.map(name => <button key={name} className={buttonClass} onClick={() => busyAction(() => request(`/api/guilds/${myGuild.id}/members/${name}/approve`, { method: 'POST' }))}>Accept @{name}</button>)}</div>}
              </div>}
              {guilds.filter(guild => guild.id !== myGuild?.id).map(guild => <article key={guild.id} className={`${panelClass} flex flex-wrap items-center justify-between gap-3`}>
                <div><b style={{ color: guild.color }}>[{guild.tag}]</b> <b>{guild.name}</b><p className="text-xs text-slate-400">{guild.description || 'No description'} · {guild.members?.length || 0} members · {guild.power?.plots || 0} plots</p></div>
                {!guild.members?.some(member => member.username === user.username) && <button className={buttonClass} onClick={() => busyAction(() => request(`/api/guilds/${guild.id}/apply`, { method: 'POST' }))}>Apply to Join</button>}
              </article>)}
              <section className={panelClass}>
                <h3 className="mb-2 text-sm font-bold text-white">Realm Leaderboard</h3>
                <div className="space-y-1">{leaderboard.map((player, index) => <div key={player.username} className="flex items-center justify-between rounded bg-slate-900 px-2 py-1 text-xs">
                  <span><b className="mr-2 text-amber-300">#{index + 1}</b>{player.guild?.tag && <b style={{ color: player.guild.color }}>[{player.guild.tag}] </b>}@{player.username}</span>
                  <span className="text-slate-400">{player.plots} plots · {player.castles} castles · {player.troops} troops</span>
                </div>)}</div>
              </section>
            </>
          )}

          {tab === 'treaties' && <>
            <form onSubmit={submitTreaty} className={`${panelClass} grid gap-2 sm:grid-cols-2`}>
              <h3 className="sm:col-span-2 text-sm font-bold text-white">Propose Treaty</h3>
              <select className={inputClass} value={treatyForm.type} onChange={event => setTreatyForm({ ...treatyForm, type: event.target.value })}>
                <option value="peace">Peace Treaty (both collateral)</option><option value="joint_attack">Joint Attack Treaty</option><option value="trade_tribute">Trade / Tribute Treaty</option>
              </select>
              <select className={inputClass} value={treatyForm.partyType} onChange={event => setTreatyForm({ ...treatyForm, partyType: event.target.value, partyId: '' })}><option value="player">Counterparty player</option><option value="guild">Counterparty guild</option></select>
              {treatyForm.partyType === 'guild' ? (
                <select className={inputClass} required value={treatyForm.partyId} onChange={event => setTreatyForm({ ...treatyForm, partyId: event.target.value })}>
                  <option value="">Select guild…</option>
                  {guilds.filter(guild => guild.id !== myGuild?.id).map(guild => (
                    <option key={guild.id} value={guild.id}>[{guild.tag}] {guild.name}</option>
                  ))}
                </select>
              ) : (
                <input className={inputClass} required placeholder="Player username" value={treatyForm.partyId} onChange={event => setTreatyForm({ ...treatyForm, partyId: event.target.value })} />
              )}
              <input className={inputClass} required type="number" min="720" max="21600" step="1" value={treatyForm.durationBlocks} onChange={event => setTreatyForm({ ...treatyForm, durationBlocks: event.target.value })} aria-label="Treaty duration in blocks" />
              <input className={inputClass} required type="number" min="0.001" step="0.001" value={deposit} onChange={event => setDeposit(event.target.value)} aria-label="Your collateral in NUM" />
              {treatyForm.type === 'joint_attack' && <input className={inputClass} required placeholder="Target player or guild:<id>" value={treatyForm.target} onChange={event => setTreatyForm({ ...treatyForm, target: event.target.value })} />}
              {treatyForm.type === 'trade_tribute' && <>
                <input className={inputClass} type="number" min="0" step="0.001" value={treatyForm.tributeNum} onChange={event => setTreatyForm({ ...treatyForm, tributeNum: event.target.value })} aria-label="Scheduled NUM tribute" placeholder="NUM tribute (0 for none)" />
                <select className={inputClass} value={treatyForm.tributeResource} onChange={event => setTreatyForm({ ...treatyForm, tributeResource: event.target.value })}><option>wood</option><option>iron</option><option>tin</option><option>copper</option><option>silver</option><option>gold</option></select>
                <input className={inputClass} type="number" min="0" step="0.001" value={treatyForm.tributeResourceAmount} onChange={event => setTreatyForm({ ...treatyForm, tributeResourceAmount: event.target.value })} aria-label="Scheduled resource amount" placeholder="Resource amount (0 for none)" />
                <input className={inputClass} value={treatyForm.sourcePlotId} onChange={event => setTreatyForm({ ...treatyForm, sourcePlotId: event.target.value })} placeholder="Your resource source plot ID" />
                <input className={inputClass} value={treatyForm.destinationPlotId} onChange={event => setTreatyForm({ ...treatyForm, destinationPlotId: event.target.value })} placeholder="Counterparty destination plot ID" />
              </>}
              <button className={`${buttonClass} sm:col-span-2`} disabled={busy}>Propose & Lock Collateral</button>
            </form>
            {treaties.map(treaty => <article key={treaty.id} className={panelClass}>
              <div className="flex flex-wrap justify-between gap-2"><b className="text-white">{treaty.type.replaceAll('_', ' ').toUpperCase()} · {treaty.status}</b><span className="text-xs text-slate-400">Blocks {treaty.startBlockHeight}–{treaty.expiryBlockHeight}</span></div>
              <p className="mt-1 text-xs text-slate-400">Collateral: {Object.values(treaty.deposits || {}).map(depositItem => `${depositItem.amount} NUM`).join(' + ')} · Anchor {treaty.anchor?.status || 'awaiting counterparty'}</p>
              {treaty.type === 'trade_tribute' && <p className="mt-1 text-xs text-cyan-200">At expiry: {treaty.terms?.tribute?.numAmount || 0} NUM and {treaty.terms?.tribute?.resourceAmount || 0} {treaty.terms?.tribute?.resource || ''} are delivered to the counterparty.</p>}
              {treaty.canonicalHash && <code className="block break-all text-[10px] text-cyan-300">{treaty.canonicalHash}</code>}
              {treaty.status === 'PENDING_SIGNATURE' && <form className="mt-2 flex gap-2" onSubmit={event => { event.preventDefault(); busyAction(() => request(`/api/treaties/${treaty.id}/accept`, { method: 'POST', body: JSON.stringify({ collateralNum: Number(deposit) }) })); }}>
                <input className={inputClass} type="number" min="0.001" step="0.001" value={deposit} onChange={event => setDeposit(event.target.value)} aria-label="Counterparty collateral" />
                <button className={buttonClass}>Sign & Deposit</button>
              </form>}
              {treaty.type === 'joint_attack' && <p className="mt-2 text-xs text-slate-400">Actions are verified automatically from confirmed battles against the treaty target.</p>}
            </article>)}
          </>}

          {tab === 'wars' && <>
            <form onSubmit={submitWar} className={`${panelClass} grid gap-2 sm:grid-cols-2`}>
              <h3 className="sm:col-span-2 text-sm font-bold text-white">Declare War</h3>
              <select className={inputClass} value={warForm.partyType} onChange={event => setWarForm({ ...warForm, partyType: event.target.value, partyId: '' })}><option value="player">Enemy player</option><option value="guild">Enemy guild</option></select>
              {warForm.partyType === 'guild' ? (
                <select className={inputClass} required value={warForm.partyId} onChange={event => setWarForm({ ...warForm, partyId: event.target.value })}>
                  <option value="">Select enemy guild…</option>
                  {guilds.filter(guild => guild.id !== myGuild?.id).map(guild => (
                    <option key={guild.id} value={guild.id}>[{guild.tag}] {guild.name}</option>
                  ))}
                </select>
              ) : (
                <input className={inputClass} required placeholder="Player username" value={warForm.partyId} onChange={event => setWarForm({ ...warForm, partyId: event.target.value })} />
              )}
              {selectedPeaceTreaties.length > 0 && <label className="flex items-center gap-2 text-xs text-rose-200 sm:col-span-2"><input type="checkbox" checked={warForm.breakTreaty} onChange={event => setWarForm({ ...warForm, breakTreaty: event.target.checked })} />Break the active Peace Treaty and forfeit exactly {forfeitAmount.toFixed(3)} NUM collateral</label>}
              <button disabled={busy} className={`${buttonClass} sm:col-span-2`}>Declare War</button>
            </form>
            {wars.map(war => <WarRoomCard key={war.id} war={war} guilds={guilds} battles={warBattlesById[war.id] || []} armies={armies} plots={plots} username={user?.username} panelClass={panelClass} buttonClass={buttonClass}
              onLaunch={(armyId, targetPlotId) => launchWarBattle(war, armyId, targetPlotId)}
              onResolve={(resolution, reparations) => busyAction(async () => {
                const result = await request(`/api/wars/${war.id}/resolve`, {
                  method: 'POST', body: JSON.stringify({ resolution, reparations })
                });
                if (result.reparationJob) {
                  const payment = result.war?.resolution?.reparations;
                  addToast(`Surrender recorded. ${Number(payment?.amount || 0).toFixed(4)} ${payment?.asset || 'NUM'} reparations queued for chain confirmation.`, 'info');
                } else if (result.war?.resolution?.reparations) {
                  const payment = result.war.resolution.reparations;
                  addToast(`${payment.amount} ${payment.asset} reparations transferred to the victor`, 'success');
                } else {
                  addToast(resolution === 'surrender' ? 'Surrender recorded' : 'Peace agreed', 'success');
                }
              })} />)}
          </>}
        </div>
      </section>
    </div>
  );
}
