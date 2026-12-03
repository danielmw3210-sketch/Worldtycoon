const BASE58_ADDRESS = /^[sSuU][1-9A-HJ-NP-Za-km-z]{94,105}$/;

// Mainnet primary (S), subaddress (U) and integrated addresses are 95-106 Base58 characters.
export function isNumistaMainnetAddress(address) {
  return BASE58_ADDRESS.test(String(address ?? '').trim());
}

export function addressProblem(address) {
  const value = String(address ?? '').trim();
  if (!value) return 'Enter a recipient Numista address.';
  if (!/^[sSuU]/.test(value)) return 'Address must start with S (primary) or U (subaddress).';
  if (value.length < 95 || value.length > 106) return `Address must be 95-106 characters (currently ${value.length}).`;
  if (!BASE58_ADDRESS.test(value)) return 'Address contains characters that are not valid Base58.';
  return null;
}

export function withdrawProblem({ address, amount, balance, minimum = 0.2, ready = true }) {
  if (!ready) return 'Wallet is not unlocked yet.';
  const addressIssue = addressProblem(address);
  if (addressIssue) return addressIssue;
  const value = Number(amount);
  if (!(value > 0)) return 'Amount must be greater than 0.';
  if (value < minimum) return `Minimum withdrawal is ${minimum.toFixed(4)} NUM.`;
  if (value > Number(balance || 0)) return 'Amount exceeds your unlocked NUM balance.';
  return null;
}
