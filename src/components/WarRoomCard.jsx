import React from 'react';

export function partyLabel(party, guilds) {
  if (party?.type === 'guild') {
    const guild = guilds.find(item => item.id === party.id);
    return guild ? `[${guild.tag}] ${guild.name}` : `Guild ${party.id}`;
  }
  return `@${party?.id || 'unknown'}`;
}

function partyMembers(party, guilds) {
  return party?.type === 'guild'
    ? (guilds.find(item => item.id === party.id)?.members || []).map(member => member.username)
    : [party?.id];
}

const SCORE_FIELDS = [['battlesWon', 'Battles won'], ['plotsCaptured', 'Territory captured'], ['troopsDefeated', 'Troops defeated'], ['numPlundered', 'NUM plundered']];

export default function WarRoomCard({ war, guilds, battles, armies, plots, username, panelClass, buttonClass, onResolve, onLaunch }) {
  const [showLog, setShowLog] = React.useState(false);
  const [launching, setLaunching] = React.useState(false);
  const [surrendering, setSurrendering] = React.useState(false);
  const [armyId, setArmyId] = React.useState('');
  const [targetPlotId, setTargetPlotId] = React.useState('');
  const [reparationAsset, setReparationAsset] = React.useState('NUM');
  const [reparationAmount, setReparationAmount] = React.useState('');
  const log = battles || [];
  const winner = war.winner ? partyLabel({ type: war.winner.split(':')[0], id: war.winner.split(':').slice(1).join(':') }, guilds) : null;
  const partyKey = party => `${party?.type}:${party?.id}`;
  const cleanUser = String(username || '').replace(/^@/, '').toLowerCase();
  const guildForUser = guilds.find(guild => guild.members?.some(member => member.username === cleanUser));
  const guildParty = guildForUser ? { type: 'guild', id: guildForUser.id } : null;
  const playerParty = { type: 'player', id: cleanUser };
  const isSideMine = side => partyKey(side) === partyKey(playerParty) || (guildParty && partyKey(side) === partyKey(guildParty));
  const myParty = isSideMine(war.attacker) ? war.attacker : isSideMine(war.defender) ? war.defender : (guildParty || playerParty);
  const opposingParty = partyKey(myParty) === partyKey(war.attacker) ? war.defender : war.attacker;
  const myGuildRole = myParty.type === 'guild'
    ? guildForUser?.members?.find(member => member.username === cleanUser)?.role
    : null;
  const canResolve = myParty.type === 'player' || ['Leader', 'Officer'].includes(myGuildRole);
  const enemyMembers = partyMembers(opposingParty, guilds);
  const enemyPlots = (plots || []).filter(plot => {
    const owner = String(plot.controller || plot.castleOwner || plot.owner || '').replace(/^@/, '').toLowerCase();
    const controllingGuild = guilds.find(guild => guild.members?.some(member => member.username === owner));
    const ownerParty = controllingGuild ? `guild:${controllingGuild.id}` : `player:${owner}`;
    return plot.isClaimed && enemyMembers.includes(owner) && ownerParty === partyKey(opposingParty);
  });
  const idleArmies = (armies || []).filter(army => army.status === 'idle' && army.soldierIds?.length);
  const firstArmyId = idleArmies[0]?.id || '';
  const firstPlotId = enemyPlots[0]?.id || '';
  const hasSelectedArmy = idleArmies.some(army => army.id === armyId);
  const hasSelectedPlot = enemyPlots.some(plot => plot.id === targetPlotId);
  React.useEffect(() => {
    if (!hasSelectedArmy) setArmyId(firstArmyId);
    if (!hasSelectedPlot) setTargetPlotId(firstPlotId);
  }, [war.id, hasSelectedArmy, hasSelectedPlot, firstArmyId, firstPlotId]);
  const submitSurrender = () => {
    const amount = Number(reparationAmount) || 0;
    onResolve('surrender', amount > 0 ? { [reparationAsset]: amount } : {});
    setReparationAmount('');
  };
  return (
    <article className={panelClass}>
      <div className="flex flex-wrap justify-between gap-2">
        <b className="text-white">{partyLabel(war.attacker, guilds)} vs {partyLabel(war.defender, guilds)} · {war.status}</b>
        <span className="text-xs text-slate-400">Since block {war.declaredBlock}</span>
      </div>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {['attacker', 'defender'].map(side => (
          <div key={side} className="rounded-lg bg-slate-900 p-2 text-xs">
            <div className="mb-1 font-bold text-amber-200">{partyLabel(war[side], guilds)} <span className="font-normal text-slate-500">({side})</span></div>
            {SCORE_FIELDS.map(([key, label]) => <div key={key} className="flex justify-between text-slate-300"><span>{label}</span><span className="font-mono">{Number(war.score?.[side]?.[key] || 0).toLocaleString()}</span></div>)}
          </div>
        ))}
      </div>
      {war.resolution && (
        <p className="mt-2 rounded-lg bg-slate-900 p-2 text-xs text-emerald-200">
          {war.resolution.type === 'surrender' ? 'Surrender' : 'Peace'} by @{war.resolution.by} · {new Date(war.resolution.at).toLocaleString()}
          {winner && <> · Victor: <b>{winner}</b></>}
          {war.resolution.reparations
            ? <span className="block text-slate-300">Reparations: {war.resolution.reparations.amount} {war.resolution.reparations.asset} · {war.resolution.reparations.state}{war.resolution.reparations.failure ? ` — ${war.resolution.reparations.failure}` : ''}</span>
            : <span className="block text-slate-400">No reparations were included in the surrender.</span>}
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={buttonClass} onClick={() => setShowLog(value => !value)}>{showLog ? 'Hide' : 'Show'} battle log ({log.length})</button>
        {war.status === 'ACTIVE' && <>
          <button type="button" className={buttonClass} onClick={() => setLaunching(value => !value)}>{launching ? 'Close Battle Launch' : 'Launch Battle'}</button>
          {canResolve && <>
            <button type="button" className={buttonClass} onClick={() => onResolve('peace')}>Sue for Peace</button>
            <button type="button" className={buttonClass} onClick={() => setSurrendering(value => !value)}>{surrendering ? 'Close Surrender' : 'Surrender…'}</button>
          </>}
        </>}
      </div>
      {war.status === 'ACTIVE' && launching && (
        <form className="mt-3 grid gap-2 rounded-lg bg-slate-900 p-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={event => {
          event.preventDefault();
          onLaunch(armyId, targetPlotId);
        }}>
          <label className="text-xs text-slate-400">Army
            <select className="mt-1 w-full rounded-lg bg-slate-950 p-2 text-white" value={armyId} onChange={event => setArmyId(event.target.value)} required>
              {idleArmies.map(army => <option key={army.id} value={army.id}>{army.name} · {army.soldierIds.length} soldiers</option>)}
            </select>
          </label>
          <label className="text-xs text-slate-400">Opposing territory
            <select className="mt-1 w-full rounded-lg bg-slate-950 p-2 text-white" value={targetPlotId} onChange={event => setTargetPlotId(event.target.value)} required>
              {enemyPlots.map(plot => <option key={plot.id} value={plot.id}>{plot.label || plot.id} · {plot.name || ''}</option>)}
            </select>
          </label>
          <button type="submit" disabled={!armyId || !targetPlotId} className={`${buttonClass} self-end`}>Dispatch Army</button>
          {(!idleArmies.length || !enemyPlots.length) && <p className="text-xs text-amber-200 sm:col-span-3">{!idleArmies.length ? 'No idle army with soldiers is available.' : 'No claimed plot controlled by the opposing party is available.'}</p>}
        </form>
      )}
      {war.status === 'ACTIVE' && surrendering && (
        <form className="mt-3 grid gap-2 rounded-lg border border-rose-900/50 bg-rose-950/20 p-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={event => {
          event.preventDefault();
          submitSurrender();
          setSurrendering(false);
        }}>
          <label className="text-xs text-slate-400">Optional reparations asset
            <select className="mt-1 w-full rounded-lg bg-slate-950 p-2 text-white" value={reparationAsset} onChange={event => setReparationAsset(event.target.value)}>
              <option value="NUM">NUM</option><option value="sNUM">sNUM</option><option value="gNUM">gNUM</option>
            </select>
          </label>
          <label className="text-xs text-slate-400">Amount (zero = none)
            <input className="mt-1 w-full rounded-lg bg-slate-950 p-2 text-white" type="number" min="0" step={reparationAsset === 'NUM' ? '0.000001' : '0.001'} value={reparationAmount} onChange={event => setReparationAmount(event.target.value)} />
          </label>
          <button type="submit" className={`${buttonClass} self-end`}>{Number(reparationAmount) > 0 ? 'Surrender & Pay Reparations' : 'Surrender'}</button>
          <button type="button" className={`${buttonClass} self-end`} onClick={() => setSurrendering(false)}>Cancel</button>
          <p className="text-[11px] text-slate-500 sm:col-span-3">
            On surrender, payment comes from {myParty.type === 'guild' ? `${guildForUser?.name || 'your guild'}'s treasury` : 'your player balance'} and goes to {partyLabel(opposingParty, guilds)}.
            NUM settles after chain confirmation; sNUM / gNUM move immediately. Only one asset can be paid per surrender.
          </p>
        </form>
      )}
      {showLog && (
        <div className="mt-2 space-y-1">
          {log.length === 0 && <p className="text-xs text-slate-500">No confirmed battles between these parties yet.</p>}
          {log.map(battle => (
            <div key={battle.battleId || battle.assetId} className="rounded bg-slate-900 px-2 py-1 text-xs text-slate-300">
              @{battle.attacker} → @{battle.defender} at {battle.plotId} · <b className={battle.captured ? 'text-rose-300' : 'text-emerald-300'}>{battle.captured ? 'Territory captured' : 'Held'}</b>
              {battle.at && <span className="text-slate-500"> · {new Date(battle.at).toLocaleString()}</span>}
              {battle.txHash && <code className="block truncate text-[10px] text-cyan-300">{battle.txHash}</code>}
            </div>
          ))}
        </div>
      )}
    </article>
  );
}
