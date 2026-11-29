import { useEffect, useRef, useState } from 'react';

export function useMining({ sessionHeaders, addToast }) {
  // In-Browser Mining Engine State (OFF BY DEFAULT)
  const [isMining, setIsMining] = useState(false);
  const [miningMode, setMiningMode] = useState('pplns');
  const [threads, setThreads] = useState(Math.min(4, navigator.hardwareConcurrency || 2));
  const [hashrate, setHashrate] = useState(0);
  const [totalHashes, setTotalHashes] = useState(0);
  const [sharesSubmitted, setSharesSubmitted] = useState(0);
  const [minedSessionNum] = useState(0);
  const workersRef = useRef([]);

  // Stratum & Solo Mining Lifecycle (Zero HTTP flood)
  const [stratumEndpoint, setStratumEndpoint] = useState('');
  const [stratumStatus, setStratumStatus] = useState(null);

  useEffect(() => {
    if (!isMining) return;
    const interval = setInterval(async () => {
      try {
        const res = await fetch('/api/mining/stratum/status', { headers: sessionHeaders() });
        if (!res.ok) throw new Error('Could not refresh pool status');
        const status = await res.json();
        setStratumStatus(status);
        if (status.connected && status.jobId && status.blob) {
          workersRef.current.forEach(w => w.postMessage({ type: 'UPDATE_JOB', job: status }));
        } else if (!status.connected) {
          stopMiningWorkers();
          setIsMining(false);
          setHashrate(0);
          addToast(status.lastError || 'Stratum pool disconnected', 'error');
        }
      } catch (err) {
        console.warn('[mining] Pool status refresh failed:', err.message);
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [isMining]);

  const startMining = async (overrideEndpoint) => {
    try {
      const endpoint = String(overrideEndpoint ?? stratumEndpoint ?? '').trim();
      if (!endpoint) {
        addToast('Enter an external Stratum pool (host:port) or use Solo mode below', 'error');
        return;
      }
      const res = await fetch('/api/mining/stratum/connect', {
        method: 'POST',
        headers: sessionHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ poolEndpoint: endpoint, mode: miningMode })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to connect Stratum pool');
      setStratumStatus(data);
      stopMiningWorkers();
      const job = { jobId: data.jobId, blob: data.blob, seedHash: data.seedHash, target: data.target };
      const wList = [];
      for (let i = 0; i < threads; i++) {
        const w = new Worker(new URL('../workers/miner.worker.js', import.meta.url));
        w.onmessage = async (ev) => {
          if (ev.data.type === 'HASH_STATS') { setTotalHashes(p => p + ev.data.hashes); setHashrate(ev.data.hashrate * threads); }
          else if (ev.data.type === 'ERROR') {
            addToast(ev.data.message, 'error');
            stopMining();
          } else if (ev.data.type === 'SHARE_FOUND') {
            try {
              const sr = await fetch('/api/mining/stratum/submit', { method: 'POST', headers: sessionHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ jobId: ev.data.jobId, nonceHex: ev.data.nonceHex, resultHex: ev.data.resultHex }) });
              const sd = await sr.json();
              if (!sr.ok) throw new Error(sd.error || 'Share submission failed');
              if (sd.accepted) setSharesSubmitted(p => p + 1);
              if (sd.status) {
                setStratumStatus(sd.status);
                if (sd.status.jobId && sd.status.blob) workersRef.current.forEach(wk => wk.postMessage({ type: 'UPDATE_JOB', job: sd.status }));
              }
            } catch (err) {
              console.warn('[mining] Share submission failed:', err.message);
            }
          }
        };
        w.postMessage({ type: 'START', job });
        wList.push(w);
      }
      workersRef.current = wList;
      setIsMining(true);
      addToast('Connected to Stratum pool ' + data.poolHost + ':' + data.poolPort, 'success');
    } catch (err) {
      addToast(err.message, 'error');
    }
  };

  const stopMiningWorkers = () => {
    workersRef.current.forEach(w => { try { w.postMessage({ type: 'STOP' }); w.terminate(); } catch {} });
    workersRef.current = [];
  };

  const stopMining = async () => {
    stopMiningWorkers();
    setIsMining(false);
    setHashrate(0);
    try {
      const res = await fetch('/api/mining/stratum/disconnect', {
        method: 'POST',
        headers: sessionHeaders({ 'Content-Type': 'application/json' })
      });
      setStratumStatus(null);
    } catch {}
    addToast('Disconnected from Stratum pool', 'info');
  };
  return {
    isMining, miningMode, setMiningMode, stratumEndpoint, setStratumEndpoint, stratumStatus, setStratumStatus,
    threads, setThreads, hashrate, totalHashes, sharesSubmitted, minedSessionNum, startMining, stopMining
  };
}
