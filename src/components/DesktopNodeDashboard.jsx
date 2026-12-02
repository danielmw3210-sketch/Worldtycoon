import React from 'react';
import { Activity, CircleStop, Play, RotateCw, Server } from 'lucide-react';

const SEED_PEER = '79.72.95.24:48080';

function Metric({ label, value, detail }) {
  return (
    <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-4">
      <div className="text-[10px] font-bold uppercase tracking-widest text-slate-500">{label}</div>
      <div className="mt-2 font-mono text-xl font-bold text-white">{value}</div>
      {detail && <div className="mt-1 text-xs text-slate-500">{detail}</div>}
    </div>
  );
}

export default function DesktopNodeDashboard({ active }) {
  const [status, setStatus] = React.useState(null);
  const [busy, setBusy] = React.useState('');
  const [error, setError] = React.useState('');
  const logRef = React.useRef(null);

  const refresh = React.useCallback(async () => {
    try {
      const next = await window.numistaDesktop.getNodeStatus();
      setStatus(next);
      setError(next.error || '');
    } catch (requestError) {
      setError(requestError.message || 'Could not read local node status.');
    }
  }, []);

  React.useEffect(() => {
    if (!active) return undefined;
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [active, refresh]);

  React.useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [status?.logs]);

  const runAction = async (action, label) => {
    setBusy(label);
    setError('');
    try {
      await window.numistaDesktop[action]();
      await refresh();
    } catch (requestError) {
      setError(requestError.message || `${label} failed.`);
    } finally {
      setBusy('');
    }
  };

  const targetHeight = Number(status?.targetHeight) || Number(status?.height) || 0;
  const height = Number(status?.height) || 0;
  const progress = targetHeight > 0 ? Math.min(100, (height / targetHeight) * 100) : 0;
  const logs = status?.logs || [];

  return (
    <main className="min-h-[calc(100vh-60px)] bg-[#0b0e14] p-4 text-slate-100 md:p-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-cyan-300"><Server className="h-5 w-5" /><span className="text-xs font-bold uppercase tracking-[0.2em]">Numista Mainnet</span></div>
            <h1 className="mt-2 text-3xl font-black text-white">Node dashboard</h1>
            <p className="mt-1 text-sm text-slate-400">Start the local node only when you want to sync or use local chain tools.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={Boolean(busy) || ['starting', 'running', 'stopping', 'error'].includes(status?.state)} onClick={() => runAction('startNode', 'start')} className="flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
              <Play className="h-4 w-4" /> Start Node
            </button>
            <button type="button" disabled={Boolean(busy) || !status?.state || status.state === 'stopped'} onClick={() => runAction('stopNode', 'stop')} className="flex items-center gap-2 rounded-lg bg-rose-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
              <CircleStop className="h-4 w-4" /> Stop Node
            </button>
            <button type="button" disabled={Boolean(busy)} onClick={() => runAction('restartNode', 'restart')} className="flex items-center gap-2 rounded-lg border border-slate-600 bg-slate-800 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
              <RotateCw className={`h-4 w-4 ${busy === 'restart' ? 'animate-spin' : ''}`} /> Restart Node
            </button>
          </div>
        </header>

        {error && <p role="alert" className="rounded-lg border border-rose-900 bg-rose-950/50 p-3 text-sm text-rose-200">{error}</p>}

        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Metric label="Sync height" value={`${height.toLocaleString()} / ${targetHeight.toLocaleString()}`} detail={`${progress.toFixed(1)}% synchronized`} />
          <Metric label="Connected peers" value={status?.peers ?? 0} detail={`${status?.incomingPeers ?? 0} incoming · ${status?.outgoingPeers ?? 0} outgoing`} />
          <Metric label="Network hashrate" value={`${Number(status?.networkHashrate || 0).toLocaleString()} H/s`} />
          <Metric label="Seed peer" value={SEED_PEER} detail="Configured Numista mainnet seed" />
        </section>

        <section className="rounded-xl border border-slate-700 bg-slate-900/70 p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 font-bold text-white"><Activity className="h-4 w-4 text-emerald-400" /> monerod live output</h2>
            <span className="text-xs text-slate-500">{status?.state === 'running' && height < targetHeight ? 'Syncing' : status?.state ? status.state[0].toUpperCase() + status.state.slice(1) : 'Checking'}</span>
          </div>
          <pre ref={logRef} aria-label="monerod log console" className="h-[min(48vh,520px)] overflow-auto rounded-lg bg-black/70 p-3 font-mono text-[11px] leading-5 text-emerald-200">
            {logs.length ? logs.join('\n') : 'Waiting for monerod output…'}
          </pre>
        </section>
      </div>
    </main>
  );
}
