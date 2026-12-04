import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { useMining } from './useMining';
import { L2_EXPERIMENT_ENABLED, requestApiJson } from '../apiClient.js';

const GameContext = createContext(null);

export function GameProvider({ children }) {
  // Auth & User State
  const [user, setUser] = useState(() => {
    try {
      const saved = localStorage.getItem('goldnumista_user');
      return saved ? JSON.parse(saved) : null;
    } catch (e) {
      return null;
    }
  });

  // Game & Map State
  const [plots, setPlots] = useState([]);
  const [selectedPlot, setSelectedPlot] = useState(null);
  const [activeRegion, setActiveRegion] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const l2ExperimentEnabled = L2_EXPERIMENT_ENABLED &&
    (!window.numistaDesktop || document.documentElement.dataset.desktopNetworkMode === 'testnet');
  const [gameLayer, setGameLayer] = useState(() =>
    l2ExperimentEnabled &&
      (new URLSearchParams(window.location.search).get('network') === 'testnet' ||
        localStorage.getItem('gameLayer') === 'l2') ? 'l2' : 'l1'
  );
  const [l2Account, setL2Account] = useState(null);
  const [l2Status, setL2Status] = useState(null);

  // Map Tile Style (CARTO Dark, OSM Standard, Esri Satellite)
  const [mapStyle, setMapStyle] = useState(() => {
    return localStorage.getItem('goldnumista_map_style') || 'osm_streets';
  });

  // User & in-game NUM asset state (native-coin receive data loads in WalletStatus)
  const [wallet, setWallet] = useState({
    balance: 0,
    unlockedBalance: 0,
    pendingBalance: 0,
    lockedBalance: 0,
    totalBalance: 0,
    recentTransfers: []
  });
  const [walletActivity, setWalletActivity] = useState([]);
  const [walletActivityError, setWalletActivityError] = useState('');
  const walletActivityStatuses = useRef(new Map());

  // Network State
  const [network, setNetwork] = useState({
    height: 0,
    difficulty: 0,
    ticker: "NUM",
    claimPrice: 50,
    online: false,
    daemonAddress: "",
    confirmationsRequired: 10,
    chain: null,
    crownEstateFund: null,
    syncStatus: { synchronized: false, height: 0, targetHeight: 0, syncPercentage: 0 }
  });

  // Active Modals: 'plot_details' | 'bank' | 'auction' | 'stock' | 'miner' | 'buy_crypto' | 'town_hall' | 'sync_settings' | 'auth' | 'account' | 'wallet_details'
  const [activeModal, setActiveModal] = useState(null);
  const [modalData, setModalData] = useState(null);

  // Toast feedback
  const [toasts, setToasts] = useState([]);

  const sessionHeaders = (headers = {}) => ({
    ...headers,
    Authorization: `Bearer ${user?.token || ''}`
  });

  const addToast = (message, type = 'info') => {
    const id = Date.now() + Math.random();
    setToasts(prev => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 4500);
  };

  const {
    isMining, miningMode, setMiningMode, stratumEndpoint, setStratumEndpoint, stratumStatus, setStratumStatus,
    threads, setThreads, hashrate, totalHashes, sharesSubmitted, minedSessionNum, startMining, stopMining
  } = useMining({ sessionHeaders, addToast });

  // Auth Functions
  const login = async (username, password) => {
    const data = await requestApiJson('/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ username, password })
  });

  const authUser = {
    username: data.username,
    role: data.role || 'user',
    token: data.token || ''
  };

  console.log('LOGIN RESPONSE:', data);
  console.log('AUTH USER:', authUser);

  setUser(authUser);

  localStorage.setItem(
    'goldnumista_user',
    JSON.stringify(authUser)
  );

  if (authUser.token) {
    await refreshWallet(authUser.username, authUser.token);
  }

  return authUser;
};

const register = async (username, password) => {
  const data = await requestApiJson('/api/auth/register', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ username, password })
  });

  const authUser = {
    username: data.username,
    role: data.role || 'user',
    token: data.token || ''
  };

  console.log('REGISTER RESPONSE:', data);
  console.log('AUTH USER:', authUser);

  setUser(authUser);

  localStorage.setItem(
    'goldnumista_user',
    JSON.stringify(authUser)
  );

  if (authUser.token) {
    await refreshWallet(authUser.username, authUser.token);
  }

  return authUser;
};

  const logout = () => {
    stopMining();
    setUser(null);
    localStorage.setItem('gameLayer', 'l1');
    setGameLayer('l1');
    setL2Account(null);
    setL2Status(null);
    setWallet({ balance: 0, unlockedBalance: 0, pendingBalance: 0, lockedBalance: 0, totalBalance: 0, recentTransfers: [] });
    setWalletActivity([]);
    setWalletActivityError('');
    walletActivityStatuses.current.clear();
    localStorage.removeItem('goldnumista_user');
    addToast('Logged out of Worldtycoon', 'info');
  };

  // Refresh Plots
  const refreshPlots = async () => {
    try {
      const res = await fetch('/api/plots');
      if (res.ok) {
        const data = await res.json();
        setPlots(data.plots || []);
      }
    } catch (err) {
      console.error("Failed to fetch plots:", err);
    }
  };

  // Refresh Wallet
  const refreshWallet = async (username, token = user?.token) => {
    try {
      const currentUsername = username || user?.username;
      if (!currentUsername || !token) return;
      const res = await fetch(`/api/wallet?username=${encodeURIComponent(currentUsername)}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setWallet(data);
      }
    } catch (err) {
      console.error("Failed to fetch wallet:", err);
    }
  };

  const refreshWalletActivity = async (username = user?.username, token = user?.token) => {
    if (!username || !token) {
      setWalletActivity([]);
      setWalletActivityError('');
      walletActivityStatuses.current.clear();
      return;
    }

    try {
      const data = await requestApiJson('/api/wallet/activity', {
        headers: { Authorization: `Bearer ${token}` }
      });
      const activities = Array.isArray(data.activities) ? data.activities : [];
      const previousStatuses = walletActivityStatuses.current;
      const nextStatuses = new Map(activities.map(activity => [activity.id, activity.status]));
      let settlementChanged = false;

      for (const activity of activities) {
        const previousStatus = previousStatuses.get(activity.id);
        if (!['pending', 'locked'].includes(previousStatus) ||
            !['completed', 'expired', 'refunded', 'failed'].includes(activity.status)) continue;
        settlementChanged = true;
        const result = activity.status === 'completed' ? 'completed'
          : activity.status === 'expired' ? 'expired' : 'needs attention';
        addToast(`${activity.source}: ${activity.description} ${result}.`,
          activity.status === 'completed' ? 'success' : 'info');
      }

      walletActivityStatuses.current = nextStatuses;
      setWalletActivity(activities);
      setWalletActivityError('');
      if (settlementChanged) await refreshWallet(username, token);
    } catch (error) {
      console.error('Failed to fetch wallet activity:', error);
      setWalletActivityError(error.message || 'Wallet activity is temporarily unavailable');
    }
  };

  // Refresh Blockchain Network Info (public route; admin-only details stay out)
  const refreshNetwork = async () => {
    try {
      const netRes = await fetch('/api/network');
      if (netRes.ok) {
        const data = await netRes.json();
        setNetwork({
          ...data.network,
          ...data.config,
          chain: data.chain || null,
          crownEstateFund: data.crownEstateFund || null,
          daemonAddress: data.network?.daemonAddress || "",
          details: null
        });
      }
    } catch (err) {
      console.error("Failed to fetch network:", err);
    }
  };

  const refreshL2Status = async () => {
    if (!L2_EXPERIMENT_ENABLED) return;
    const status = await requestApiJson('/api/l2/status');
    setL2Status(status);
  };

  const switchGameLayer = async nextLayer => {
    if (!L2_EXPERIMENT_ENABLED || !['l1', 'l2'].includes(nextLayer)) return false;
    if (nextLayer === gameLayer) return true;
    if (nextLayer === 'l2') {
      if (!user?.token) {
        addToast('Sign in before enabling L2 Fast Solana Mode.', 'error');
        return false;
      }
      try {
        const account = await requestApiJson('/api/l2/account', {
          headers: { Authorization: `Bearer ${user.token}` }
        });
        setL2Account(account);
        localStorage.setItem('gameLayer', 'l2');
        setGameLayer('l2');
        setPlots([]);
        setSelectedPlot(null);
        setWallet({ balance: 0, unlockedBalance: 0, pendingBalance: 0, lockedBalance: 0, totalBalance: 0, recentTransfers: [] });
        setWalletActivity([]);
        setWalletActivityError('');
        addToast('L2 account registered. Gameplay routes not yet migrated are blocked without touching L1.', 'info');
      } catch (error) {
        addToast(error.message || 'Could not connect to the L2 node.', 'error');
        return false;
      }
    } else {
      localStorage.setItem('gameLayer', 'l1');
      setGameLayer('l1');
      setL2Account(null);
      setL2Status(null);
      addToast('Returned to L1 Privacy Mode.', 'info');
    }

    await Promise.all([
      refreshPlots(),
      refreshWallet(),
      nextLayer === 'l2' ? refreshL2Status() : refreshNetwork()
    ]);
    return true;
  };
  const layerSwitchRef = useRef(switchGameLayer);
  layerSwitchRef.current = switchGameLayer;

  useEffect(() => {
    if (!L2_EXPERIMENT_ENABLED || gameLayer !== 'l2' || !user?.token) return;
    let cancelled = false;
    requestApiJson('/api/l2/account', {
      headers: { Authorization: `Bearer ${user.token}` }
    }).then(account => {
      if (!cancelled) setL2Account(account);
    }).catch(error => {
      if (cancelled) return;
      localStorage.setItem('gameLayer', 'l1');
      setGameLayer('l1');
      setL2Account(null);
      addToast(error.message || 'L2 node unavailable; restored L1 Privacy Mode.', 'error');
    });
    return () => { cancelled = true; };
  }, [gameLayer, user?.token]);

  useEffect(() => {
    if (!L2_EXPERIMENT_ENABLED || gameLayer !== 'l2' || !user?.token) return undefined;
    let cancelled = false;
    const refresh = async () => {
      try {
        const status = await requestApiJson('/api/l2/status');
        if (!cancelled) setL2Status(status);
      } catch (error) {
        if (!cancelled) console.warn('Failed to fetch L2 status:', error.message);
      }
    };
    const refreshAccount = async () => {
      try {
        const account = await requestApiJson('/api/l2/account', {
          headers: { Authorization: `Bearer ${user.token}` }
        });
        if (!cancelled) setL2Account(account);
      } catch (error) {
        if (!cancelled) console.warn('Failed to fetch L2 account:', error.message);
      }
    };
    refresh();
    refreshAccount();
    const interval = setInterval(refresh, 1000);
    const accountInterval = setInterval(refreshAccount, 7000);
    return () => {
      cancelled = true;
      clearInterval(interval);
      clearInterval(accountInterval);
    };
  }, [gameLayer, user?.token]);

  useEffect(() => {
    const handleLayerChange = event => {
      if (event.detail === 'l1' || event.detail === 'l2') {
        layerSwitchRef.current(event.detail);
      }
    };
    window.addEventListener('game-layer-changed', handleLayerChange);
    return () => window.removeEventListener('game-layer-changed', handleLayerChange);
  }, []);

  // Fetch current user's account and deeds
  const fetchAccount = async (username) => {
    const target = username || user?.username;
    if (!target) return null;
    const res = await fetch(`/api/account?username=${encodeURIComponent(target)}`);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to load account');
    }
    return res.json();
  };

  // Backfill role for sessions saved before roles existed
  useEffect(() => {
    if (!user?.username || !user.token) return;
    let cancelled = false;
    fetch(`/api/auth/me?username=${encodeURIComponent(user.username)}`, { headers: sessionHeaders() })
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (cancelled || !data) return;
        const next = { ...user, role: data.role || user.role, title: data.title || null };
        setUser(next);
        localStorage.setItem('goldnumista_user', JSON.stringify(next));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [user?.username, user?.token]);

  useEffect(() => {
    Promise.all([refreshPlots(), refreshWallet(), refreshNetwork(), refreshWalletActivity()]).finally(() => {
      setLoading(false);
    });

    const interval = setInterval(() => {
      refreshPlots();
      refreshWallet();
      refreshNetwork();
      refreshWalletActivity();
    }, 7000);

    return () => clearInterval(interval);
  }, [user]);

  // Sync selected plot if plots change
  useEffect(() => {
    if (selectedPlot) {
      const updated = plots.find(p => p.id === selectedPlot.id);
      if (updated) setSelectedPlot(updated);
    }
  }, [plots]);

  // Poll an on-chain job until it settles. Mints confirm after N blocks; on
  // failure the server restores the pre-transaction state.
  const watchJob = async (jobId) => {
    if (!jobId) return null;
    const terminal = new Set(['confirmed', 'reverted', 'failed', 'revert_failed']);
    for (let i = 0; i < 1200; i++) {
      await new Promise(r => setTimeout(r, 500));
      try {
        const res = await fetch(`/api/jobs/${jobId}`, { headers: sessionHeaders() });
        if (!res.ok) continue;
        const { job } = await res.json();
        if (!job) continue;
        if (terminal.has(job.status)) {
          if (job.status === 'confirmed') {
            addToast(`On-chain settlement complete (${job.requiredConfirmations} confirmations)`, 'success');
          } else {
            addToast(`Transaction ${job.status}: ${job.failure || 'reverted'}`, 'error');
          }
          refreshPlots();
          refreshWallet();
          return job;
        }
      } catch { /* keep polling */ }
    }
    return null;
  };

  // Claim Plot Action (registers the deed to a USERNAME; wallet stays private)
  const claimPlot = async (plotId) => {
    try {
      const res = await fetch(`/api/plots/${plotId}/claim`, {
        method: 'POST',
        headers: sessionHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ username: user?.username || "danie" })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Claim failed");

      addToast(data.message || `Claim submitted for ${plotId}`, 'success');
      await refreshPlots();
      await refreshWallet();
      watchJob(data.job?.id);
      return data;
    } catch (err) {
      addToast(err.message, 'error');
      throw err;
    }
  };

  // Claim Town Hall Taxes
  const claimTownHallTaxes = async (plotId) => {
    try {
      const res = await fetch(`/api/plots/${plotId}/town-hall/claim-taxes`, {
        method: 'POST',
        headers: sessionHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ username: user?.username || "danie" })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to claim taxes");

      addToast(`${data.claimedAmount} NUM tax dividend submitted to the blockchain`, 'info');
      await refreshPlots();
      await refreshWallet();
      watchJob(data.job?.id);
      return data;
    } catch (err) {
      addToast(err.message, 'error');
      throw err;
    }
  };

  // Collect accrued rental / utility income from an owned property
  const collectIncome = async (plotId) => {
    try {
      const res = await fetch(`/api/plots/${plotId}/collect-income`, {
        method: 'POST',
        headers: sessionHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ username: user?.username || "danie" })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to collect income");

      const bonus = data.multiplier && data.multiplier !== 1
        ? ` (dice ×${data.multiplier})`
        : '';
      addToast(`${data.amount.toLocaleString()} NUM${bonus} submitted as a Crown reserve transfer`, 'info');
      await refreshPlots();
      await refreshWallet();
      watchJob(data.job?.id);
      return data;
    } catch (err) {
      addToast(err.message, 'error');
      throw err;
    }
  };

  // Upgrade an income property one level (max 5)
  const upgradePlot = async (plotId) => {
    try {
      const res = await fetch(`/api/plots/${plotId}/upgrade`, {
        method: 'POST',
        headers: sessionHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ username: user?.username || "danie" })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upgrade failed");

      addToast(`Upgrade to level ${data.level} submitted — payment confirms in ${data.job?.requiredConfirmations || 10} blocks`, 'success');
      await refreshPlots();
      await refreshWallet();
      watchJob(data.job?.id);
      return data;
    } catch (err) {
      addToast(err.message, 'error');
      throw err;
    }
  };

  // Admin only: strike a gold/silver coin at a mint plot
  const issueMint = async ({ metal, weightGrams, purity, mintPlotId }) => {
    try {
      const res = await fetch('/api/mint/issue', {
        method: 'POST',
        headers: sessionHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          metal,
          weightGrams,
          purity,
          mintPlotId,
          username: user?.username || "danie"
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Minting failed");

      addToast(`Minting fee submitted on-chain; ${data.coin.id} is pending confirmation`, 'info');
      await refreshPlots();
      await refreshWallet();
      watchJob(data.job?.id);
      return data;
    } catch (err) {
      addToast(err.message, 'error');
      throw err;
    }
  };

  return (
    <GameContext.Provider
      value={{
        user, setUser,
        login,
        register,
        logout,
        plots,
        selectedPlot,
        setSelectedPlot,
        activeRegion,
        setActiveRegion,
        mapStyle,
        setMapStyle,
        wallet,
        walletActivity,
        walletActivityError,
        network,
        gameLayer,
        l2Account,
        l2Status,
        switchGameLayer,
        l2ExperimentEnabled,
        loading,
        refreshPlots,
        refreshWallet,
        refreshNetwork,
        fetchAccount,
        claimPlot,
        claimTownHallTaxes,
        collectIncome,
        upgradePlot,
        issueMint,
        watchJob,
        // Modals
        activeModal,
        setActiveModal,
        modalData,
        setModalData,
        // Mining (Off by default)
        isMining, miningMode, setMiningMode, stratumEndpoint, setStratumEndpoint, stratumStatus, setStratumStatus,
        threads,
        setThreads,
        hashrate,
        totalHashes,
        sharesSubmitted,
        minedSessionNum,
        startMining,
        stopMining,
        // Toasts
        toasts,
        addToast
      }}
    >
      {children}
    </GameContext.Provider>
  );
}

export function useGame() {
  return useContext(GameContext);
}
