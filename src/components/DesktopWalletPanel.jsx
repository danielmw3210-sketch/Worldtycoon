import usePeggedBalances from '../context/usePeggedBalances';
import { BalanceChips } from './PeggedAssets';
import React from 'react';
import { AlertTriangle, Copy, KeyRound, Send, Wallet } from 'lucide-react';
import { addressProblem } from '../utils/numistaAddress';
import { useGame } from '../context/GameContext';
import WalletActivityFeed from './WalletActivityFeed';

function formatNum(value) {
  return Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 12 });
}

export default function DesktopWalletPanel({ active, onAddressChange, user, depositRequest }) {
  const { balances: pegged, error: peggedError } = usePeggedBalances(active ? user?.token : null);
  const { wallet: gameWallet } = useGame();
  const [wallets, setWallets] = React.useState([]);
  const [name, setName] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [wallet, setWallet] = React.useState(null);
  const [recoveryPhrase, setRecoveryPhrase] = React.useState('');
  const [sendAddress, setSendAddress] = React.useState('');
  const [sendAmount, setSendAmount] = React.useState('');
  const [reviewSend, setReviewSend] = React.useState(false);
  const [busy, setBusy] = React.useState('');
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const sendIssue = !wallet || !password
    ? 'Open or unlock a wallet before sending.'
    : addressProblem(sendAddress) ||
      (!(Number(sendAmount) > 0) ? 'Amount must be greater than 0.'
        : Number(sendAmount) > Number(wallet.unlockedBalance || 0) ? 'Amount exceeds your unlocked NUM balance.' : null);

  const loadWallets = React.useCallback(async () => {
    try {
      setWallets(await window.numistaDesktop.listWallets());
    } catch (requestError) {
      setError(requestError.message || 'Could not list local wallets.');
    }
  }, []);

  React.useEffect(() => { if (active) loadWallets(); }, [active, loadWallets]);
  React.useEffect(() => {
    setName(user?.username || 'default-wallet');
  }, [user?.username]);

  React.useEffect(() => {
    if (!depositRequest?.address) return;
    setSendAddress(depositRequest.address);
    setSendAmount('');
    setReviewSend(false);
    setNotice('Game deposit address filled in. Enter the amount to send.');
    setError('');
  }, [depositRequest?.id]);

  const refreshWallet = React.useCallback(async () => {
    if (!wallet?.name || !password) return;
    try {
      const next = await window.numistaDesktop.getLocalWalletStatus(wallet.name, password);
      setWallet(next);
      onAddressChange(next.address);
      setError('');
    } catch (requestError) {
      setError(requestError.message || 'Could not refresh wallet balance.');
    }
  }, [wallet?.name, password, onAddressChange]);

  React.useEffect(() => {
    if (!active || !wallet?.name || !password) return undefined;
    refreshWallet();
    const timer = setInterval(refreshWallet, 15000);
    return () => clearInterval(timer);
  }, [active, refreshWallet, wallet?.name, password]);

  const activateWallet = result => {
    setWallet(result);
    setName(result.name);
    onAddressChange(result.address);
    setNotice(`Wallet “${result.name}” is open.`);
    setError('');
    setReviewSend(false);
  };

  const saveMiningAddress = async address => {
    if (!user?.token) return;
    const response = await fetch('/api/account/mining-address', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.token}`
      },
      body: JSON.stringify({ address })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not link the solo-mining address to your account.');
  };

  const createAndLinkWallet = async () => {
    setBusy('link');
    setError('');
    setNotice('');
    setRecoveryPhrase('');
    try {
      const walletName = user.username;
      setName(walletName);
      const existingWallets = await window.numistaDesktop.listWallets();
      const result = existingWallets.includes(walletName)
        ? await window.numistaDesktop.openLocalWallet(walletName, password)
        : await window.numistaDesktop.createLocalWallet(walletName, password);
      activateWallet(result);
      setRecoveryPhrase(result.recoveryPhrase || '');
      await saveMiningAddress(result.address);
      setNotice(`Solo-mining wallet ${result.address} linked to @${user.username}.${!result.recoveryPhrase && result.recoveryPhraseError ? ` Seed retrieval failed: ${result.recoveryPhraseError}` : ''}`);
      await loadWallets();
    } catch (requestError) {
      setError(requestError.message || 'Could not create and link the mining wallet.');
    } finally {
      setBusy('');
    }
  };

  const openWallet = async () => {
    setBusy('open');
    setError('');
    setNotice('');
    setRecoveryPhrase('');
    try {
      const result = await window.numistaDesktop.openLocalWallet(name.trim(), password);
      activateWallet(result);
      await saveMiningAddress(result.address);
      await loadWallets();
    } catch (requestError) {
      setError(requestError.message || 'Could not open wallet.');
    } finally {
      setBusy('');
    }
  };

  const createWallet = async () => {
    setBusy('create');
    setError('');
    setNotice('');
    setRecoveryPhrase('');
    try {
      const result = await window.numistaDesktop.createLocalWallet(name.trim(), password);
      activateWallet(result);
      setRecoveryPhrase(result.recoveryPhrase || '');
      await saveMiningAddress(result.address);
      await loadWallets();
      if (!result.recoveryPhrase || result.recoveryPhraseError) {
        setNotice(`Wallet created${result.recoveryPhraseError ? `, but seed retrieval reported: ${result.recoveryPhraseError}` : ''}. Reveal and securely back up its recovery phrase before funding it.`);
      }
    } catch (requestError) {
      setError(requestError.message || 'Could not create wallet.');
    } finally {
      setBusy('');
    }
  };

  const revealSeed = async () => {
    setBusy('seed');
    setError('');
    try {
      const result = await window.numistaDesktop.getWalletSeed(wallet.name, password);
      setRecoveryPhrase(result.recoveryPhrase);
    } catch (requestError) {
      setError(requestError.message || 'Could not retrieve the wallet recovery phrase.');
    } finally {
      setBusy('');
    }
  };

  const copyText = async (value, label) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`${label} copied to clipboard.`);
      setError('');
    } catch (requestError) {
      setError(`Could not copy ${label.toLowerCase()}: ${requestError.message}`);
    }
  };

  const sendCoins = async () => {
    setBusy('send');
    setError('');
    setNotice('');
    try {
      const result = await window.numistaDesktop.sendLocalCoins(
        wallet.name,
        password,
        sendAddress.trim(),
        Number(sendAmount)
      );
      setNotice(result.txHash
        ? `Transfer sent. Transaction hash: ${result.txHash}`
        : 'Transaction submitted. Check wallet history for its confirmation status.');
      setSendAddress('');
      setSendAmount('');
      setReviewSend(false);
      await refreshWallet();
    } catch (requestError) {
      setError(requestError.message || 'NUM transfer failed.');
      setReviewSend(false);
    } finally {
      setBusy('');
    }
  };

  return (
    <main className="min-h-[calc(100vh-60px)] bg-[#0b0e14] p-4 text-slate-100 md:p-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header>
          <div className="flex items-center gap-2 text-violet-300"><Wallet className="h-5 w-5" /><span className="text-xs font-bold uppercase tracking-[0.2em]">Local wallet · 127.0.0.1:48081</span></div>
          <h1 className="mt-2 text-3xl font-black text-white">Numista wallet</h1>
          <p className="mt-1 text-sm text-slate-400">Wallet files stay in your local app data. Keep your password and recovery phrase private.</p>
        </header>

        {error && <p role="alert" className="rounded-lg border border-rose-900 bg-rose-950/50 p-3 text-sm text-rose-200">{error}</p>}
        {notice && <p role="status" className="rounded-lg border border-emerald-900 bg-emerald-950/50 p-3 text-sm text-emerald-200">{notice}</p>}

        {user && (
          <section className="grid gap-4 rounded-xl border border-amber-900/50 bg-slate-900/70 p-4 lg:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)]">
            <div className="self-start rounded-lg bg-slate-950 p-4">
              <div className="text-xs font-bold uppercase tracking-wider text-amber-300">Game wallet · NUM</div>
              <div className="mt-2 font-mono text-2xl font-black text-white">{formatNum(gameWallet?.balance)} NUM</div>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                <span>Available</span>
                <span>{formatNum(gameWallet?.lockedBalance)} reserved / escrowed</span>
                {Number(gameWallet?.pendingBalance) > 0 && <span>{formatNum(gameWallet.pendingBalance)} pending</span>}
              </div>
              <BalanceChips className="mt-3" numBalance={gameWallet?.balance} pegged={pegged} />
              {peggedError && <p role="alert" className="mt-1 text-[11px] text-rose-300">Pegged balances unavailable: {peggedError}</p>}
              <p className="mt-2 text-[11px] text-slate-500">Open Coin Collection in the Game tab to melt Crown Coins into sNUM / gNUM or trade them.</p>
            </div>
            <WalletActivityFeed compact />
          </section>
        )}

        <section className="grid gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <div className="space-y-4 rounded-xl border border-slate-700 bg-slate-900/70 p-5">
            <h2 className="font-bold text-white">Create or open a wallet</h2>
            <label className="block space-y-2 text-sm text-slate-300">
              Wallet name
              <input value={name} onChange={event => setName(event.target.value)} maxLength={48} autoComplete="off" className="w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 text-white outline-none focus:border-violet-400" placeholder="my_numista_wallet" />
            </label>
            <label className="block space-y-2 text-sm text-slate-300">
              Wallet password
              <input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="new-password" className="w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 text-white outline-none focus:border-violet-400" />
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={Boolean(busy) || !name.trim() || !password} onClick={createWallet} className="rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-40">{busy === 'create' ? 'Creating…' : 'Create wallet'}</button>
              <button type="button" disabled={Boolean(busy) || !name.trim() || !password} onClick={openWallet} className="rounded-lg border border-slate-600 bg-slate-800 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-40">{busy === 'open' ? 'Opening…' : 'Open existing'}</button>
              {user?.username && <button type="button" disabled={Boolean(busy) || !password} onClick={createAndLinkWallet} className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-40">{busy === 'link' ? 'Linking…' : 'Create & Link Mining Wallet (S...)'}</button>}
            </div>
            <label className="block space-y-2 text-sm text-slate-300">
              Existing wallets
              <select value={name} onChange={event => setName(event.target.value)} className="w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 text-white">
                <option value="">Select a local wallet…</option>
                {wallets.map(walletName => <option key={walletName} value={walletName}>{walletName}</option>)}
              </select>
            </label>
            <button type="button" onClick={loadWallets} className="text-xs font-semibold text-violet-300 hover:text-violet-200">Refresh wallet list</button>
          </div>

          <div className="space-y-4 rounded-xl border border-slate-700 bg-slate-900/70 p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-bold text-white">{wallet ? wallet.name : 'Wallet overview'}</h2>
              {wallet && <span className="rounded-full bg-emerald-950 px-2.5 py-1 text-xs font-bold text-emerald-300">Open</span>}
            </div>
            {wallet ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg bg-slate-950 p-4"><div className="text-xs text-slate-500">Total balance</div><div className="mt-2 font-mono text-2xl font-bold text-white">{formatNum(wallet.balance)} <small className="text-sm text-slate-400">NUM</small></div></div>
                  <div className="rounded-lg bg-slate-950 p-4"><div className="text-xs text-slate-500">Unlocked balance</div><div className="mt-2 font-mono text-2xl font-bold text-emerald-300">{formatNum(wallet.unlockedBalance)} <small className="text-sm text-slate-400">NUM</small></div></div>
                </div>
                {wallet.blocks_to_unlock > 0 && <p className="text-xs text-amber-300">{wallet.blocks_to_unlock} blocks until pending NUM becomes spendable.</p>}
                <div>
                  <div className="mb-1 text-xs font-semibold text-slate-400">Solo-mining primary address (S...)</div>
                  <div className="flex gap-2">
                    <code className="min-w-0 flex-1 break-all rounded-lg bg-slate-950 p-3 font-mono text-xs text-cyan-200">{wallet.address}</code>
                    <button type="button" onClick={() => copyText(wallet.address, 'Address')} className="self-start rounded-lg border border-slate-600 p-3 text-slate-200 hover:bg-slate-800" aria-label="Copy receive address"><Copy className="h-4 w-4" /></button>
                  </div>
                </div>
                {!recoveryPhrase && (
                  <button type="button" disabled={Boolean(busy)} onClick={revealSeed} className="flex items-center gap-2 text-xs font-semibold text-amber-300 hover:text-amber-200 disabled:opacity-40"><KeyRound className="h-4 w-4" /> {busy === 'seed' ? 'Loading recovery phrase…' : 'Reveal recovery phrase'}</button>
                )}
                {recoveryPhrase && (
                  <div className="rounded-lg border border-amber-800 bg-amber-950/30 p-4">
                    <div className="flex items-center gap-2 text-sm font-bold text-amber-200"><AlertTriangle className="h-4 w-4" /> Back up this recovery phrase offline</div>
                    <p className="mt-1 text-xs text-amber-100/70">Anyone with this phrase can spend this wallet. Never share it or store it in screenshots or cloud notes.</p>
                    <p className="mt-3 select-all break-words font-mono text-sm leading-6 text-white">{recoveryPhrase}</p>
                    <button type="button" onClick={() => copyText(recoveryPhrase, 'Seed phrase')} className="mt-3 flex items-center gap-2 rounded-lg border border-amber-700 px-3 py-2 text-xs font-bold text-amber-100"><Copy className="h-3.5 w-3.5" /> Copy Seed Phrase</button>
                  </div>
                )}
              </>
            ) : <p className="rounded-lg bg-slate-950 p-4 text-sm text-slate-400">Create or open a wallet to view its address and balances.</p>}
          </div>
        </section>

        {wallet && (
          <section className="space-y-4 rounded-xl border border-slate-700 bg-slate-900/70 p-5">
            <h2 className="flex items-center gap-2 font-bold text-white"><Send className="h-4 w-4 text-amber-300" /> Send NUM</h2>
            <p className="text-xs text-slate-400">Transfers are irreversible once broadcast. Review the destination and amount carefully.</p>
            <div className="grid gap-3 md:grid-cols-[1fr_220px_auto]">
              <input value={sendAddress} onChange={event => { setSendAddress(event.target.value); setReviewSend(false); }} maxLength={106} autoComplete="off" spellCheck="false" placeholder="Recipient S... or u... address" className="rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 font-mono text-xs text-white outline-none focus:border-amber-400" />
              <input type="number" min="0" step="0.000000000001" value={sendAmount} onChange={event => { setSendAmount(event.target.value); setReviewSend(false); }} placeholder="Amount in NUM" className="rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 font-mono text-sm text-white outline-none focus:border-amber-400" />
              {!reviewSend
                ? <button type="button" disabled={Boolean(sendIssue) || Boolean(busy)} onClick={() => setReviewSend(true)} className="rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-40">Review transfer</button>
                : <button type="button" disabled={Boolean(busy)} onClick={sendCoins} className="rounded-lg bg-rose-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-40">{busy === 'send' ? 'Sending…' : 'Confirm & send'}</button>}
            </div>
            {sendIssue && (sendAddress || sendAmount) && <p role="alert" className="text-xs text-amber-300">{sendIssue}</p>}
            {reviewSend && <p role="alert" className="flex items-start gap-2 rounded-lg border border-rose-800 bg-rose-950/40 p-3 text-sm text-rose-100"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />Send {sendAmount} NUM to <span className="break-all font-mono">{sendAddress.trim()}</span>? This cannot be undone.</p>}
          </section>
        )}
      </div>
    </main>
  );
}
