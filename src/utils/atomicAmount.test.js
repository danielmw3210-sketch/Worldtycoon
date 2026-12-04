import test from 'node:test';
import assert from 'node:assert/strict';
import { formatAtomicAmount } from './atomicAmount.js';
import { formatAtomicAmount as formatL2UiAmount } from '../../server/l2-solana/ui/l2-experiment.js';

test('formats 12-decimal token amounts without Number precision loss', () => {
  assert.equal(formatAtomicAmount('1000000000000'), '1.0000');
  assert.equal(formatAtomicAmount('1234567890123'), '1.2346');
  assert.equal(formatAtomicAmount('123456789012345678901'), '123,456,789.0123');
});

test('rejects malformed atomic amounts', () => {
  assert.throws(() => formatAtomicAmount('1.5'), /Invalid atomic amount/);
});

test('L2 hub renders 12-decimal atomic balances with four decimal places', () => {
  assert.equal(formatL2UiAmount('1000000000000'), '1.0000');
  assert.equal(formatL2UiAmount('123456789012345678901'), '123,456,789.0123');
});
