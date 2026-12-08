import React from 'react';
import { useGame } from '../context/GameContext';
import { formatAtomicAmount } from '../utils/atomicAmount.js';
import { 
  Pickaxe, 
  CreditCard, 
  Building2, 
  Landmark, 
  Gavel, 
  TrendingUp, 
  ShieldCheck, 
  Shield,
  Coins, 
  Cpu, 
  MapPin, 
  Layers, 
  Radio, 
  Database,
  BarChart3,
  User, 
  LogOut 
} from 'lucide-react';

export default function Navbar() {
  const { 
    user, 
    logout, 
    wallet, 
    network, 
    setActiveModal,
    isMining,
    hashrate,
    plots,
    refreshPlots,
    refreshWallet,
    addToast,
    gameLayer,
    l2Account,
    l2Status,
    switchGameLayer,
    l2ExperimentEnabled
  } = useGame();
  const [collectingAll, setCollectingAll] = React.useState(false);
  const [desktopNetworkMode, setDesktopNetworkMode] = React.useState('mainnet');

  React.useEffect(() => {
    window.numistaDesktop?.getNetworkMode?.()
      .then(mode => { if (mode === 'mainnet' || mode === 'testnet') setDesktopNetworkMode(mode); })
      .catch(error => console.warn('Could not read desktop network mode:', error.message));
  }, []);

  return (
    <header className="relative z-40 bg-[#0d1521]/95 backdrop-blur-md border-b border-amber-900/30 px-4 py-2.5 shadow-xl shadow-black/20">
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-3">
        
        {/* Brand & Blockchain Sync Status */}
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-orange-500 to-amber-600 flex items-center justify-center shadow-lg shadow-orange-500/20 border border-orange-400/30">
            <Coins className="w-6 h-6 text-white" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <span className="font-extrabold tracking-wider text-lg text-white font-mono">
                WORLD<span className="text-orange-400">TYCOON</span>
              </span>
              <span className="text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full bg-orange-950/80 border border-orange-600/50 text-orange-400 font-mono">
                Numista XMR Fork
              </span>
              {l2ExperimentEnabled && (
                <div className="flex items-center gap-1 rounded-full border border-slate-700 bg-[#161d2a] p-0.5 text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => switchGameLayer(gameLayer === 'l1' ? 'l2' : 'l1')}
                    aria-label={`Switch from ${gameLayer === 'l1' ? 'L1 Privacy Mode' : 'L2 Fast Solana Mode'}`}
                    className={`rounded-full px-2.5 py-1 transition-colors ${
                      gameLayer === 'l2'
                        ? 'bg-cyan-500/20 text-cyan-200'
                        : 'bg-amber-500/20 text-amber-200'
                    }`}
                  >
                    {gameLayer === 'l2' ? '⚡ L2 Fast Solana Mode' : '🛡️ L1 Privacy Mode'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveModal('l2_hub')}
                    className="rounded-full px-2 py-1 text-slate-300 hover:bg-slate-700"
                  >
                    Solana L2 Hub
                  </button>
                </div>
              )}
              {window.numistaDesktop?.openNetworkLoader && (
                <button
                  type="button"
                  onClick={() => window.numistaDesktop.openNetworkLoader().catch(error =>
                    addToast(error.message || 'Could not open network selection.', 'error'))}
                  className="rounded-full border border-slate-700 bg-[#161d2a] px-2.5 py-1 text-[10px] font-bold text-slate-200 hover:border-cyan-600 hover:text-cyan-200"
                  title="Restart the desktop app on another network"
                >
                  Network: {desktopNetworkMode === 'testnet' ? 'Testnet' : 'Mainnet'} · Switch
                </button>
              )}
            </div>
            
            {/* Blockchain Node Sync Status Pill */}
            <div className="flex items-center space-x-3 text-xs text-slate-400 font-mono mt-0.5">
              <button
                onClick={() => setActiveModal(gameLayer === 'l2' ? 'l2_hub' : 'sync_settings')}
                className="flex items-center hover:text-cyan-400 transition-colors"
                title={gameLayer === 'l2' ? 'View experimental L2 status' : 'Click to view online blockchain synchronization'}
              >
                <Radio className="w-3 h-3 mr-1 text-cyan-400 animate-pulse" />
                <span className={gameLayer === 'l2'
                  ? 'text-cyan-300 font-semibold'
                  : network.online ? 'text-emerald-400 font-semibold' : 'text-amber-400 font-semibold'}>
                  {gameLayer === 'l2'
                    ? l2Status ? `L2 Slot #${l2Status.slot}` : 'L2 node offline'
                    : network.online ? `Block #${network.height ?? '—'}` : 'Node offline'}
                </span>
              </button>
              {gameLayer === 'l1' && <span className="text-slate-600">|</span>}
              {gameLayer === 'l1' && (
                <span
                  className="text-amber-400 flex items-center"
                  title={network.crownEstateFund?.error || 'Live balance from the Crown Estate watch-only wallet'}
                >
                  <Landmark className="w-3 h-3 mr-1" />
                  Crown Estate Fund: {network.crownEstateFund?.available
                    ? `${Number(network.crownEstateFund.balance).toFixed(4)} NUM`
                    : 'unavailable'}
                  <span className="ml-1 text-[10px] text-slate-400">
                    +{(network.crownEstateBlockReward ?? 0.0005).toFixed(4)}/block
                  </span>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Action Shortcuts */}
        <nav aria-label="Game navigation" className="order-last w-full flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1 [&>button]:shrink-0">
          
          {/* In-Browser Miner Button: Explicitly shows OFF / ON */}
          <button
            onClick={() => setActiveModal('miner')}
            className={`flex items-center space-x-2 px-3 py-1.5 rounded-lg font-medium text-xs sm:text-sm border transition-all ${
              isMining 
                ? 'bg-orange-500/20 border-orange-500 text-orange-400 shadow-lg shadow-orange-500/20 animate-pulse' 
                : 'bg-[#161d2a] hover:bg-[#1f293b] border-slate-700 text-slate-300'
            }`}
          >
            <Pickaxe className={`w-4 h-4 ${isMining ? 'text-orange-400 animate-spin' : 'text-slate-400'}`} />
            <span>Miner: <strong className={isMining ? "text-orange-400" : "text-slate-400"}>{isMining ? "ACTIVE" : "OFF"}</strong></span>
            {isMining && (
              <span className="bg-orange-500 text-black text-[10px] font-bold px-1.5 py-0.2 rounded font-mono">
                {hashrate} H/s
              </span>
            )}
          </button>

          {/* Explorer Button */}
          <button
            onClick={() => setActiveModal('explorer')}
            className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[#161d2a] hover:bg-[#1e2738] border border-cyan-800/60 text-cyan-300 hover:text-cyan-200 shadow-sm transition-all"
            title="Explore live Numista blocks, difficulty, and tx_extra deed proofs"
          >
            <Database className="w-3.5 h-3.5 text-cyan-400" />
            <span className="hidden sm:inline">Explorer</span>
          </button>

          {/* collectAllIncomeBtn */}
          {user && (() => {
            const myPlots = (plots || []).filter(p => p.isClaimed && p.nftState?.stage !== 'pending' && (p.owner || '').replace(/^@/, '').toLowerCase() === user.username.toLowerCase());
            const totalAcc = myPlots.reduce((sum, p) => sum + (Number(p.building?.stats?.accruedIncome) || 0), 0);
            return myPlots.length > 0 ? (
              <button
                disabled={collectingAll || totalAcc <= 0.0001}
                onClick={async () => {
                  if (collectingAll) return;
                  setCollectingAll(true);
                  try {
                    const r = await fetch('/api/plots/collect-all-income', {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${user.token}`
                      }
                    });
                    const d = await r.json();
                    if (!r.ok) throw new Error(d.error || 'Collect failed');
                    addToast(d.message || `Collecting ${Number(d.amount || 0).toFixed(4)} NUM`, 'success');
                    await Promise.all([refreshPlots(), refreshWallet()]);
                  } catch (e) {
                    addToast(e.message || 'Collect failed', 'error');
                  } finally {
                    setCollectingAll(false);
                  }
                }}
                className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg font-bold text-xs sm:text-sm bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-400 hover:to-orange-500 disabled:opacity-50 disabled:cursor-not-allowed text-black shadow-md border border-amber-300/40 transition-all"
              >
                <span>{collectingAll ? 'Collecting…' : `Collect All (${totalAcc.toFixed(4)} NUM)`}</span>
              </button>
            ) : null;
          })()}

          {/* Buy Crypto Button */}
          <button
            onClick={() => setActiveModal(user ? 'buy_crypto' : 'auth')}
            className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg font-semibold text-xs sm:text-sm bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-md shadow-emerald-700/20 border border-emerald-400/30 transition-all transform active:scale-95"
          >
            <CreditCard className="w-4 h-4" />
            <span>Deposit NUM</span>
          </button>

          {/* Bank Vault Shortcut */}
          <button
            onClick={() => setActiveModal('bank')}
            className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#161d2a] hover:bg-[#1e2738] border border-slate-800 text-slate-300 transition-colors"
          >
            <Landmark className="w-3.5 h-3.5 text-emerald-400" />
            <span>Bank (9.2% APY)</span>
          </button>

          {/* Auction Saleroom Shortcut */}
          <button
            onClick={() => setActiveModal('auction')}
            className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#161d2a] hover:bg-[#1e2738] border border-slate-800 text-slate-300 transition-colors"
          >
            <Gavel className="w-3.5 h-3.5 text-purple-400" />
            <span>Auctions</span>
          </button>

          {/* Stock Broker Shortcut */}
          <button
            onClick={() => setActiveModal('stock')}
            className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#161d2a] hover:bg-[#1e2738] border border-slate-800 text-slate-300 transition-colors"
          >
            <TrendingUp className="w-3.5 h-3.5 text-cyan-400" />
            <span>Stocks</span>
          </button>

          {/* Account & Deeds */}
          {user && (
            <button
              onClick={() => setActiveModal('deeds')}
              className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#161d2a] hover:bg-[#1e2738] border border-slate-800 text-slate-300 transition-colors"
              title="View your account and deeds"
            >
              <MapPin className="w-3.5 h-3.5 text-orange-400" />
              <span>My Deeds</span>
            </button>
          )}
          {user && <button onClick={() => setActiveModal('account')} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#161d2a] hover:bg-[#1e2738] border border-slate-800 text-slate-300 transition-colors" title="Account overview"><User className="w-3.5 h-3.5" /><span>Account</span></button>}
          {user?.role === 'admin' && <button onClick={() => setActiveModal('admin')} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-orange-950/50 hover:bg-orange-900/60 border border-orange-700/50 text-orange-200 transition-colors" title="Administrator treasury"><BarChart3 className="w-3.5 h-3.5" /><span>Admin</span></button>}
          {user && <button onClick={() => setActiveModal('resources')} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#161d2a] hover:bg-[#1e2738] border border-emerald-800/50 text-emerald-200 transition-colors"><Coins className="w-3.5 h-3.5" /><span>Resources &amp; Mint</span></button>}
          {user && <button onClick={() => setActiveModal('coins')} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#161d2a] hover:bg-[#1e2738] border border-yellow-800/50 text-yellow-200 transition-colors"><Coins className="w-3.5 h-3.5" /><span>Coin Vault</span></button>}
          {user && <button onClick={() => setActiveModal('peerage')} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#161d2a] hover:bg-[#1e2738] border border-amber-800/50 text-amber-200 transition-colors"><Landmark className="w-3.5 h-3.5" /><span>Peerage</span></button>}
          {user && <button onClick={() => setActiveModal('castles')} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#161d2a] hover:bg-[#1e2738] border border-red-800/50 text-red-200 transition-colors"><Building2 className="w-3.5 h-3.5" /><span>Castles</span></button>}
          {user && <button onClick={() => setActiveModal('diplomacy')} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#161d2a] hover:bg-[#1e2738] border border-amber-800/50 text-amber-200 transition-colors"><Shield className="w-3.5 h-3.5" /><span>Guilds / Diplomacy</span></button>}
          {user?.title && <button onClick={() => setActiveModal('army')} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-red-950/50 hover:bg-red-900/60 border border-red-700/50 text-red-200 transition-colors"><ShieldCheck className="w-3.5 h-3.5" /><span>Army</span></button>}
        </nav>

        {/* User Identity & Private Wallet */}
        <div className="flex items-center space-x-2">
          {user ? (
            <div className="flex items-center space-x-2 bg-[#161d2a] border border-slate-800 px-3 py-1.5 rounded-xl shadow-inner">
              <button
                onClick={() => setActiveModal(gameLayer === 'l2' ? 'l2_hub' : 'wallet_details')}
                className="text-right hover:opacity-80 transition-opacity"
                title={gameLayer === 'l2' ? 'Transparent L2 account' : 'Click to view private wallet & transfer funds'}
              >
                <div className="text-xs text-orange-400 font-mono flex items-center justify-end space-x-1 font-bold">
                  <span>{gameLayer === 'l2'
                    ? `${l2Account?.address ? `${l2Account.address.slice(0, 12)}…` : 'L2 account'}`
                    : `Wallet · @${user.username}`}</span>
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                </div>
                <div className="text-sm font-bold font-mono text-white flex items-center space-x-1">
                  <span>{gameLayer === 'l2'
                    ? formatAtomicAmount(l2Account?.balanceAtomic || '0')
                    : wallet.balance.toFixed(2)}</span>
                  <span className={`text-[11px] font-normal ${gameLayer === 'l2' ? 'text-cyan-300' : 'text-orange-400'}`}>
                    {gameLayer === 'l2' ? 'L2-NUM' : 'NUM'}
                  </span>
                </div>
                {gameLayer === 'l2' && (
                  <div className="text-[9px] font-mono text-emerald-300">
                    +{formatAtomicAmount(l2Status?.playerSlotRewardAtomic || '100000000')} L2-NUM/slot
                  </div>
                )}
                {gameLayer === 'l2' && l2Account?.tokens?.length > 0 && (
                  <div className="text-[9px] text-slate-400">
                    {l2Account.tokens.map(token => `${formatAtomicAmount(token.amount)} ${token.mint}`).join(' · ')}
                  </div>
                )}
              </button>
              {user.title && <button type="button" onClick={() => setActiveModal('peerage')} className="text-xs text-amber-300 hover:text-amber-200">{user.title.split(' / ')[0]}</button>}
              
              <button
                onClick={logout}
                title="Log Out"
                className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-rose-950 text-slate-400 hover:text-rose-400 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              onClick={() => setActiveModal('auth')}
              className="px-3.5 py-1.5 rounded-xl bg-orange-600 hover:bg-orange-500 text-white font-bold text-xs flex items-center space-x-1.5 shadow-md shadow-orange-600/30"
            >
              <User className="w-4 h-4" />
              <span>Log In / Sign Up</span>
            </button>
          )}
        </div>

      </div>
    </header>
  );
}
