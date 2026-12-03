const inFlightCredits = new Set();

export function tryAcquireNativeCreditLock(username) {
  const key = String(username || '').trim().toLowerCase();
  if (!key) throw new Error('Username is required for native credit coordination');
  if (inFlightCredits.has(key)) return null;

  inFlightCredits.add(key);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inFlightCredits.delete(key);
  };
}
