import React from 'react';
import { Database, Gamepad2, Pickaxe, Server, Wallet } from 'lucide-react';

const tabs = [
  { id: 'game', label: 'Game', Icon: Gamepad2 },
  { id: 'node', label: 'Node', Icon: Server },
  { id: 'mining', label: 'Mining', Icon: Pickaxe },
  { id: 'wallet', label: 'Wallet', Icon: Wallet },
  { id: 'explorer', label: 'Explorer', Icon: Database }
];

export default function DesktopWorkspaceNav({ activeTab, onSelect }) {
  const [status, setStatus] = React.useState(null);

  React.useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await window.numistaDesktop.getNodeStatus();
        if (active) setStatus(next);
      } catch {
        if (active) setStatus(null);
      }
    };
    refresh();
    const interval = setInterval(refresh, 3000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  const height = status?.online
    ? `#${Number(status.height).toLocaleString()}`
    : status?.state === 'starting'
      ? 'Node starting'
      : status?.state === 'error'
        ? 'Node error'
        : 'Node stopped';
  const hashrate = status?.isMining ? `${Number(status.hashrate || 0).toLocaleString()} H/s` : '0 H/s';

  return (
    <header className="sticky top-0 z-[60] border-b border-slate-700/80 bg-[#090e17]/95 px-3 py-2 shadow-xl backdrop-blur md:px-5">
      <div className="mx-auto flex max-w-[1800px] flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/30 bg-amber-500/10 text-amber-300">
            <Gamepad2 className="h-5 w-5" />
          </div>
          <span className="font-mono text-sm font-black tracking-wide text-white">
            NUMISTA <span className="text-amber-400">DESKTOP</span>
          </span>
        </div>

        <nav aria-label="Desktop workspace" className="order-3 flex w-full gap-1 overflow-x-auto md:order-2 md:w-auto">
          {tabs.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={activeTab === id ? 'page' : undefined}
              onClick={() => onSelect(id)}
              className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold transition ${
                activeTab === id
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </nav>

        <div
          aria-label="Local node status"
          className="order-2 flex items-center gap-2 rounded-full border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-[10px] text-slate-300 md:order-3"
        >
          <span className={`h-2 w-2 rounded-full ${status?.online ? 'bg-emerald-400' : status?.state === 'starting' ? 'bg-amber-400' : 'bg-slate-500'}`} />
          <span>{height}</span>
          <span className="text-slate-600">·</span>
          <span>{status?.peers ?? 0} peers</span>
          <span className="text-slate-600">·</span>
          <span className={status?.isMining ? 'text-amber-300' : ''}>{hashrate}</span>
        </div>
      </div>
    </header>
  );
}
