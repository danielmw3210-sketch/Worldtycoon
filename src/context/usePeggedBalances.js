import { useCallback, useEffect, useState } from 'react';

const EMPTY = { sNUM: 0, gNUM: 0 };

export default function usePeggedBalances(token, intervalMs = 15000) {
  const [balances, setBalances] = useState(EMPTY);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!token) { setBalances(EMPTY); setError(''); return EMPTY; }
    try {
      const response = await fetch('/api/coins/pegged-balances', { headers: { Authorization: `Bearer ${token}` } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load pegged balances');
      const next = { sNUM: Number(data.balances?.sNUM) || 0, gNUM: Number(data.balances?.gNUM) || 0 };
      setBalances(next);
      setError('');
      return next;
    } catch (requestError) {
      setError(requestError.message || 'Could not load pegged balances');
      return null;
    }
  }, [token]);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, intervalMs);
    return () => clearInterval(timer);
  }, [refresh, intervalMs]);

  return { balances, error, refresh };
}
