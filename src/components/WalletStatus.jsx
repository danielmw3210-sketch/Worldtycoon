import React, { useEffect, useState } from 'react';
import { useGame } from '../context/GameContext';
import { withdrawProblem } from '../utils/numistaAddress';
import {
  ShieldCheck,
  CreditCard,
  Copy,
  ArrowDownLeft,
  ArrowUpRight,
  Send,
  Server,
  Clock
} from 'lucide-react';

export default function WalletStatus({ onDepositMinedNum }) {
  const { wallet, network, user, setActiveModal, refreshWallet, addToast } = useGame();

  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'send'
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [sending, setSending] = useState(false);
  const [withdrawAddress, setWithdrawAddress] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [receiveInfo, setReceiveInfo] = useState(null);
  const [receiveError, setReceiveError] = useState('');
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [portfolio, setPortfolio] = useState(null);
  const [portfolioError, setPortfolioError] = useState('');
  const [miningAddress, setMiningAddress] = useState('');
  const [linkedMiningWallet, setLinkedMiningWallet] = useState(null);
  const [linkedMiningWalletError, setLinkedMiningWalletError] = useState('');
  const [miningWalletLoading, setMiningWalletLoading] = useState(true);

  useEffect(() => {
    if (!user?.username) return;
    let cancelled = false;
    const refreshPortfolio = async () => {
      try {
        const res = await fetch('/api/wallet/portfolio', {
          headers: { Authorization: `Bearer ${user?.token || ''}` }
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Unable to load chain portfolio');
        if (!cancelled) {
          setPortfolio(data);
          setPortfolioError('');
        }
      } catch (err) {
        if (!cancelled) {
          setPortfolio(null);
          setPortfolioError(err.message || 'Chain portfolio unavailable');
        }
      }
    };
    refreshPortfolio();
    const interval = setInterval(refreshPortfolio, 15000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [user?.username, user?.token]);

  useEffect(() => {
    if (!user?.username) return;
    let cancelled = false;
    const refreshMiningWallet = async () => {
      try {
        const response = await fetch('/api/account/mining-address', {
          headers: { Authorization: `Bearer ${user?.token || ''}` }
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Unable to load linked mining wallet');
        const address = data.miningAddress || '';
        let status = null;
        let statusError = '';
        if (address && window.numistaDesktop?.getOpenLocalWalletStatus) {
          try {
            status = await window.numistaDesktop.getOpenLocalWalletStatus();
          } catch (error) {
            statusError = error.message || 'Linked mining wallet balance unavailable';
          }
        }
        if (!cancelled) {
          setMiningAddress(address);
          setLinkedMiningWallet(status?.address === address ? status : null);
          setLinkedMiningWalletError(!address
            ? ''
            : !window.numistaDesktop
              ? 'Open the linked wallet in the All-in-One desktop app to view its live balance.'
              : statusError || (status
                ? 'The open local wallet does not match your linked mining address.'
                : 'Open the linked wallet in the Wallet tab to view its live balance.'));
          setMiningWalletLoading(false);
        }
      } catch (error) {
        if (!cancelled) {
          setMiningAddress('');
          setLinkedMiningWallet(null);
          setLinkedMiningWalletError(error.message || 'Linked mining wallet unavailable');
          setMiningWalletLoading(false);
        }
      }
    };
    refreshMiningWallet();
    const interval = setInterval(refreshMiningWallet, 15000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [user?.username, user?.token]);

  useEffect(() => {
  if (!user?.username) return;

  let cancelled = false;

  const refreshReceiveInfo = async () => {
    try {
      const res = await fetch(
        `/api/wallet/receive?username=${encodeURIComponent(user.username)}`,
        {
          headers: {
            Authorization: `Bearer ${user?.token || ''}`
          }
        }
      );

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'Unable to load receive address');
      }

      if (!cancelled) {
        setReceiveInfo(data);
        setReceiveError('');
      }
    } catch (err) {
      if (!cancelled) {
        setReceiveError(err.message || 'Failed to load receive address');
      }
    }
  };

  refreshReceiveInfo();

  const interval = setInterval(refreshReceiveInfo, 15000);

  return () => {
    cancelled = true;
    clearInterval(interval);
  };
}, [user?.username, user?.token]);

const copyReceiveAddress = async () => {
  try {
    if (!receiveInfo?.address) return;

    await navigator.clipboard.writeText(receiveInfo.address);

    setCopiedAddress(true);

    setTimeout(() => {
      setCopiedAddress(false);
    }, 2000);
  } catch (err) {
    addToast(`Could not copy address: ${err.message}`, 'error');
  }
};


  const [withdrawResult, setWithdrawResult] = useState(null);

  const handleWithdraw = async () => {
    if (withdrawIssue) return;
    try {
      setWithdrawing(true);
      const res = await fetch('/api/wallet/withdraw', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${user?.token || ''}`
        },
        body: JSON.stringify({ toAddress: withdrawAddress.trim(), amount: Number(withdrawAmount) })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Withdrawal failed');
      addToast(`Withdrawal submitted: ${data.netNative} native NUM (TX: ${String(data.txHash || '').slice(0, 12)}...)`, 'success');
      setWithdrawResult({ txHash: data.txHash, netNative: data.netNative });
      setWithdrawAmount('');
      if (refreshWallet) await refreshWallet();
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setWithdrawing(false);
    }
  };

const [convertAmount, setConvertAmount] = useState('');
  const [converting, setConverting] = useState(false);
  const handleConvertToGame = async () => {
    try {
      setConverting(true);
      const res = await fetch('/api/wallet/convert-to-game', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (user?.token || '') },
        body: JSON.stringify({ amount: Number(convertAmount) })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Conversion failed');
      addToast('Converted ' + data.amount + ' native NUM to in-game NUM (0.05 NUM fee paid)', 'success');
      setConvertAmount('');
      if (refreshWallet) await refreshWallet();
      setActiveTab('overview');
    } catch (err) { addToast(err.message, 'error'); } finally { setConverting(false); }
  };
const handleSend = async () => {
  const value = Number(amount);
  const to = recipient.trim().replace(/^@/, '');
  if (!to) return addToast('Enter a recipient username', 'error');
  if (!(value > 0)) return addToast('Enter a valid amount', 'error');
  if (value > balance) return addToast('Amount exceeds your available NUM balance', 'error');
  try {
    setSending(true);
    const res = await fetch('/api/wallet/transfer', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user?.token || ''}`
      },
      body: JSON.stringify({ recipient: to, amount: value })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Transfer failed');
    addToast(`Transfer queued: ${value} NUM to @${data.to || to}`, 'info');
    setAmount('');
    setRecipient('');
    if (refreshWallet) await refreshWallet();
    setActiveTab('overview');
  } catch (err) {
    addToast(err.message, 'error');
  } finally {
    setSending(false);
  }
};

const balance = wallet?.balance ?? 0;
  const withdrawIssue = withdrawProblem({
    address: withdrawAddress,
    amount: withdrawAmount,
    balance,
    ready: Boolean(user?.token)
  });
const pending = wallet?.pendingBalance ?? 0;
const locked = wallet?.lockedBalance ?? 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 game-modal-backdrop animate-fadeIn">
      <div className="game-modal-panel w-full max-w-xl rounded-2xl overflow-hidden flex flex-col max-h-[90vh]">

        {/* Header */}
        <div className="game-modal-header p-6 flex items-start justify-between">
          <div className="flex items-center space-x-3.5">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-tr from-orange-600 to-amber-500 flex items-center justify-center text-white shadow-lg border border-orange-300">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <span className="text-[10px] font-mono uppercase font-bold text-orange-400 bg-orange-950 border border-orange-700/60 px-2 py-0.5 rounded">
                  Numista Chain Wallet
                </span>
                <span className={`text-xs font-mono flex items-center ${network?.chain?.ready ? 'text-emerald-400' : 'text-amber-400'}`}>
                  <span className={`w-2 h-2 rounded-full mr-1 ${network?.chain?.ready ? 'bg-emerald-500' : 'bg-amber-500'} animate-pulse`}></span>
                  {network?.chain?.mode || 'offline'}
                </span>
              </div>
              <h2 className="text-xl font-bold text-white mt-1">@{user?.username || 'guest'}'s Balance</h2>
            </div>
          </div>
          <button
            onClick={() => setActiveModal(null)}
            className="game-modal-close"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-6 pt-4 flex space-x-2 border-b border-slate-800 bg-slate-900/40">
          {[
            { id: 'overview', label: 'Wallet Overview' },
            { id: 'send', label: 'Send NUM' },{ id: 'convert', label: 'Convert Native' },
            { id: 'withdraw', label: 'Withdraw Native' }
          ].map(t => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`pb-3 text-xs font-bold transition-all border-b-2 px-3 ${
                activeTab === t.id
                  ? 'border-orange-500 text-white'
                  : 'border-transparent text-slate-400 hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto space-y-5">

          {activeTab === 'overview' && (
            <>
              {/* Balance Card */}
              <div className="p-5 rounded-2xl bg-gradient-to-br from-orange-950/20 via-slate-900 to-slate-900 border border-slate-800 flex items-center justify-between">
                <div>
                  <span className="text-xs text-slate-400 block font-mono">Available Balance</span>
                  <div className="text-3xl font-black font-mono text-orange-400 mt-1">
                    {balance.toFixed(4)} <span className="text-sm text-slate-400 font-normal">NUM</span>
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-[11px] font-mono">
                    {pending > 0 && (
                      <span className="text-amber-400 flex items-center gap-1">
                        <Clock className="w-3 h-3" /> +{pending.toFixed(4)} pending
                      </span>
                    )}
                    {locked > 0 && <span className="text-slate-400">{locked.toFixed(4)} locked</span>}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <div className="text-right">
                    <span className="text-xs text-slate-400 block font-mono">Chain Height</span>
                    <span className="text-sm font-bold text-white font-mono mt-1 block">
                      #{network?.height || 0}
                    </span>
                  </div>
                  <button
                    onClick={() => setActiveModal('buy_crypto')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold transition-colors"
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    Deposit NUM
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="game-modal-card p-4 rounded-xl">
                  <div className="text-[10px] uppercase tracking-wider text-orange-300 font-mono">Game NUM asset</div>
                  {portfolio?.gameNum?.available ? (
                    <>
                      <div className="mt-1 text-lg font-black font-mono text-white">{portfolio.gameNum.num} NUM</div>
                      <div className="mt-1 text-[10px] text-slate-500 font-mono">{portfolio.gameNum.assetUnits} integer asset units</div>
                      <div className="mt-2 text-xs text-amber-300">
                        Est. launch reference: £{portfolio.estimatedReferenceValueGbp?.gameNum || '0.00'}
                      </div>
                    </>
                  ) : (
                    <div className="mt-2 text-xs text-amber-300">{portfolioError || 'Chain balance unavailable'}</div>
                  )}
                </div>
                <div className="game-modal-card p-4 rounded-xl">
                  <div className="text-[10px] uppercase tracking-wider text-cyan-300 font-mono">In-Game Deposit Balance (U...)</div>
                  {portfolio?.nativeNum?.available ? (
                    <>
                      <div className="mt-1 text-lg font-black font-mono text-white">{portfolio.nativeNum.num} NUM</div>
                      <div className="mt-1 text-[10px] text-slate-500 font-mono">
                        {portfolio.nativeNum.unlockedNum} unlocked · {portfolio.nativeNum.pendingNum} pending
                      </div>
                      <div className="mt-2 text-xs text-cyan-300">
                        Est. launch reference: £{portfolio.estimatedReferenceValueGbp?.nativeNum || '0.00'}
                      </div>
                    </>
                  ) : (
                    <div className="mt-2 text-xs text-slate-400">
                      {portfolio?.nativeNum?.error || 'Native wallet RPC unavailable'}
                    </div>
                  )}
                </div>
              </div>
              <div className="game-modal-card space-y-3 rounded-xl p-4">
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-amber-300 font-mono">Linked Mining Wallet (S...)</div>
                  {miningAddress ? (
                    <>
                      <code className="mt-2 block break-all font-mono text-[10px] text-slate-400">{miningAddress}</code>
                      {linkedMiningWallet ? (
                        <>
                          <div className="mt-3 grid grid-cols-2 gap-3">
                            <div>
                              <div className="text-[10px] text-slate-500">Total balance</div>
                              <div className="mt-1 font-mono text-sm font-bold text-white">{Number(linkedMiningWallet.balance).toFixed(4)} NUM</div>
                            </div>
                            <div>
                              <div className="text-[10px] text-slate-500">Unlocked balance</div>
                              <div className="mt-1 font-mono text-sm font-bold text-emerald-300">{Number(linkedMiningWallet.unlockedBalance).toFixed(4)} NUM</div>
                            </div>
                          </div>
                          {(linkedMiningWallet.balance > linkedMiningWallet.unlockedBalance ||
                            linkedMiningWallet.blocks_to_unlock > 0) && (
                            <div className="mt-2 flex items-center gap-1 text-[10px] text-amber-300">
                              <Clock className="h-3 w-3" />
                              {Math.max(0, linkedMiningWallet.balance - linkedMiningWallet.unlockedBalance).toFixed(4)} NUM pending
                              {linkedMiningWallet.blocks_to_unlock > 0 && ` · ${linkedMiningWallet.blocks_to_unlock} blocks until unlock`}
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="mt-2 text-xs text-slate-400">
                          {miningWalletLoading ? 'Loading linked wallet balance…' : linkedMiningWalletError}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="mt-2 text-xs text-slate-400">
                      {miningWalletLoading ? 'Loading linked mining address…' : 'No solo-mining wallet is linked to this account.'}
                    </div>
                  )}
                </div>
                {window.numistaDesktop && receiveInfo?.address && miningAddress && (
                  <button
                    type="button"
                    onClick={() => onDepositMinedNum?.(receiveInfo.address)}
                    className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-emerald-600"
                  >
                    Deposit Mined NUM to Game
                  </button>
                )}
              </div>
              <div className="text-[10px] text-slate-500">
                Launch reference: £{portfolio?.launchReferenceGbpPerNum || '0.25'} per displayed NUM.
                Estimated reference value only — not a live exchange rate or guaranteed redemption price.
              </div>

              {/* Chain telemetry */}
              <div className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 text-xs font-mono space-y-1.5">
                <div className="flex justify-between text-slate-400">
                  <span className="flex items-center">
                    <Server className="w-3.5 h-3.5 mr-1.5 text-emerald-400" />
                    Chain mode:
                  </span>
                  <span className="text-emerald-400 font-bold">{network?.chain?.mode || 'unknown'}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Settlement depth:</span>
                  <span className="text-white">{network?.confirmationsRequired || 10} confirmations</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Ownership:</span>
                  <span className="text-white">@{user?.username || '—'}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Node:</span>
                  <span className="text-white">{network?.daemonAddress || '—'} · {network?.online ? 'online' : 'offline'}</span>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 space-y-3">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-300 font-mono">
                    Game Deposit Address (U...) · receive native NUM
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">
                    This account-specific Numista address receives native coin through the blockchain. Confirmed deposits are converted to in-game NUM automatically (0.05 NUM fee + gas). In-game NUM asset transfers still use your username.
                  </p>
                </div>
                {receiveError ? (
                  <div className="text-xs text-amber-300">{receiveError}</div>
                ) : receiveInfo ? (
                  <>
                    <div className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-200 break-all select-all">
                        {receiveInfo.address}
                      </code>
                      <button
                        onClick={copyReceiveAddress}
                        className="shrink-0 p-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                        aria-label="Copy receive address"
                      >
                        <Copy className="w-4 h-4" />
                      </button>
                    </div>
                    {copiedAddress && <div className="text-[10px] text-emerald-400">Address copied</div>}
                    <div className="flex justify-between text-xs font-mono">
                      <span className="text-slate-400">Address balance</span>
                      <span className="text-white">{Number(receiveInfo.balance).toFixed(4)} NUM</span>
                    </div>
                    <div className="flex justify-between text-xs font-mono">
                      <span className="text-slate-400">Unlocked / pending</span>
                      <span className="text-slate-200">
                        {Number(receiveInfo.unlockedBalance).toFixed(4)} / {Number(receiveInfo.pendingBalance).toFixed(4)} NUM
                      </span>
                    </div>
                    <div className="space-y-1 max-h-32 overflow-y-auto">
                      {(receiveInfo.incomingTransfers || []).map(transfer => (
                        <div key={transfer.txHash} className="flex justify-between gap-2 text-[10px] font-mono text-slate-400">
                          <span className="truncate">{transfer.txHash}</span>
                          <span className="shrink-0 text-emerald-300">
                            +{Number(transfer.amount).toFixed(4)} · {transfer.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="text-xs text-slate-500">Creating your receive address…</div>
                )}
              </div>

              {/* Transfers History */}
              <div className="space-y-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono block">
                  Recent Ledger Transactions
                </span>

                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {(wallet?.recentTransfers || []).length === 0 ? (
                    <div className="text-xs text-slate-500 italic p-4 text-center">
                      No recent transfers recorded. Mine or buy NUM to begin.
                    </div>
                  ) : (
                    wallet.recentTransfers.map((tx, idx) => (
                      <div
                        key={tx.id || idx}
                        className="p-3 rounded-xl bg-slate-900/80 border border-slate-800/80 flex items-center justify-between text-xs"
                      >
                        <div className="flex items-center space-x-2.5 min-w-0">
                          <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                            tx.amount >= 0 ? 'bg-emerald-950 text-emerald-400 border border-emerald-800' : 'bg-rose-950 text-rose-400 border border-rose-800'
                          }`}>
                            {tx.amount >= 0 ? <ArrowDownLeft className="w-4 h-4" /> : <ArrowUpRight className="w-4 h-4" />}
                          </div>
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-200 truncate">{tx.description}</div>
                            <div className="text-[10px] text-slate-500 font-mono truncate max-w-[200px]">
                              {tx.txHash ? `TX: ${tx.txHash}` : tx.status ? `Status: ${tx.status}` : 'Local ledger entry'}
                            </div>
                          </div>
                        </div>
                        <div className={`font-mono font-bold text-sm shrink-0 ${
                          tx.amount >= 0 ? 'text-emerald-400' : 'text-slate-200'
                        }`}>
                          {tx.amount >= 0 ? `+${Number(tx.amount).toFixed(4)}` : Number(tx.amount).toFixed(4)} NUM
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}

          {/* Send Transfer Tab */}
          {activeTab === 'convert' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3">
                <div className="flex justify-between text-xs font-mono">
                  <span className="text-slate-400">Native NUM (Account #{receiveInfo?.accountIndex ?? '—'}):</span>
                  <span className="text-emerald-400 font-bold">{Number(receiveInfo?.unlockedBalance || 0).toFixed(4)} NUM unlocked</span>
                </div>
                <div>
                  <label className="text-xs text-slate-400 block mb-1">Amount to Convert to In-Game NUM</label>
                  <input type="number" placeholder="10.00" value={convertAmount} onChange={(e) => setConvertAmount(e.target.value)} className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 font-mono text-base text-white" />
                </div>
                <div className="pt-2 border-t border-slate-800 text-[11px] font-mono space-y-1">
                  <div className="flex justify-between text-slate-400"><span>Worldtycoon Conversion Fee:</span><span>0.0500 Native NUM + Gas</span></div>
                  <div className="flex justify-between text-orange-400 font-bold"><span>In-Game NUM Credited:</span><span>{Number(convertAmount || 0).toFixed(4)} NUM</span></div>
                </div>
              </div>
              <button onClick={handleConvertToGame} disabled={converting || Number(convertAmount) < 0.1} className="w-full py-3 rounded-xl bg-gradient-to-r from-orange-600 to-amber-600 text-white font-bold text-xs">{converting ? 'Converting On-Chain...' : 'Convert to In-Game NUM'}</button>
            </div>
          )}
{activeTab === 'send' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3">
                <div>
                  <label className="text-xs text-slate-400 block mb-1">Recipient Username or Wallet ID:</label>
                  <input
                    type="text"
                    placeholder="@mercantile or wallet address"
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 font-mono text-xs text-white focus:outline-none focus:border-orange-500"
                  />
                  <p className="text-[10px] text-slate-500 font-mono mt-1">
                    Use a username, assigned game deposit address, or wallet/account index.
                  </p>
                </div>

                <div>
                  <div className="flex justify-between text-xs text-slate-400 mb-1">
                    <span>Amount (NUM):</span>
                    <span className="font-mono">Available: {balance.toFixed(4)} NUM</span>
                  </div>
                  <div className="relative">
                    <input
                      type="number"
                      placeholder="0.00"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 font-mono text-base text-white focus:outline-none focus:border-orange-500"
                    />
                    <button
                      onClick={() => setAmount(balance.toString())}
                      className="absolute right-3 top-1/2 -translate-y-1/2 px-2 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-orange-400"
                    >
                      MAX
                    </button>
                  </div>
                </div>
              </div>

              <button
                onClick={handleSend}
                disabled={sending || !(Number(amount) > 0) || Number(amount) > balance || !recipient.trim() || balance <= 0}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-500 hover:to-amber-500 disabled:opacity-40 text-white font-bold text-xs shadow-xl shadow-orange-700/20 transition-all flex items-center justify-center space-x-2"
              >
                <Send className="w-4 h-4" />
                <span>{sending ? 'Broadcasting Transfer...' : `Send ${amount || 0} NUM`}</span>
              </button>
            </div>
          )}

          {/* Withdraw to Native NUM Tab */}
          {activeTab === 'withdraw' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3">
                <div>
                  <label className="text-xs text-slate-400 block mb-1">Destination Numista Address:</label>
                  <input
                    type="text"
                    placeholder="S... or u..."
                    value={withdrawAddress}
                    onChange={(e) => { setWithdrawAddress(e.target.value); setWithdrawResult(null); }}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
                  />
                  <p className="text-[10px] text-slate-500 font-mono mt-1">
                    Converts in-game NUM back to native coin on-chain (0.0500 NUM Crown/network fee).
                  </p>
                  {miningAddress && (
                    <button
                      type="button"
                      onClick={() => setWithdrawAddress(miningAddress)}
                      className="mt-2 text-[10px] font-bold text-emerald-300 hover:text-emerald-200"
                    >
                      Use linked primary address
                    </button>
                  )}
                  {miningAddress && (
                    <button
                      type="button"
                      onClick={() => setWithdrawAddress(miningAddress)}
                      className="mt-2 text-[10px] font-bold text-emerald-300 hover:text-emerald-200"
                    >
                      Use linked primary address
                    </button>
                  )}
                </div>

                <div>
                  <div className="flex justify-between text-xs text-slate-400 mb-1">
                    <span>Withdraw Amount (NUM):</span>
                    <span className="font-mono">Available: {balance.toFixed(4)} NUM</span>
                  </div>
                  <div className="relative">
                    <input
                      type="number"
                      placeholder="0.20"
                      value={withdrawAmount}
                      onChange={(e) => setWithdrawAmount(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 font-mono text-base text-white focus:outline-none focus:border-emerald-500"
                    />
                    <button
                      onClick={() => setWithdrawAmount(balance.toString())}
                      className="absolute right-3 top-1/2 -translate-y-1/2 px-2 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-emerald-400"
                    >
                      MAX
                    </button>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-800 text-[11px] font-mono space-y-1">
                  <div className="flex justify-between text-slate-400">
                    <span>Crown / Network Fee:</span>
                    <span>0.0500 NUM</span>
                  </div>
                  <div className="flex justify-between text-emerald-400 font-bold">
                    <span>Net Native Coin Sent:</span>
                    <span>{Math.max(0, Number(withdrawAmount || 0) - 0.05).toFixed(4)} NUM</span>
                  </div>
                </div>
              </div>

              {withdrawResult && (
                <div className="p-3 rounded-xl bg-emerald-950/40 border border-emerald-700/50 text-xs text-emerald-300 break-all">
                  Sent {withdrawResult.netNative} native NUM. Transaction hash: <span className="font-mono">{withdrawResult.txHash}</span>
                </div>
              )}
              {withdrawIssue && (
                <p className="text-[11px] text-amber-400">{withdrawIssue}</p>
              )}
              <button
                onClick={handleWithdraw}
                disabled={withdrawing || Boolean(withdrawIssue)}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-40 text-white font-bold text-xs shadow-xl shadow-emerald-700/20 transition-all flex items-center justify-center space-x-2"
              >
                <ArrowUpRight className="w-4 h-4" />
                <span>{withdrawing ? 'Sending Native NUM...' : ('Withdraw ' + Math.max(0, Number(withdrawAmount || 0) - 0.05).toFixed(4) + ' Native NUM')}</span>
              </button>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
