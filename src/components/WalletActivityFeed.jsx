import React from 'react';
import { Clock, Coins } from 'lucide-react';
import { useGame } from '../context/GameContext';

const statusClasses = {
  locked: 'border-amber-700/70 bg-amber-950/50 text-amber-300',
  pending: 'border-yellow-800/70 bg-yellow-950/40 text-yellow-300',
  completed: 'border-emerald-800/70 bg-emerald-950/40 text-emerald-300',
  expired: 'border-slate-700 bg-slate-800/70 text-slate-300',
  refunded: 'border-rose-800/70 bg-rose-950/40 text-rose-300',
  failed: 'border-rose-800/70 bg-rose-950/40 text-rose-300'
};

function countdown(expiresAt, now) {
  const remaining = Date.parse(expiresAt) - now;
  if (!Number.isFinite(remaining)) return null;
  if (remaining <= 0) return 'Expired';
  const totalSeconds = Math.floor(remaining / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return days > 0
    ? `${days}d ${hours}h ${minutes}m`
    : `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export default function WalletActivityFeed({ compact = false }) {
  const { user, walletActivity, walletActivityError } = useGame();
  const [now, setNow] = React.useState(Date.now());

  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
          <Coins className="h-4 w-4 text-amber-300" /> Recent wallet activity
        </h3>
        <span className="text-[10px] text-slate-500">Live · refreshes every 7s</span>
      </div>
      {!user ? (
        <p className="text-xs text-slate-500">Sign in to view wallet activity.</p>
      ) : walletActivityError ? (
        <p role="status" className="text-xs text-amber-300">{walletActivityError}</p>
      ) : walletActivity.length === 0 ? (
        <p className="text-xs text-slate-500">No recent payments, deposits, transfers, or swaps.</p>
      ) : (
        <div className={`space-y-2 overflow-y-auto pr-1 ${compact ? 'max-h-52' : 'max-h-64'}`}>
          {walletActivity.map(activity => {
            const amount = activity.amount == null ? null : Number(activity.amount);
            const timer = activity.expiresAt && ['pending', 'locked'].includes(activity.status)
              ? countdown(activity.expiresAt, now)
              : null;
            return (
              <article key={activity.id} className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wide text-cyan-300">{activity.source}</span>
                      <span className={`rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase ${statusClasses[activity.status] || statusClasses.pending}`}>
                        {activity.status}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-xs font-semibold text-slate-200" title={activity.description}>
                      {activity.description}
                    </p>
                    <p className="mt-1 text-[10px] text-slate-500">
                      {activity.createdAt ? new Date(activity.createdAt).toLocaleString() : 'Recently updated'}
                      {activity.sourceStatus && activity.sourceStatus !== activity.status && ` · ${activity.sourceStatus.replaceAll('_', ' ')}`}
                    </p>
                    {timer && (
                      <p className={`mt-1 flex items-center gap-1 text-[10px] font-semibold ${timer === 'Expired' ? 'text-rose-300' : 'text-amber-300'}`}>
                        <Clock className="h-3 w-3" />
                        {activity.status === 'locked' ? 'Escrow expires in' : 'Expires in'} {timer}
                      </p>
                    )}
                  </div>
                  {amount != null && Number.isFinite(amount) && (
                    <span className={`shrink-0 font-mono text-xs font-bold ${amount < 0 ? 'text-slate-200' : 'text-emerald-300'}`}>
                      {amount > 0 ? '+' : ''}{amount.toFixed(4)} NUM
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
