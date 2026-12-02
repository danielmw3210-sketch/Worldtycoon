import React from 'react';
import { Cpu, Radio } from 'lucide-react';

const numistaDesktop = window.numistaDesktop;
const maxThreads = Math.min(16, Math.max(1, navigator.hardwareConcurrency || 4));

export default function DesktopNodeMinerBar() {
  const [status, setStatus] = React.useState(null);
  const [address, setAddress] = React.useState('');
  const [threads, setThreads] = React.useState(1);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  const refreshStatus = React.useCallback(async () => {
    try {
      const nextStatus = await numistaDesktop.getNodeStatus();
      setStatus(nextStatus);
      setError('');
    } catch (requestError) {
      setStatus(null);
      setError(requestError.message || 'Local node status is unavailable.');
    }
  }, []);

  React.useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const nextStatus = await numistaDesktop.getNodeStatus();
        if (active) {
          setStatus(nextStatus);
          setError('');
        }
      } catch (requestError) {
        if (active) {
          setStatus(null);
          setError(requestError.message || 'Local node status is unavailable.');
        }
      }
    };
    refresh();
    const interval = setInterval(refresh, 4000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  const miningAddressValid = /^S[1-9A-HJ-NP-Za-km-z]{49,119}$/.test(address.trim());
  const isMining = status?.isMining === true;

  const toggleMining = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (isMining) {
        await numistaDesktop.stopMining();
        setNotice('Solo mining stopped.');
      } else {
        await numistaDesktop.startMining(address.trim(), threads);
        setNotice('Solo mining started.');
      }
      await refreshStatus();
    } catch (requestError) {
      setError(requestError.message || 'Mining command failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="Desktop Node & Miner controls"
      className="relative z-30 border-b border-amber-900/30 bg-[#101722] px-4 py-3 shadow-lg shadow-black/20"
    >
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-3">
        <div className="flex min-w-[220px] flex-1 items-center gap-2 font-mono text-xs">
          <Radio className={`h-4 w-4 ${status?.online ? 'text-emerald-400' : 'text-amber-400'}`} />
          <span className="font-bold text-amber-300">Desktop Node &amp; Miner</span>
          <span className="text-slate-400">
            {status
              ? `Height ${status.height} / ${status.targetHeight}`
              : 'Connecting to local node…'}
          </span>
          <span className="text-slate-500">Peers: {status?.peers ?? '—'}</span>
          {status?.miningError && (
            <span className="text-amber-400" title={status.miningError}>Mining status unavailable</span>
          )}
        </div>

        <label className="flex min-w-[250px] flex-1 flex-col gap-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
          Reward address
          <input
            aria-label="Numista reward address"
            autoComplete="off"
            maxLength={120}
            onChange={event => setAddress(event.target.value)}
            placeholder="S..."
            spellCheck="false"
            value={address}
            className="rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs normal-case tracking-normal text-slate-100 placeholder:text-slate-600"
          />
        </label>

        <label className="flex min-w-[180px] flex-col gap-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
          <span className="flex items-center justify-between">
            <span className="flex items-center gap-1"><Cpu className="h-3 w-3" /> CPU threads</span>
            <span className="font-mono text-amber-300">{threads}</span>
          </span>
          <input
            aria-label="CPU mining threads"
            max={maxThreads}
            min="1"
            onChange={event => setThreads(Number(event.target.value))}
            type="range"
            value={threads}
            className="accent-amber-500"
          />
        </label>

        <button
          type="button"
          disabled={busy || (!isMining && (!status?.online || !miningAddressValid))}
          onClick={toggleMining}
          className={`rounded-lg border px-4 py-2 text-xs font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            isMining
              ? 'border-rose-700 bg-rose-950/60 text-rose-200 hover:bg-rose-900/70'
              : 'border-amber-500/60 bg-amber-500 text-slate-950 hover:bg-amber-400'
          }`}
        >
          {busy ? 'Working…' : isMining ? 'Stop Mining' : 'Start Mining'}
        </button>
        <p className="w-full text-[10px] text-slate-500">
          Solo mining uses CPU resources; battery-saving behavior remains enabled.
        </p>
      </div>

      {(error || notice) && (
        <p role={error ? 'alert' : 'status'} className={`mx-auto mt-2 max-w-[1600px] text-xs ${error ? 'text-rose-300' : 'text-emerald-300'}`}>
          {error || notice}
        </p>
      )}
    </section>
  );
}
