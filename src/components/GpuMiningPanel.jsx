import React from 'react';
import { Copy, Cpu, Crown } from 'lucide-react';
import { useGame } from '../context/GameContext';
import {
  GPU_DEFAULT_PORT, GPU_MINERS, buildMinerCommand, crownCoinName, formatPegged, gpuEndpoint,
  gpuHostFromBaseUrl, gpuLogin, peggedUnit
} from '../utils/gpuMining';

const tierStyle = tier => /Legendary|Epic/.test(tier)
  ? 'border-fuchsia-500/50 bg-fuchsia-950/30 text-fuchsia-200'
  : /Rare/.test(tier) ? 'border-sky-500/50 bg-sky-950/30 text-sky-200'
    : /Uncommon/.test(tier) ? 'border-emerald-500/50 bg-emerald-950/30 text-emerald-200'
      : 'border-slate-700 bg-slate-950 text-slate-200';

export default function GpuMiningPanel({ active = true }) {
  const { user, addToast } = useGame();
  const [stats, setStats] = React.useState(null);
  const [host, setHost] = React.useState(() => window.location.hostname || 'localhost');
  const [receiveAddress, setReceiveAddress] = React.useState('');
  const [miner, setMiner] = React.useState(GPU_MINERS[0].id);
  const [worker, setWorker] = React.useState('gpu');
  const [sidecar, setSidecar] = React.useState(null);

  React.useEffect(() => {
    let live = true;
    Promise.resolve(window.numistaDesktop?.getApiBaseUrl?.())
      .then(base => { if (live && base) setHost(gpuHostFromBaseUrl(base, window.location.hostname)); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  React.useEffect(() => {
    if (!active || !window.numistaDesktop?.getGpuSidecarStatus) return undefined;
    let live = true;
    const refresh = () => window.numistaDesktop.getGpuSidecarStatus().then(next => { if (live) setSidecar(next); }).catch(() => {});
    refresh();
    const timer = setInterval(refresh, 10000);
    return () => { live = false; clearInterval(timer); };
  }, [active]);

  React.useEffect(() => {
    if (!user?.username || !user?.token) return undefined;
    let live = true;
    fetch(`/api/wallet/receive?username=${encodeURIComponent(user.username)}`, { headers: { Authorization: `Bearer ${user.token}` } })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (live && data?.address) setReceiveAddress(data.address); })
      .catch(() => {});
    return () => { live = false; };
  }, [user?.username, user?.token]);

  React.useEffect(() => {
    if (!active) return undefined;
    let live = true;
    const refresh = () => fetch('/api/mining/gpu-stats')
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (live) setStats(data || { enabled: false }); })
      .catch(() => { if (live) setStats({ enabled: false }); });
    refresh();
    const timer = setInterval(refresh, 10000);
    return () => { live = false; clearInterval(timer); };
  }, [active]);

  const port = stats?.port || GPU_DEFAULT_PORT;
  const login = gpuLogin({ receiveAddress, username: user?.username });
  const safeWorker = /^[a-z0-9_-]{1,24}$/i.test(worker) ? worker : 'gpu';
  const command = buildMinerCommand(miner, { host, port, login, worker: safeWorker });
  const copy = async (label, value) => {
    try {
      await navigator.clipboard.writeText(value);
      addToast?.(`${label} copied`, 'success');
    } catch {
      addToast?.('Clipboard unavailable; select the text and copy it manually', 'error');
    }
  };
  const unavailable = stats && stats.enabled === false;
  const winners = stats?.recentWinners || [];

  return (
    <div className="space-y-5">
      <header>
        <div className="flex items-center gap-2 text-cyan-300"><Cpu className="h-5 w-5" /><span className="text-xs font-bold uppercase tracking-[0.2em]">GPU Stratum · SHA-256 · sNUM / gNUM</span></div>
        <p className="mt-1 text-sm text-slate-400">GPU sidecar blocks mint random Crown Coins from the Crown Treasury. They are game-side rewards, not Numista monerod blocks or native NUM payouts.</p>
      </header>

      {sidecar?.gpu && (
        <p className={`rounded-lg border p-3 text-xs ${sidecar.gpu.listening ? 'border-emerald-900 bg-emerald-950/40 text-emerald-200' : 'border-slate-700 bg-slate-900/70 text-slate-300'}`}>
          Local GPU sidecar (tcp {sidecar.gpu.port}): {sidecar.gpu.listening ? 'listening' : sidecar.gpu.enabled ? 'not listening' : `disabled${sidecar.gpu.reason ? ` — ${sidecar.gpu.reason}` : ''}`}. Pool stats above come from the game server.
        </p>
      )}

      {unavailable && <p role="alert" className="rounded-lg border border-amber-900 bg-amber-950/50 p-3 text-sm text-amber-200">The GPU Stratum sidecar is unavailable on this server. Contact the server operator.</p>}

      <section className="grid gap-3 sm:grid-cols-4">
        {[['Pool hashrate', `${Number(stats?.hashrate || 0).toLocaleString()} H/s`, 'text-cyan-300'],
          ['GPU difficulty', Number(stats?.currentDifficulty || 0).toLocaleString(), 'text-amber-300'],
          ['Active workers', Number(stats?.workers || 0).toLocaleString(), 'text-white'],
          ['Blocks found', Number(stats?.blocksFound || 0).toLocaleString(), 'text-white']].map(([label, value, color]) => (
          <div key={label} className="rounded-xl border border-slate-700 bg-slate-900/70 p-4"><div className="text-xs uppercase tracking-widest text-slate-500">{label}</div><div className={`mt-2 font-mono text-lg font-bold ${color}`}>{value}</div></div>
        ))}
      </section>

      <section className="grid gap-3 sm:grid-cols-4 text-center font-mono text-xs">
        <div className="rounded-lg bg-slate-900 p-2"><div className="text-slate-500">Silver treasury reserve</div><div className="text-slate-200">{formatPegged(stats?.treasuryReserves?.sNUM)} sNUM</div></div>
        <div className="rounded-lg bg-slate-900 p-2"><div className="text-slate-500">Gold treasury reserve</div><div className="text-amber-200">{formatPegged(stats?.treasuryReserves?.gNUM)} gNUM</div></div>
        <div className="rounded-lg bg-slate-900 p-2"><div className="text-slate-500">Crown Coins minted</div><div className="text-white">{stats?.mintedCrownCoins || 0}</div></div>
        <div className="rounded-lg bg-slate-900 p-2"><div className="text-slate-500">Pending mint</div><div className="text-white">{stats?.pendingCrownCoins || 0}</div></div>
      </section>

      <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-900/70 p-5 text-xs font-mono">
        <div className="flex justify-between text-slate-400"><span>Worker connection string</span><button type="button" onClick={() => copy('Stratum URL', gpuEndpoint({ host, port }))} className="text-slate-300 hover:text-white">Copy</button></div>
        <div className="break-all text-cyan-300">{gpuEndpoint({ host, port })}</div>
        <div className="flex justify-between text-slate-400"><span>Login (username / receive address)</span><button type="button" onClick={() => copy('Login', `${login}.${safeWorker}`)} className="text-slate-300 hover:text-white">Copy</button></div>
        <div className="break-all text-cyan-300">{login ? `${login}.${safeWorker}` : 'Sign in to the game to get your worker login'}</div>
        {user?.username && receiveAddress && <div className="break-all text-slate-500">Username: {user.username}</div>}
        <p className="text-slate-500">Password: x. If your miner runs on another network use the server's reachable hostname/IP and make sure TCP port {port} is open.</p>

        <div className="flex flex-wrap items-center gap-2 pt-2">
          {GPU_MINERS.map(item => <button key={item.id} type="button" onClick={() => setMiner(item.id)} className={`rounded-lg px-3 py-1.5 font-bold ${miner === item.id ? 'bg-cyan-600 text-white' : 'bg-slate-800 text-slate-300'}`}>{item.label}</button>)}
          <input aria-label="Worker name" value={worker} maxLength={24} onChange={event => setWorker(event.target.value)} className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-white" />
        </div>
        <pre className="overflow-x-auto rounded-lg bg-slate-950 p-2 text-[11px] text-emerald-300">{command}</pre>
        <button type="button" disabled={!login} onClick={() => copy('Worker config', command)} className="flex items-center gap-2 rounded-lg bg-cyan-600 px-3 py-2 font-bold text-white disabled:opacity-40"><Copy className="h-4 w-4" /> Copy Stratum Command / Worker Config</button>
        <p className="text-slate-500">Flags differ between miner builds; confirm your miner version supports SHA-256 Stratum V1. The desktop client ships no built-in GPU hasher, so there is no in-app test/solo worker toggle.</p>
      </section>

      <section className="space-y-2 rounded-xl border border-slate-700 bg-slate-900/70 p-5">
        <h3 className="flex items-center gap-2 text-sm font-bold text-white"><Crown className="h-4 w-4 text-amber-300" /> Crown Treasury Coin Mint Feed</h3>
        {winners.length === 0 && <p className="text-sm text-slate-500">No GPU blocks have been won yet.</p>}
        {winners.map(block => (
          <article key={`${block.height}-${block.hash}`} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-xs ${tierStyle(block.rarity)}`}>
            <div>
              <div className="text-sm font-bold">{crownCoinName(block)} <span className="text-[10px] uppercase opacity-80">· {block.rarity}</span></div>
              <div className="mt-1 opacity-80">GPU block #{block.height} · @{block.username}{block.workerName ? `.${block.workerName}` : ''} · {new Date(block.foundAt).toLocaleString()}</div>
              <code className="text-[10px] opacity-70">{block.coinSerial || 'mint pending'}</code>
            </div>
            <div className="font-mono text-base font-black">{formatPegged(block.value)} {peggedUnit(block.asset)}</div>
          </article>
        ))}
      </section>
    </div>
  );
}
