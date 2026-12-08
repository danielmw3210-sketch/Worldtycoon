import React, { useEffect, useMemo, useState } from 'react';
import { Hammer, X, Coins, Pickaxe } from 'lucide-react';
import { useGame } from '../context/GameContext';
import GameSprite from './GameSprite';
import { buildingSprite, metalAssetSprite, resourceIcon } from './sprites';

const METALS = ['silver', 'gold'];
const RESOURCE_ORDER = ['wood', 'iron', 'tin', 'copper', 'silver', 'gold'];
const FORM_LABELS = { coin: 'Coin', bar: 'Bar' };
const STORAGE_PER_LODGE_LEVEL = 250;

function hourlyRate(plot, resource) {
  const lodge = Math.max(1, Number(plot?.building?.level) || 1);
  const base = resource === 'wood' ? 5 : 0;
  return base + (plot?.structures || [])
    .filter(structure => structure.resource === resource)
    .reduce((sum, structure) => sum + Number(structure.outputPerHour || 0) * Math.max(1, Number(structure.level) || 1) * lodge, 0);
}

export default function ResourceManagementModal() {
  const {
    selectedPlot,
    setSelectedPlot,
    plots,
    user,
    setActiveModal,
    addToast,
    refreshPlots,
    watchJob
  } = useGame();
  const [metal, setMetal] = useState('silver');
  const [resource, setResource] = useState('wood');
  const [mintMode, setMintMode] = useState('resource');
  const [form, setForm] = useState('coin');
  const [weightGrams, setWeightGrams] = useState('1');
  const [purity, setPurity] = useState('0.999');
  const [activeJob, setActiveJob] = useState(null);
  const [minting, setMinting] = useState(false);

  const ownedPlots = useMemo(
    () => (plots || []).filter(item => item.isClaimed && item.owner?.replace(/^@/, '').toLowerCase() === user?.username?.toLowerCase()),
    [plots, user?.username]
  );
  const ownedSettlements = useMemo(
    () => ownedPlots.filter(item => item.building?.type === 'peasant_lodge'),
    [ownedPlots]
  );
  const plot = useMemo(
    () => (plots || []).find(item => item.id === selectedPlot?.id) || selectedPlot || ownedSettlements[0] || ownedPlots[0] || null,
    [plots, selectedPlot, ownedSettlements, ownedPlots]
  );
  const isOwner = !!user?.username && plot?.owner?.replace(/^@/, '').toLowerCase() === user.username.toLowerCase();
  const stockpile = plot?.stockpile || {};
  const metalStock = Number(stockpile[metal]) || 0;
  const resourceStock = Number(stockpile[resource]) || 0;
  const hasMint = (plot?.structures || []).some(structure => structure.type === 'resource_mint');
  const fineGrams = (Number(weightGrams) || 0) * (Number(purity) || 0);
  const stockEntries = [
    ...RESOURCE_ORDER.filter(key => key in stockpile).map(key => [key, stockpile[key]]),
    ...Object.entries(stockpile).filter(([key]) => !RESOURCE_ORDER.includes(key))
  ];

  useEffect(() => {
    setActiveJob(null);
    if (!plot?.id) return undefined;
    let active = true;
    const checkJob = async () => {
      try {
        const response = await fetch(`/api/plots/${encodeURIComponent(plot.id)}/job`, {
          headers: { Authorization: `Bearer ${user?.token || ''}` }
        });
        if (!response.ok) return;
        const { job } = await response.json();
        if (active) setActiveJob(job && ['queued', 'confirming', 'reverting'].includes(job.status) ? job : null);
      } catch (error) {
        console.error('Failed to check plot transaction:', error);
      }
    };
    checkJob();
    const timer = setInterval(checkJob, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [plot?.id, user?.token]);

  const handleMint = async (event) => {
    event.preventDefault();
    if (!plot?.id || !isOwner) return;
    setMinting(true);
    try {
      const response = await fetch(`/api/plots/${encodeURIComponent(plot.id)}/${mintMode === 'resource' ? 'resource-mint' : 'metal-mint'}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${user?.token || ''}`
        },
        body: JSON.stringify(mintMode === 'resource' ? {
          resource, amount: Number(weightGrams)
        } : {
          metal,
          form,
          weightGrams: Number(weightGrams),
          purity: Number(purity)
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not mint asset');

      setActiveJob(data.job);
      addToast(mintMode === 'resource' ? `${data.amount} ${resource} queued for minting` : `${data.fineWeightGrams} fine grams queued for owner-issued ${metal} ${form}`, 'success');
      await refreshPlots();
      watchJob(data.job?.id).then(async job => {
        await refreshPlots();
        if (job?.status === 'confirmed') {
          addToast('Asset minted to your blockchain account', 'success');
        }
      });
    } catch (error) {
      addToast(error.message || 'Could not mint asset', 'error');
    } finally {
      setMinting(false);
    }
  };

  if (!plot) {
    return (
      <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 game-modal-backdrop">
        <section className="game-modal-panel w-full max-w-md rounded-2xl text-white">
          <header className="game-modal-header flex items-center justify-between p-5">
            <div className="flex items-center gap-3">
              <GameSprite sprite={resourceIcon('mint_press')} className="game-art--small" />
              <h2 className="font-black text-base">Resources & Minting</h2>
            </div>
            <button className="game-modal-close" onClick={() => setActiveModal(null)} aria-label="Close resource modal">
              <X />
            </button>
          </header>
          <div className="p-5 space-y-3 text-sm text-slate-300">
            <p>You have not claimed a settlement plot yet. Claim a Peasant Lodge plot on the UK map, build a <b>Resource Mint</b>, and gather resources to mint fungible resource assets or silver/gold coins and bars.</p>
            <button type="button" onClick={() => setActiveModal(null)} className="w-full py-2.5 rounded-lg bg-amber-700 hover:bg-amber-600 text-xs font-bold text-white">
              Return to Map
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 game-modal-backdrop">
      <section className="game-modal-panel w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl text-white">
        <header className="game-modal-header flex items-center justify-between p-5 gap-3">
          <div className="flex items-center gap-4 min-w-0">
            <GameSprite sprite={resourceIcon('mint_press')} className="game-art--large" />
            <div className="min-w-0">
              <div className="text-[10px] font-mono uppercase tracking-widest text-amber-300">Plot Resources & Mint</div>
              <h2 className="font-black text-lg leading-tight truncate">{plot.name}</h2>
              <p className="text-xs text-slate-400">{plot.label || plot.id}{plot.rarityName ? ` · ${plot.rarityName}` : ''}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {ownedPlots.length > 1 && (
              <select
                aria-label="Select settlement plot"
                value={plot.id}
                onChange={event => {
                  const next = ownedPlots.find(item => item.id === event.target.value);
                  if (next) setSelectedPlot(next);
                }}
                className="max-w-[180px] rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
              >
                {ownedPlots.map(item => (
                  <option key={item.id} value={item.id}>{item.label || item.id} · {item.name}</option>
                ))}
              </select>
            )}
            <button className="game-modal-close" onClick={() => setActiveModal(selectedPlot ? 'plot_details' : null)} aria-label="Close resource modal">
              <X />
            </button>
          </div>
        </header>

        <main className="p-5 space-y-5">
          <section className="p-4 rounded-xl bg-slate-900 border border-slate-800">
            <h3 className="font-bold flex items-center gap-2"><Hammer size={16} />Stored resources</h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-3">
              {stockEntries.map(([stockResource, amount]) => {
                const selectable = RESOURCE_ORDER.includes(stockResource);
                const selected = mintMode === 'resource' ? stockResource === resource : stockResource === metal;
                const empty = !(Number(amount) > 0);
                const Card = selectable ? 'button' : 'div';
                return (
                  <Card
                    key={stockResource}
                    type={selectable ? 'button' : undefined}
                    onClick={selectable ? () => { setResource(stockResource); setMintMode('resource'); } : undefined}
                    className={`game-modal-card p-3 rounded-xl flex items-center gap-3 min-w-0 text-left transition ${selected ? 'ring-2 ring-amber-400' : ''} ${empty ? 'opacity-60' : ''} ${selectable ? 'hover:brightness-125 cursor-pointer' : ''}`}
                  >
                    <GameSprite sprite={resourceIcon(stockResource)} className="game-art--small" />
                    <div className="min-w-0">
                      <div className="text-[10px] uppercase tracking-wide text-slate-400">{stockResource}</div>
                      <div className="font-mono font-bold text-emerald-200">{Number(amount || 0).toFixed(3)}<span className="text-[9px] text-slate-400 font-normal"> / {STORAGE_PER_LODGE_LEVEL * Math.max(1, Number(plot.building?.level) || 1)}</span></div>
                      {hourlyRate(plot, stockResource) > 0 ? <div className="text-[9px] text-emerald-300/80">+{hourlyRate(plot, stockResource).toFixed(1)}/h</div> : null}
                      {selectable ? <div className="text-[9px] text-amber-300/80">{selected ? 'selected for minting' : 'tap to mint'}</div> : null}
                    </div>
                  </Card>
                );
              })}
            </div>
            <div className="mt-3 grid sm:grid-cols-2 gap-2">
              {(plot.structures || []).map((structure, index) => (
                <div key={`${structure.type}-${index}`} className="game-modal-card rounded-lg p-2 flex items-center gap-2 text-xs text-slate-300">
                  <GameSprite sprite={buildingSprite(structure)} className="game-art--small" />
                  <span>{structure.name}
                  {structure.resource && (
                    <span className="block text-emerald-300">renewable production · {structure.outputPerHour * (structure.level || 1) * (plot.building?.level || 1)}/h</span>
                  )}</span>
                </div>
              ))}
            </div>
            <p className="mt-3 text-[10px] text-slate-400">Every claimed plot also produces 5 wood/hour for free.</p>
          </section>

          <form onSubmit={handleMint} className="p-4 rounded-xl bg-amber-950/20 border border-amber-700/40 space-y-3">
            <div className="flex items-center gap-3 text-amber-200 font-bold">
              <GameSprite sprite={resourceIcon('anvil')} className="game-art--small" />
              <span className="flex items-center gap-2"><Coins size={16} />Issue asset to blockchain</span>
            </div>
            <p className="text-xs text-slate-300">
              A Resource Mint is required. Mint any stored resource as fungible units, or issue silver and gold as coins or bars. Stock is reserved while the chain confirms.
            </p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setMintMode('resource')} className={`px-3 py-2 rounded border ${mintMode === 'resource' ? 'border-amber-400' : 'border-slate-700'}`}>Resource units</button>
              <button type="button" onClick={() => setMintMode('metal')} className={`px-3 py-2 rounded border ${mintMode === 'metal' ? 'border-amber-400' : 'border-slate-700'}`}>Silver/gold coins and bars</button>
            </div>
            {mintMode === 'resource' ? (
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs text-slate-400">Resource
                  <select value={resource} onChange={event => setResource(event.target.value)} className="mt-1 w-full p-2 rounded bg-slate-950 border border-slate-700 text-white">
                    {RESOURCE_ORDER.map(value => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
                <label className="text-xs text-slate-400">Amount (available: {resourceStock.toFixed(3)})
                  <input type="number" min="0.001" max={Math.min(resourceStock, 1000)} step="0.001" required value={weightGrams} onChange={event => setWeightGrams(event.target.value)} className="mt-1 w-full p-2 rounded bg-slate-950 border border-slate-700 text-white" />
                  <span className="mt-1 flex items-center justify-end gap-1 text-[10px]">
                    {[0.25, 0.5, 1].map(fraction => (
                      <button key={fraction} type="button" disabled={resourceStock <= 0} onClick={() => setWeightGrams((Math.floor(Math.min(resourceStock, 1000) * fraction * 1000) / 1000).toString())} className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-40">{fraction === 1 ? 'Max' : `${fraction * 100}%`}</button>
                    ))}
                  </span>
                </label>
              </div>
            ) : <>
            <div className="flex items-center gap-4 rounded-xl bg-black/30 border border-amber-700/30 p-3">
              <GameSprite sprite={metalAssetSprite(metal, form)} className="game-art--large" />
              <div className="min-w-0">
                <div className="text-[10px] uppercase tracking-widest text-amber-300">Asset preview</div>
                <div className="font-black text-white capitalize">{metal} {form}</div>
                <div className="text-xs text-slate-300">{(Number(weightGrams) || 0).toFixed(3)}g at {(Number(purity) || 0).toFixed(4)} purity</div>
                <div className="font-mono font-bold text-emerald-300">{fineGrams.toFixed(3)} fine grams</div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="text-xs text-slate-400">
                Metal
                <div className="mt-1 grid grid-cols-2 gap-2">
                  {METALS.map(value => (
                    <button key={value} type="button" onClick={() => setMetal(value)} className={`flex items-center gap-2 p-2 rounded-lg border text-white capitalize ${metal === value ? 'border-amber-400 bg-amber-900/40' : 'border-slate-700 bg-slate-950'}`}>
                      <GameSprite sprite={resourceIcon(value)} className="game-art--tiny" />{value}
                    </button>
                  ))}
                </div>
              </div>
              <div className="text-xs text-slate-400">
                Output
                <div className="mt-1 grid grid-cols-2 gap-2">
                  {Object.entries(FORM_LABELS).map(([value, label]) => (
                    <button key={value} type="button" onClick={() => setForm(value)} className={`flex items-center gap-2 p-2 rounded-lg border text-white ${form === value ? 'border-amber-400 bg-amber-900/40' : 'border-slate-700 bg-slate-950'}`}>
                      <GameSprite sprite={metalAssetSprite(metal, value)} className="game-art--tiny" />{label}
                    </button>
                  ))}
                </div>
              </div>
              <label className="text-xs text-slate-400">
                Weight (grams)
                <input type="number" min="0.001" max={Math.min(metalStock, 1000)} step="0.001" required value={weightGrams} onChange={event => setWeightGrams(event.target.value)} className="mt-1 w-full p-2 rounded bg-slate-950 border border-slate-700 text-white" />
                <span className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                  <span>Available: {metalStock.toFixed(3)}g</span>
                  <span className="flex gap-1">
                    {[0.25, 0.5, 1].map(fraction => (
                      <button key={fraction} type="button" disabled={metalStock <= 0} onClick={() => setWeightGrams((Math.floor(Math.min(metalStock, 1000) * fraction * 1000) / 1000).toString())} className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-40">{fraction === 1 ? 'Max' : `${fraction * 100}%`}</button>
                    ))}
                  </span>
                </span>
              </label>
              <label className="text-xs text-slate-400">
                Purity
                <input type="number" min="0.5" max="0.9999" step="0.0001" required value={purity} onChange={event => setPurity(event.target.value)} className="mt-1 w-full p-2 rounded bg-slate-950 border border-slate-700 text-white" />
              </label>
            </div>
            </>}
            <button type="submit" disabled={!isOwner || !hasMint || minting || !!activeJob || !(Number(weightGrams) > 0) || Number(weightGrams) > Math.min(mintMode === 'resource' ? resourceStock : metalStock, 1000)} className="w-full py-2.5 rounded-lg bg-amber-700 hover:bg-amber-600 disabled:opacity-40 font-bold text-sm">
              {activeJob ? `Waiting for ${activeJob.requiredConfirmations} confirmations…` : minting ? 'Submitting…' : mintMode === 'resource' ? `Mint ${resource} resource` : `Mint ${metal} ${form} asset`}
            </button>
            {!isOwner && <p className="text-xs text-rose-300">Only the owner can issue assets from this plot.</p>}
            {!hasMint && <p className="text-xs text-amber-300">Build a Resource Mint on this settlement to issue assets.</p>}
            {activeJob && <p className="text-[10px] text-slate-400">Transaction {activeJob.status}. Reserved stock returns to the plot if the chain rejects the mint.</p>}
          </form>

          {ownedPlots.length > 1 && (
            <p className="text-[10px] text-slate-500">
              Your other resource plots: {ownedPlots.filter(item => item.id !== plot.id).map(item => item.label || item.name).join(', ')}.
              Resources remain in their originating plot stockpiles.
            </p>
          )}
        </main>
      </section>
    </div>
  );
}
