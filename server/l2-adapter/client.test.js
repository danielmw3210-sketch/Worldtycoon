import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { L2Client } from './client.js';
import { createNode } from '../l2-solana/node.js';
import { registerL2LayerGuard, registerL2ProxyRoutes } from './routes.js';

test('derives stable, distinct L2 player addresses without persisting user data', () => {
  const client = new L2Client({ playerSecret: 'a'.repeat(64) });
  const first = client.playerAddress('test_player');
  assert.match(first, /^numL2_/);
  assert.equal(first, client.playerAddress('TEST_PLAYER'));
  assert.notEqual(first, client.playerAddress('another_player'));
  assert.match(client.playerAddress('test-player.one'), /^numL2_/);
});

test('registers a player on the isolated L2 node idempotently', async t => {
  const node = await createNode({
    rpcPort: 0,
    stratumPort: 0,
    host: '127.0.0.1',
    stratumHost: '127.0.0.1',
    dbPath: ':memory:',
    gameDbPath: ':memory:',
    slotMs: 50
  }, { serveUi: false });
  t.after(() => node.close());
  node.consensus.start();

  const client = new L2Client({
    rpcUrl: `http://127.0.0.1:${node.rpc.port}`,
    playerSecret: 'b'.repeat(64)
  });
  const readyBy = Date.now() + 2000;
  while (Date.now() < readyBy) {
    if ((await client.request('/api/l2/status')).slot > 0) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok((await client.request('/api/l2/status')).slot > 0, 'L2 admin must receive its genesis reward');
  const first = await client.ensureRegistered('test_player');
  const second = await client.ensureRegistered('test_player');

  assert.equal(first.address, second.address);
  assert.equal(first.player.actions, 0);
  assert.equal(second.player.actions, 0);
  assert.equal(first.balanceAtomic, '0');

  const app = express();
  app.use(express.json());
  registerL2LayerGuard(app);
  registerL2ProxyRoutes(app, { requireSessionUser: () => 'test_player', client });
  let l1Writes = 0;
  app.post('/api/plots/:id/claim', () => { l1Writes += 1; });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const base = `http://127.0.0.1:${server.address().port}`;
  const accountResponse = await fetch(`${base}/api/l2/account`);
  assert.equal(accountResponse.status, 200);
  assert.equal((await accountResponse.json()).address, first.address);
  const blocked = await fetch(`${base}/api/plots/UK-0001/claim`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Game-Layer': 'l2' },
    body: JSON.stringify({ username: 'test_player' })
  });
  assert.equal(blocked.status, 501);
  assert.equal(l1Writes, 0);
});

test('rejects weak player secrets and malformed RPC URLs', () => {
  assert.throws(() => new L2Client({ playerSecret: 'short' }).playerAddress('test_player'), /at least 32/);
  assert.throws(() => new L2Client({ rpcUrl: 'http://user:pass@127.0.0.1:58899' }), /without credentials/);
});
