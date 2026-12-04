import React from 'react';
import { Cpu, Pickaxe, Wallet } from 'lucide-react';
import { isPrimaryMiningAddress } from '../desktopMiningAddress.js';
import GpuMiningPanel from './GpuMiningPanel.jsx';

const MAX_THREADS = Math.max(1, Math.min(64, navigator.hardwareConcurrency || 4));

export default function DesktopMiningPanel({ active, walletAddress, onOpenWallet }) {
  const [status, setStatus] = React.useState(null);
  const [address, setAddress] = React.useState('');
  const [threads, setThreads] = React.useState(1);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState('');
  const [minerTab, setMinerTab] = React.useState('cpu');

  const refresh = React.useCallback(async () => {
    try {
      setStatus(await window.numistaDesktop.getNodeStatus());
    } catch (requestError) {
      setError(requestError.message || 'Could not load mining status.');
    }
  }, []);

  React.useEffect(() => {
    if (!active) return undefined;
    refresh();
    const timer = setInterval(refresh, 2500);
    return () => clearInterval(timer);
  }, [active, refresh]);

  React.useEffect(() => {
    if (isPrimaryMiningAddress(walletAddress)) setAddress(walletAddress);
  }, [walletAddress]);

  const isMining = status?.isMining === true;
  const validAddress = isPrimaryMiningAddress(address);
  const isDepositAddress = /^[uU]/.test(address.trim());
  const targetHeight = Number(status?.targetHeight) || Number(status?.height) || 0;
  const height = Number(status?.height) || 0;
  const isSynced = status?.online === true && height >= targetHeight;
  const unavailableReason = !status
    ? 'Checking local node status…'
    : !status.online
      ? status.state === 'starting'
        ? 'Wait for the local node to start before mining.'
        : 'Start the local node before mining.'
      : !isSynced
        ? `Wait for the local node to sync (${height.toLocaleString()} of ${targetHeight.toLocaleString()} blocks).`
        : '';
  const toggleMining = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (isMining) {
        await window.numistaDesktop.stopMining();
        setMessage('Solo mining stopped.');
      } else {
        await window.numistaDesktop.startMining(address.trim(), threads);
        setMessage('Solo mining started. It will continue while you switch tabs.');
      }
      await refresh();
    } catch (requestError) {
      setError(requestError.message || 'Mining command failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-[calc(100vh-60px)] bg-[#0b0e14] p-4 text-slate-100 md:p-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <nav className="flex gap-2" aria-label="Miner type">
          {[['cpu', 'CPU Miner (RandomX)'], ['gpu', 'GPU Mining (sNUM / gNUM)']].map(([id, label]) => (
            <button key={id} type="button" onClick={() => setMinerTab(id)} className={`rounded-lg px-4 py-2 text-sm font-bold ${minerTab === id ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}>{label}</button>
          ))}
        </nav>
        {minerTab === 'gpu' && <GpuMiningPanel active={active} />}
        <div className={minerTab === 'cpu' ? 'space-y-6' : 'hidden'}>
        <header>
          <div className="flex items-center gap-2 text-amber-300"><Pickaxe className="h-5 w-5" /><span className="text-xs font-bold uppercase tracking-[0.2em]">RandomX · Numista Mainnet</span></div>
          <h1 className="mt-2 text-3xl font-black text-white">Solo mining</h1>
          <p className="mt-1 text-sm text-slate-400">Mining uses the local node and continues when you switch tabs. Start and sync the node first.</p>
        </header>

        {error && <p role="alert" className="rounded-lg border border-rose-900 bg-rose-950/50 p-3 text-sm text-rose-200">{error}</p>}
        {status?.miningError && <p role="alert" className="rounded-lg border border-amber-900 bg-amber-950/50 p-3 text-sm text-amber-200">Mining status unavailable: {status.miningError}</p>}
        {message && <p role="status" className="rounded-lg border border-emerald-900 bg-emerald-950/50 p-3 text-sm text-emerald-200">{message}</p>}

        <section className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-4"><div className="text-xs uppercase tracking-widest text-slate-500">Miner status</div><div className={`mt-2 text-xl font-bold ${isMining ? 'text-emerald-300' : 'text-slate-300'}`}>{isMining ? 'Mining' : 'Stopped'}</div></div>
          <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-4"><div className="text-xs uppercase tracking-widest text-slate-500">Hash rate</div><div className="mt-2 font-mono text-xl font-bold text-amber-300">{Number(status?.hashrate || 0).toLocaleString()} H/s</div></div>
          <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-4"><div className="text-xs uppercase tracking-widest text-slate-500">Active threads</div><div className="mt-2 font-mono text-xl font-bold text-white">{Number(status?.miningThreads || 0)}</div></div>
          <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-4"><div className="text-xs uppercase tracking-widest text-slate-500">Blocks found</div><div className="mt-2 font-mono text-xl font-bold text-white">{Number(status?.blocksFound || 0).toLocaleString()}</div></div>
        </section>

        <section className="space-y-5 rounded-xl border border-slate-700 bg-slate-900/70 p-5">
          <label className="block space-y-2 text-sm font-semibold text-slate-200">
            Solo-mining primary address (S...)
            <input value={address} onChange={event => setAddress(event.target.value)} maxLength={120} autoComplete="off" spellCheck="false" placeholder="S..." className="w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-3 font-mono text-sm text-white outline-none focus:border-amber-400" />
          </label>
          <button type="button" disabled={!walletAddress} onClick={() => { setAddress(walletAddress || ''); setError(''); }} className="flex items-center gap-2 rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-sm font-semibold text-slate-200 disabled:opacity-40">
            <Wallet className="h-4 w-4" /> Use My Wallet
          </button>
          {!walletAddress && <p className="text-xs text-slate-500">Open a local wallet in the Wallet tab first to use its receive address.</p>}
          {!walletAddress && onOpenWallet && <button type="button" onClick={onOpenWallet} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-bold text-white">Create & Link Mining Wallet (S...)</button>}
          {isDepositAddress
            ? <p role="alert" className="text-sm text-amber-200">Game deposit addresses start with U and cannot receive solo-mining rewards. Use your S... local primary wallet address.</p>
            : address.trim() && !validAddress
              ? <p role="alert" className="text-sm text-amber-200">Enter a valid Numista solo-mining primary address starting with S.</p>
              : null}

          <label className="block space-y-2 text-sm font-semibold text-slate-200">
            <span className="flex items-center justify-between"><span className="flex items-center gap-2"><Cpu className="h-4 w-4" /> CPU threads</span><span className="font-mono text-amber-300">{threads}</span></span>
            <input type="range" min="1" max={MAX_THREADS} value={threads} onChange={event => setThreads(Number(event.target.value))} className="w-full accent-amber-400" />
            <span className="block text-xs font-normal text-slate-500">Maximum {MAX_THREADS} threads detected. More threads increase CPU load and heat.</span>
          </label>

          <button type="button" disabled={busy || (!isMining && (!isSynced || !validAddress))} onClick={toggleMining} className={`w-full rounded-lg px-4 py-3 font-bold transition disabled:cursor-not-allowed disabled:opacity-50 ${isMining ? 'bg-rose-700 text-white hover:bg-rose-600' : 'bg-amber-400 text-slate-950 hover:bg-amber-300'}`}>
            {busy ? 'Working…' : isMining ? 'Stop Mining' : 'Start RandomX Mining'}
          </button>
          {!isMining && !isSynced && <p role="status" className="text-sm text-amber-200">{unavailableReason}</p>}
        </section>
        </div>
      </div>
    </main>
  );
}
