export function formatAtomicAmount(value, decimals = 12, fractionDigits = 4) {
  const raw = String(value ?? '0');
  if (!/^-?\d+$/.test(raw) || !Number.isInteger(decimals) || decimals < 0 ||
      !Number.isInteger(fractionDigits) || fractionDigits < 0 || fractionDigits > decimals) {
    throw new Error('Invalid atomic amount');
  }

  const atomic = BigInt(raw);
  const negative = atomic < 0n;
  const absolute = negative ? -atomic : atomic;
  const scale = 10n ** BigInt(decimals);
  const displayScale = 10n ** BigInt(fractionDigits);
  const rounded = (absolute * displayScale + scale / 2n) / scale;
  const whole = (rounded / displayScale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = fractionDigits
    ? `.${String(rounded % displayScale).padStart(fractionDigits, '0')}`
    : '';
  return `${negative ? '-' : ''}${whole}${fraction}`;
}
