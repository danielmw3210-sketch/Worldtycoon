import React from 'react';
import { Activity, Blocks, Database, RefreshCw, Search, Zap } from 'lucide-react';
import { readApiJson } from '../apiClient.js';

export default function DesktopExplorerPanel({ active }) {
  const [status, setStatus] = React.useState(null);
  const [blocks, setBlocks] = React.useState([]);
  const [query, setQuery] = React.useState('');
  const [result, setResult] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');

  const refresh = React.useCallback(async () => {
    setLoading(true);
    try {
      const [statusResponse, blocksResponse] = await Promise.all([
        window.fetch('/api/explorer/status'),
        window.fetch('/api/explorer/latest-blocks?count=12')
      ]);
      const [nextStatus, nextBlocks] = await Promise.all([
        readApiJson(statusResponse),
        readApiJson(blocksResponse)
      ]);
      setStatus(nextStatus);
      setBlocks(nextBlocks.blocks || []);
      setError('');
    } catch (requestError) {
      setError(requestError.message || 'Could not load blockchain data.');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (!active) return undefined;
    refresh();
    const timer = setInterval(refresh, 12000);
    return () => clearInterval(timer);
  }, [active, refresh]);

  const search = async event => {
    event.preventDefault();
    const value = query.trim();
    if (!value) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      if (/^\d+$/.test(value)) {
        const response = await window.fetch(`/api/explorer/block/${encodeURIComponent(value)}`);
        setResult({ type: 'block', data: await readApiJson(response) });
      } else if (/^[a-f0-9]{64}$/i.test(value)) {
        const txResponse = await window.fetch(`/api/explorer/tx/${encodeURIComponent(value)}`);
        if (txResponse.ok) {
          setResult({ type: 'transaction', data: await readApiJson(txResponse) });
        } else if (txResponse.status === 404) {
          const blockResponse = await window.fetch(`/api/explorer/block/${encodeURIComponent(value)}`);
          setResult({ type: 'block', data: await readApiJson(blockResponse) });
        } else {
          await readApiJson(txResponse);
        }
      } else {
        throw new Error('Enter a block height or a 64-character transaction/block hash.');
      }
    } catch (requestError) {
      setError(requestError.message || 'No matching block or transaction was found.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-[calc(100vh-60px)] bg-[#0b0e14] p-4 text-slate-100 md:p-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-cyan-300"><Database className="h-5 w-5" /><span className="text-xs font-bold uppercase tracking-[0.2em]">Numista Mainnet</span></div>
            <h1 className="mt-2 text-3xl font-black text-white">Blockchain explorer</h1>
            <p className="mt-1 text-sm text-slate-400">Inspect recent blocks and look up a block height, block hash, or transaction hash.</p>
          </div>
          <button type="button" disabled={loading} onClick={refresh} className="flex items-center gap-2 rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-sm font-bold text-slate-200 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
        </header>

        {error && <p role="alert" className="rounded-lg border border-rose-900 bg-rose-950/50 p-3 text-sm text-rose-200">{error}</p>}

        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-4"><div className="text-xs uppercase tracking-widest text-slate-500">Chain height</div><div className="mt-2 font-mono text-xl font-bold text-white">#{Number(status?.height || 0).toLocaleString()}</div></div>
          <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-4"><div className="text-xs uppercase tracking-widest text-slate-500">Network</div><div className={`mt-2 text-xl font-bold ${status?.online ? 'text-emerald-300' : 'text-amber-300'}`}>{status?.online ? status.nettype || 'Online' : 'Unavailable'}</div></div>
          <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-4"><div className="flex items-center gap-2 text-xs uppercase tracking-widest text-slate-500"><Zap className="h-3.5 w-3.5" /> Network rate</div><div className="mt-2 font-mono text-xl font-bold text-amber-300">{Number(status?.hashrate || 0).toLocaleString()} H/s</div></div>
          <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-4"><div className="flex items-center gap-2 text-xs uppercase tracking-widest text-slate-500"><Activity className="h-3.5 w-3.5" /> Mempool</div><div className="mt-2 font-mono text-xl font-bold text-cyan-300">{Number(status?.txPoolCount || 0).toLocaleString()} transactions</div></div>
        </section>

        <section className="rounded-xl border border-slate-700 bg-slate-900/70 p-4">
          <form onSubmit={search} className="flex flex-col gap-2 sm:flex-row">
            <label htmlFor="desktop-explorer-query" className="sr-only">Block height, block hash, or transaction hash</label>
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-3 top-3 h-4 w-4 text-slate-500" />
              <input id="desktop-explorer-query" value={query} onChange={event => setQuery(event.target.value)} placeholder="Block height or 64-character hash" className="w-full rounded-lg border border-slate-600 bg-slate-950 py-2.5 pl-10 pr-3 font-mono text-sm text-white outline-none focus:border-cyan-400" />
            </div>
            <button type="submit" disabled={busy || !query.trim()} className="rounded-lg bg-cyan-600 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-40">{busy ? 'Searching…' : 'Search chain'}</button>
          </form>
          {result && (
            <div className="mt-4 overflow-auto rounded-lg border border-cyan-900 bg-slate-950 p-4">
              <h2 className="mb-2 flex items-center gap-2 font-bold text-cyan-200"><Blocks className="h-4 w-4" /> {result.type === 'block' ? 'Block details' : 'Transaction details'}</h2>
              <pre className="whitespace-pre-wrap break-all font-mono text-xs leading-5 text-slate-200">{JSON.stringify(result.data, null, 2)}</pre>
            </div>
          )}
        </section>

        <section className="overflow-hidden rounded-xl border border-slate-700 bg-slate-900/70">
          <h2 className="border-b border-slate-700 p-4 font-bold text-white">Recent blocks</h2>
          {blocks.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] text-left text-sm">
                <thead className="bg-slate-950 text-xs uppercase tracking-wider text-slate-500"><tr><th className="p-3">Height</th><th className="p-3">Hash</th><th className="p-3">Transactions</th><th className="p-3">Difficulty</th><th className="p-3">Reward</th></tr></thead>
                <tbody>{blocks.map(block => <tr key={block.hash || block.height} className="border-t border-slate-800 text-slate-300"><td className="p-3 font-mono text-cyan-300">{block.height}</td><td className="max-w-[360px] truncate p-3 font-mono text-xs">{block.hash}</td><td className="p-3">{block.numTxes ?? 0}</td><td className="p-3 font-mono">{Number(block.difficulty || 0).toLocaleString()}</td><td className="p-3 font-mono">{block.reward ?? '—'} NUM</td></tr>)}</tbody>
              </table>
            </div>
          ) : <p className="p-4 text-sm text-slate-500">No recent block data is available yet.</p>}
        </section>
      </div>
    </main>
  );
}
