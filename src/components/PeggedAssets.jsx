import React from 'react';
import { Flame, Hammer } from 'lucide-react';
import { useGame } from '../context/GameContext';
import { conversionRate, formatPegged, peggedUnit } from '../utils/gpuMining';

const inputClass = 'w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-amber-500';
const buttonClass = 'rounded-lg border border-amber-700/60 bg-amber-600/20 px-3 py-2 text-xs font-bold text-amber-200 hover:bg-amber-600/30 disabled:opacity-50';

export async function authedJson(user, url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${user?.token || ''}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

export function BalanceChips({ numBalance, pegged, className = '' }) {
  return (
    <div className={`flex flex-wrap gap-2 font-mono text-xs ${className}`} aria-label="Wallet balances">
      <span className="rounded-lg border border-orange-500/40 bg-orange-950/30 px-2.5 py-1 text-orange-200">NUM {formatPegged(numBalance)}</span>
      <span className="rounded-lg border border-slate-400/40 bg-slate-800/60 px-2.5 py-1 text-slate-200">sNUM {formatPegged(pegged?.sNUM)}</span>
      <span className="rounded-lg border border-amber-400/40 bg-amber-950/30 px-2.5 py-1 text-amber-200">gNUM {formatPegged(pegged?.gNUM)}</span>
    </div>
  );
}

export function MeltButton({ coin, onDone }) {
  const { user, addToast } = useGame();
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const rate = conversionRate(coin);
  if (!coin.peggedAsset || coin.status !== 'owned') {
    return coin.status && coin.status !== 'owned' && coin.peggedAsset
      ? <span className="text-[10px] uppercase opacity-70">{coin.status.replaceAll('_', ' ')}</span>
      : null;
  }
  const melt = async () => {
    setBusy(true);
    try {
      const result = await authedJson(user, '/api/coins/melt-to-pegged', { method: 'POST', body: JSON.stringify({ serial: coin.serial }) });
      addToast(`Melt queued: ${formatPegged(result.amount)} ${result.asset} will be credited after chain confirmation`, 'success');
      setConfirming(false);
      await onDone?.();
    } catch (error) {
      addToast(error.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return confirming ? (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span>Melt 1 coin → <b>{formatPegged(rate.amount)} {rate.asset}</b>?</span>
      <button type="button" disabled={busy} onClick={melt} className={buttonClass}>{busy ? 'Melting…' : 'Confirm'}</button>
      <button type="button" disabled={busy} onClick={() => setConfirming(false)} className={buttonClass}>Cancel</button>
    </div>
  ) : (
    <button type="button" onClick={() => setConfirming(true)} className={`${buttonClass} flex items-center gap-1`}><Flame className="h-3 w-3" /> Melt → {formatPegged(rate.amount)} {rate.asset}</button>
  );
}

export function TreasuryVault({ balances, onChanged }) {
  const { user, addToast } = useGame();
  const [coins, setCoins] = React.useState([]);
  const [error, setError] = React.useState('');
  const [confirming, setConfirming] = React.useState(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      const data = await fetch('/api/mints?limit=500').then(response => response.json());
      setCoins((data.mints || []).flatMap(entry => entry.coins || [entry])
        .filter(coin => coin.status === 'locked' && coin.peggedAsset));
      setError('');
    } catch (err) { setError(err.message); }
  }, []);
  React.useEffect(() => { load(); }, [load]);

  const mint = async coin => {
    setBusy(true);
    try {
      const result = await authedJson(user, '/api/coins/mint-from-pegged', { method: 'POST', body: JSON.stringify({ serial: coin.serial }) });
      addToast(`Mint queued: ${formatPegged(result.amount)} ${result.asset} reserved for ${coin.name}`, 'success');
      setConfirming(null);
      await load();
      await onChanged?.();
    } catch (err) { addToast(err.message, 'error'); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-400">Locked Crown Coins held by the Crown Treasury. Spend your pegged balance at the coin's rarity rate to withdraw one.</p>
      {error && <p className="rounded-xl bg-rose-950/30 p-3 text-sm text-rose-300">{error}</p>}
      {!error && coins.length === 0 && <p className="py-10 text-center text-sm text-slate-400">The Crown Treasury has no locked coins to withdraw.</p>}
      {coins.map(coin => {
        const rate = conversionRate(coin);
        const short = (Number(balances?.[rate.asset]) || 0) < rate.amount;
        return (
          <article key={coin.serial} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-950/20 p-3 text-amber-100">
            <div><div className="text-sm font-bold">{coin.name} <span className="text-[10px] uppercase opacity-80">· {coin.rarity}</span></div><code className="text-[10px] opacity-70">{coin.serial}</code></div>
            {confirming === coin.serial ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span>Spend <b>{formatPegged(rate.amount)} {rate.asset}</b> for this coin?</span>
                <button type="button" disabled={busy || short} onClick={() => mint(coin)} className={buttonClass}>{busy ? 'Minting…' : 'Confirm'}</button>
                <button type="button" disabled={busy} onClick={() => setConfirming(null)} className={buttonClass}>Cancel</button>
              </div>
            ) : (
              <button type="button" disabled={short} onClick={() => setConfirming(coin.serial)} title={short ? `Need ${formatPegged(rate.amount)} ${rate.asset}` : ''} className={`${buttonClass} flex items-center gap-1`}><Hammer className="h-3 w-3" /> Mint ← {formatPegged(rate.amount)} {rate.asset}</button>
            )}
          </article>
        );
      })}
    </div>
  );
}

export function PeggedMarket({ balances, onChanged }) {
  const { user, addToast } = useGame();
  const [listings, setListings] = React.useState([]);
  const [form, setForm] = React.useState({ asset: 'sNUM', amount: '1', priceNum: '1' });
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      const data = await fetch('/api/coins/pegged-market').then(response => response.json());
      setListings(data.listings || []);
    } catch { setListings([]); }
  }, []);
  React.useEffect(() => { load(); const timer = setInterval(load, 10000); return () => clearInterval(timer); }, [load]);

  const act = async (action, success) => {
    setBusy(true);
    try { await action(); addToast(success, 'success'); await load(); await onChanged?.(); }
    catch (error) { addToast(error.message, 'error'); }
    finally { setBusy(false); }
  };
  const submit = event => {
    event.preventDefault();
    act(() => authedJson(user, '/api/coins/pegged-market', {
      method: 'POST',
      body: JSON.stringify({ asset: form.asset, amount: Number(form.amount), priceNum: Number(form.priceNum) })
    }), `Listed ${form.amount} ${form.asset} for ${form.priceNum} NUM`);
  };

  return (
    <div className="space-y-3">
      <form onSubmit={submit} className="grid gap-2 rounded-xl border border-slate-700 bg-slate-950 p-3 sm:grid-cols-4">
        <select aria-label="Pegged asset" className={inputClass} value={form.asset} onChange={event => setForm({ ...form, asset: event.target.value })}><option value="sNUM">sNUM (Silver)</option><option value="gNUM">gNUM (Gold)</option></select>
        <input aria-label="Amount to sell" className={inputClass} type="number" min="0.001" step="0.001" max={balances?.[form.asset] || undefined} value={form.amount} onChange={event => setForm({ ...form, amount: event.target.value })} />
        <input aria-label="Price in NUM" className={inputClass} type="number" min="0.001" step="0.001" value={form.priceNum} onChange={event => setForm({ ...form, priceNum: event.target.value })} />
        <button disabled={busy} className={buttonClass}>List for sale (NUM)</button>
      </form>
      {listings.length === 0 && <p className="py-6 text-center text-sm text-slate-400">No sNUM / gNUM listings.</p>}
      {listings.map(listing => (
        <article key={listing.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700 bg-slate-900 p-3 text-sm text-slate-200">
          <div><b>{formatPegged(listing.amount)} {peggedUnit(listing.asset)}</b> for <b>{formatPegged(listing.priceNum)} NUM</b><div className="text-xs text-slate-400">@{listing.seller} · {listing.status}</div></div>
          {listing.status === 'active' && (listing.seller === user?.username
            ? <button type="button" disabled={busy} className={buttonClass} onClick={() => act(() => authedJson(user, `/api/coins/pegged-market/${listing.id}/cancel`, { method: 'POST' }), 'Listing cancelled')}>Cancel listing</button>
            : <button type="button" disabled={busy} className={buttonClass} onClick={() => act(() => authedJson(user, `/api/coins/pegged-market/${listing.id}/buy`, { method: 'POST' }), 'Purchase submitted; pegged balance arrives after confirmation')}>Buy</button>)}
        </article>
      ))}
    </div>
  );
}
