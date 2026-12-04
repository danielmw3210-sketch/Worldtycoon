import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { L2Client } from './client.js';
import { createNode } from '../l2-solana/node.js';
import { registerL2LayerGuard, registerL2ProxyRoutes } from './routes.js';
import { L2GameplayAdapter } from './gameplay.js';
import { generateGridPlots } from '../data/plotGrid.js';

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
  const gameplay = new L2GameplayAdapter({ client });
  const requireSessionUser = req => String(req.headers['x-test-user'] || 'test_player');
  registerL2LayerGuard(app, { requireSessionUser, client, gameplay });
  registerL2ProxyRoutes(app, { requireSessionUser, client, gameplay });
  let l1Writes = 0;
  app.post('/api/plots/:id/claim', () => { l1Writes += 1; });
  app.post('/api/unsupported-game-action', () => { l1Writes += 1; });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const base = `http://127.0.0.1:${server.address().port}`;
  const accountResponse = await fetch(`${base}/api/l2/account`);
  assert.equal(accountResponse.status, 200);
  assert.equal((await accountResponse.json()).address, first.address);
  const blocked = await fetch(`${base}/api/unsupported-game-action`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Game-Layer': 'l2' },
    body: JSON.stringify({ username: 'test_player' })
  });
  assert.equal(blocked.status, 501);
  assert.equal(l1Writes, 0);
});

test('executes plot, NFT and guild actions only in the isolated L2 state', async t => {
  const node = await createNode({
    rpcPort: 0, stratumPort: 0, host: '127.0.0.1', stratumHost: '127.0.0.1',
    dbPath: ':memory:', gameDbPath: ':memory:', slotMs: 30, faucet: true
  }, { serveUi: false });
  t.after(() => node.close());
  node.consensus.start();

  const client = new L2Client({
    rpcUrl: `http://127.0.0.1:${node.rpc.port}`,
    playerSecret: 'c'.repeat(64)
  });
  const gameplay = new L2GameplayAdapter({ client });
  const requireSessionUser = req => String(req.headers['x-test-user'] || 'test_player');
  const app = express();
  app.use(express.json());
  registerL2LayerGuard(app, { requireSessionUser, client, gameplay });
  registerL2ProxyRoutes(app, { requireSessionUser, client, gameplay });
  let l1Writes = 0;
  app.post('/api/plots/:id/claim', () => { l1Writes += 1; });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'content-type': 'application/json', authorization: 'Bearer test', 'X-Game-Layer': 'l2' };
  const account = await client.ensureRegistered('test_player');
  const funding = await client.request('/', {
    method: 'POST',
    body: { jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [account.address, '1000000000000000'] }
  });
  assert.equal(funding.error, undefined);

  const plotId = generateGridPlots()[0].id;
  const claimResponse = await fetch(`${base}/api/plots/${encodeURIComponent(plotId)}/claim`, {
    method: 'POST', headers, body: JSON.stringify({})
  });
  assert.equal(claimResponse.status, 200, await claimResponse.clone().text());
  assert.equal((await claimResponse.json()).success, true);
  const savedPlot = await client.request(`/api/l2/game/docs/plots/${encodeURIComponent(plotId)}`);
  assert.equal(savedPlot.owner, account.address);

  const collectionResponse = await fetch(`${base}/api/l2/actions/collection-create`, {
    method: 'POST', headers: { ...headers, 'X-Game-Layer': 'l1' },
    body: JSON.stringify({ name: 'Test Collection', symbol: 'TEST' })
  });
  assert.equal(collectionResponse.status, 200);
  const collectionTx = await collectionResponse.json();
  const collectionId = collectionTx.result.events.find(event => event.type === 'createCollection').collectionId;

  const mintResponse = await fetch(`${base}/api/l2/actions/nft-mint`, {
    method: 'POST', headers: { ...headers, 'X-Game-Layer': 'l1' },
    body: JSON.stringify({ collectionId, name: 'Test Coin', metadataUri: 'https://example.invalid/coin.json' })
  });
  assert.equal(mintResponse.status, 200);
  const mint = await mintResponse.json();
  assert.ok(mint.nft.mintId);
  assert.equal((await client.request(`/api/l2/game/docs/nfts/${encodeURIComponent(mint.nft.mintId)}`)).owner, account.address);

  const buyer = await client.ensureRegistered('buyer_player');
  const listingResponse = await fetch(`${base}/api/l2/actions/nft-list`, {
    method: 'POST', headers: { ...headers, 'X-Game-Layer': 'l1' },
    body: JSON.stringify({ mintId: mint.nft.mintId, price: '2' })
  });
  assert.equal(listingResponse.status, 200);
  const listing = (await listingResponse.json()).listing;
  const buy = () => fetch(`${base}/api/l2/actions/nft-buy`, {
    method: 'POST',
    headers: { ...headers, 'x-test-user': 'buyer_player', 'X-Game-Layer': 'l1' },
    body: JSON.stringify({ listingId: listing.id })
  });
  const insufficient = await buy();
  assert.equal(insufficient.status, 400);
  assert.equal((await client.request(`/api/l2/game/docs/listings/${encodeURIComponent(listing.id)}`)).status, 'active');
  assert.equal((await client.request(`/api/l2/nft/${encodeURIComponent(mint.nft.mintId)}`)).owner, account.address);
  await client.request('/', {
    method: 'POST',
    body: { jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [buyer.address, '10000000000000'] }
  });
  const bought = await buy();
  assert.equal(bought.status, 200, await bought.clone().text());
  assert.equal((await client.request(`/api/l2/nft/${encodeURIComponent(mint.nft.mintId)}`)).owner, buyer.address);
  assert.equal((await client.request(`/api/l2/game/docs/listings/${encodeURIComponent(listing.id)}`)).status, 'sold');

  const guildResponse = await fetch(`${base}/api/guilds`, {
    method: 'POST', headers, body: JSON.stringify({ name: 'Test Guild', tag: 'TST' })
  });
  assert.equal(guildResponse.status, 200);
  const guildResult = await guildResponse.json();
  assert.equal(guildResult.success, true);
  assert.equal((await client.request(`/api/l2/game/docs/guilds/${guildResult.guild.id}`)).leader, account.address);

  const warResponse = await fetch(`${base}/api/wars`, {
    method: 'POST', headers, body: JSON.stringify({
      attacker: { type: 'guild', id: guildResult.guild.id },
      defender: { type: 'player', id: 'buyer_player' }
    })
  });
  assert.equal(warResponse.status, 200);
  const war = (await warResponse.json()).war;
  const surrenderResponse = await fetch(`${base}/api/wars/${encodeURIComponent(war.id)}/resolve`, {
    method: 'POST',
    headers: { ...headers, 'x-test-user': 'buyer_player' },
    body: JSON.stringify({ resolution: 'surrender', reparations: {} })
  });
  assert.equal(surrenderResponse.status, 200);
  assert.equal((await client.request(`/api/l2/game/docs/wars/${encodeURIComponent(war.id)}`)).status, 'SURRENDERED');
  assert.equal(l1Writes, 0);
});

test('rejects weak player secrets and malformed RPC URLs', () => {
  assert.throws(() => new L2Client({ playerSecret: 'short' }).playerAddress('test_player'), /at least 32/);
  assert.throws(() => new L2Client({ rpcUrl: 'http://user:pass@127.0.0.1:58899' }), /without credentials/);
});
