import { userManager } from './users.js';

export function resolvePlayerRecipient(recipientId) {
  const identifier = String(recipientId || '').trim().replace(/^@/, '');
  const byUsername = userManager.getUser(identifier);
  if (byUsername) return byUsername;

  const byAddress = userManager.findByAddress(identifier);
  if (byAddress) return byAddress;

  const accountIndex = identifier.match(/^(?:account|wallet)?[_:#-]?(\d+)$/i)?.[1];
  return accountIndex == null ? null : userManager.findByAddressIndex(Number(accountIndex), 0);
}
