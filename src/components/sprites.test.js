import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildingSprite, itemSprite, resourceSprite, spritePosition, townSprite, treasureSprite, grandCastleSprite, resourceIcon, metalAssetSprite, SPRITE_SHEETS } from './sprites.js';

test('every configured sprite atlas resolves to a public asset', () => {
  const assets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/assets');
  for (const [name, sheet] of Object.entries(SPRITE_SHEETS)) {
    const file = path.join(assets, sheet.file);
    assert.ok(fs.statSync(file).isFile(), sheet.file);
    const png = fs.readFileSync(file);
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a', `${name} atlas is a PNG`);
    assert.ok(png.readUInt32BE(16) > 0, `${name} atlas has a positive width`);
    assert.ok(png.readUInt32BE(20) > 0, `${name} atlas has a positive height`);
  }
});

test('mapped sprites fall within the dimensions of their configured atlas', () => {
  const mapped = [
    ...['cottage', 'terraced_row', 'townhouse', 'manor', 'villa', 'estate', 'palace',
      'peasant_lodge', 'town_hall', 'motte_and_bailey', 'castle_keep', 'woodcutter',
      'iron_mine', 'tin_mine', 'copper_mine', 'silver_mine', 'gold_mine', 'forge',
      'resource_mint', 'silver_coin', 'gold_coin'].map(type => buildingSprite({ type })),
    ...['wood', 'iron', 'tin', 'copper', 'silver', 'gold'].map(resourceSprite),
    ...['wood', 'iron', 'tin', 'copper', 'silver', 'gold', 'silver_bar', 'gold_bar',
      'silver_coin', 'gold_coin', 'anvil', 'mint_press', 'vault', 'mine_cart'].map(resourceIcon),
    ...['bronze_sword', 'iron_sword', 'bow', 'bronze_mail', 'iron_mail', 'bronze_helmet',
      'iron_helmet', 'levy', 'archer', 'cavalry', 'man_at_arms', 'knight', 'shield',
      'spear', 'iron_bar', 'crown_coin'].map(itemSprite),
    ...['bank', 'market', 'auction_house', 'stock_exchange', 'tavern', 'church',
      'windmill', 'farm', 'barracks', 'stable', 'watchtower', 'harbour', 'armoury',
      'throne_hall', 'library', 'well'].map(townSprite),
    ...['crown', 'coronet', 'signet_ring', 'banner', 'deed_scroll', 'key', 'coin_purse',
      'treasure_chest', 'stock_certificate', 'scales', 'timber', 'grain', 'tools',
      'trebuchet', 'war_drum', 'mining_rig'].map(treasureSprite),
    grandCastleSprite('atlas-grid-test')
  ];

  for (const sprite of mapped) {
    assert.ok(sprite, 'mapped sprite resolves');
    const sheet = SPRITE_SHEETS[sprite.sheet];
    assert.ok(sheet, `sprite atlas ${sprite.sheet} is configured`);
    const [col, row] = sprite.position;
    assert.ok(Number.isInteger(col) && col >= 0 && col < sheet.cols);
    assert.ok(Number.isInteger(row) && row >= 0 && row < sheet.rows);
  }
});

test('settlement artwork follows the level 5 and level 10 milestones', () => {
  assert.deepEqual(buildingSprite({ type: 'peasant_lodge', level: 4 }).position, [2, 1]);
  assert.deepEqual(buildingSprite({ type: 'peasant_lodge', level: 5 }).position, [3, 1]);
  assert.deepEqual(buildingSprite({ type: 'peasant_lodge', level: 10 }).position, [4, 1]);
});

test('resources, equipment, and metal outputs use their matching atlas cells', () => {
  for (const resource of ['wood', 'iron', 'tin', 'copper', 'silver', 'gold']) {
    assert.ok(resourceSprite(resource), resource);
  }
  for (const item of ['levy', 'archer', 'cavalry', 'bronze_sword', 'iron_sword', 'bow', 'bronze_mail', 'iron_mail', 'bronze_helmet', 'iron_helmet']) {
    assert.ok(itemSprite(item), item);
  }
  assert.equal(spritePosition(buildingSprite({ type: 'silver_coin' })), '50% 100%');
  assert.equal(spritePosition(buildingSprite({ type: 'gold_coin' })), '75% 100%');
  assert.equal(spritePosition(itemSprite('cavalry')), `${100 / 3}% ${200 / 3}%`);
  assert.equal(buildingSprite({ type: 'unknown' }), null);
  assert.equal(spritePosition(townSprite('well')), '100% 100%');
  assert.equal(spritePosition(itemSprite('crown_coin')), '100% 100%');
  assert.equal(townSprite('unknown'), null);
});

test('grand castle and treasure sprites', () => {
  assert.deepEqual(grandCastleSprite('plot-1'), grandCastleSprite('plot-1'));
  assert.equal(grandCastleSprite('x').sheet, 'castle');
  assert.equal(spritePosition(treasureSprite('mining_rig')), '100% 100%');
  assert.equal(treasureSprite('nope'), null);
});

test('resource atlas icons and metal asset sprites', () => {
  assert.equal(spritePosition(resourceIcon('mine_cart')), '100% 100%');
  assert.deepEqual(metalAssetSprite('gold', 'bar'), resourceIcon('gold_bar'));
  assert.deepEqual(metalAssetSprite('silver', 'coin'), resourceIcon('silver_coin'));
});
