const PRIMARY_ADDRESS_RE = /^S[1-9A-HJ-NP-Za-km-z]{49,119}$/;

export function isPrimaryMiningAddress(address) {
  return typeof address === 'string' && PRIMARY_ADDRESS_RE.test(address.trim());
}
