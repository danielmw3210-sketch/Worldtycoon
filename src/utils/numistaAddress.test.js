import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressProblem, isNumistaMainnetAddress, withdrawProblem } from './numistaAddress.js';

const primary = `S${'1'.repeat(94)}`;
const subaddress = `U${'2'.repeat(94)}`;

test('mainnet primary and subaddresses are accepted after trimming', () => {
  assert.equal(isNumistaMainnetAddress(primary), true);
  assert.equal(isNumistaMainnetAddress(subaddress), true);
  assert.equal(addressProblem(` ${subaddress} `), null);
});

test('withdrawal validation checks positive amount, minimum, and available balance', () => {
  const valid = { address: primary, balance: 2, amount: 1 };
  assert.equal(withdrawProblem(valid), null);
  assert.match(withdrawProblem({ ...valid, amount: 0 }), /greater than 0/);
  assert.match(withdrawProblem({ ...valid, amount: 0.1 }), /Minimum withdrawal/);
  assert.match(withdrawProblem({ ...valid, amount: 3 }), /exceeds/);
  assert.match(withdrawProblem({ ...valid, address: 'invalid' }), /start with S/);
});

test('real U... game deposit subaddress is accepted', () => {
  const real = 'UGM74XJMaxyQWdouZDCxdQfXk2GngMDEm75qESw9QJ6yeZXXosM8a6iHwhzQYiixNb8QQixPHAJ19V98ZrPxfW6P1KqWmQdgp';
  assert.equal(isNumistaMainnetAddress(real), true);
  assert.equal(addressProblem(real), null);
});
