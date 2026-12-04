// Worldtycoon L2 game backend: a rules-agnostic, state-committed action + document store.
// The existing Worldtycoon engine owns the gameplay rules. This program only records every action as a
// transparent L2 transaction and keeps the resulting documents (plots, items, guilds, ...) in the isolated
// game store (l2GameState.sqlite), which is folded into the L2 Merkle state root that gets anchored to L1.
//
// Authority model: a document is writable by its `owner` or by the game authority (the L2 treasury key,
// which the Worldtycoon server holds). Players can sign their own moves, or the game server can relay them.
export const NS_RE = /^[a-z][a-z0-9_]{1,31}$/;
export const ID_RE = /^[A-Za-z0-9:_.-]{1,96}$/;
const MAX_DOC_BYTES = 4096;
const MAX_PATCH_OPS = 32;

const dockey = (ns, id) => `doc/${ns}/${id}`;
const actkey = (player, seq) => `act/${player}/${String(seq).padStart(12, '0')}`;

export function worldtycoonProgram(rt, type, a, ctx, fail) {
  const g = rt.game;
  const authority = rt.chain.treasury;
  const ev = (e) => ctx.events.push({ game: true, ...e });
  const isAuthority = () => ctx.signers.has(authority);

  switch (type) {
    case 'register': {
      if (!ctx.signers.has(a.player) && !isAuthority()) fail('register must be signed by the player or the game authority');
      if (g.get(`gp/${a.player}`)) fail('already registered');
      g.put(`gp/${a.player}`, { address: a.player, name: String(a.name ?? '').slice(0, 24), joinedSlot: ctx.slot, actions: 0 });
      ev({ type: 'register', player: a.player });
      break;
    }
    case 'action': {
      // { player, action, payload, patch: [{ ns, id, doc | null }] }
      if (!ctx.signers.has(a.player) && !isAuthority()) fail('action must be signed by the player or the game authority');
      const p = g.get(`gp/${a.player}`);
      if (!p) fail('player is not registered in the L2 game world');
      if (!/^[A-Za-z0-9_./-]{1,64}$/.test(a.action ?? '')) fail('bad action name');
      const patch = a.patch ?? [];
      if (!Array.isArray(patch) || patch.length > MAX_PATCH_OPS) fail('bad patch');
      const transfers = a.transfers ?? [];
      if (!Array.isArray(transfers) || transfers.length > 8) fail('bad transfers');
      if (transfers.length && !isAuthority()) fail('only the game authority may relay game transfers');
      for (const transfer of transfers) {
        if (!transfer || typeof transfer.from !== 'string' || typeof transfer.to !== 'string' ||
            !/^(L2-NUM|sNUM|gNUM)$/.test(transfer.mint ?? '') || !/^\d+$/.test(String(transfer.amount ?? ''))) {
          fail('bad game transfer');
        }
        const amount = BigInt(transfer.amount);
        if (amount <= 0n) fail('game transfer amount must be positive');
        if (transfer.mint === 'L2-NUM') {
          rt.debit(transfer.from, amount);
          rt.credit(transfer.to, amount);
        } else {
          if (!rt.store.get(`mint/${transfer.mint}`)) fail('unknown game token');
          const current = rt.tokBal(transfer.mint, transfer.from);
          if (current < amount) fail(`insufficient ${transfer.mint} balance`);
          rt.setTokBal(transfer.mint, transfer.from, current - amount);
          rt.setTokBal(transfer.mint, transfer.to, rt.tokBal(transfer.mint, transfer.to) + amount);
        }
        ev({ type: 'game_transfer', ...transfer, amount: amount.toString() });
      }
      const nftSwaps = a.nftSwaps ?? [];
      if (!Array.isArray(nftSwaps) || nftSwaps.length > 4) fail('bad NFT swaps');
      if (nftSwaps.length && !isAuthority()) fail('only the game authority may relay NFT swaps');
      for (const swap of nftSwaps) {
        rt.programs.MetaplexNft.call(rt, 'gameSwap', swap, ctx);
      }
      for (const op of patch) {
        if (!NS_RE.test(op.ns ?? '') || !ID_RE.test(op.id ?? '')) fail('bad document key');
        const key = dockey(op.ns, op.id);
        const ownerKey = `doc-owner/${op.ns}/${op.id}`;
        const existing = g.get(key);
        const existingOwner = g.get(ownerKey)?.address ?? existing?.owner;
        if (existing && existingOwner !== a.player && !isAuthority()) fail(`not the owner of ${op.ns}/${op.id}`);
        if (op.doc === null) {
          g.del(key);
          g.del(ownerKey);
        } else {
          if (!op.doc || typeof op.doc !== 'object' || JSON.stringify(op.doc).length > MAX_DOC_BYTES) fail('bad document');
          const owner = typeof op.doc.owner === 'string' && op.doc.owner
            ? op.doc.owner
            : existingOwner ?? a.player;
          g.put(ownerKey, { address: owner });
          g.put(key, {
            ...op.doc,
            ...(Object.hasOwn(op.doc, 'owner') ? {} : { owner }),
            updatedSlot: ctx.slot
          });
        }
      }
      if (JSON.stringify(a.payload ?? null).length > MAX_DOC_BYTES) fail('payload too large');
      p.actions += 1;
      g.put(`gp/${a.player}`, p);
      g.put(actkey(a.player, p.actions), { action: a.action, payload: a.payload ?? null, slot: ctx.slot, epoch: ctx.epoch, patched: patch.length });
      ev({ type: 'game_action', player: a.player, action: a.action, seq: p.actions });
      break;
    }
    case 'mintAssetNft': {
      // The game engine decides what is mintable; the NFT's own ownership/royalty rules are enforced by L2.
      ctx.require(authority);
      const nft = rt.mintNftInternal({
        collectionId: rt.gameCollectionId, owner: a.owner, metadataUri: a.metadataUri ?? '',
        attributes: a.attributes ?? {}, name: a.name, creatorNonce: a.nonce ?? ctx.slot,
      });
      ev({ type: 'mintAssetNft', mintId: nft.mintId, owner: a.owner });
      break;
    }
    default:
      fail(`Worldtycoon: unknown instruction ${type}`);
  }
}

// ---------- read API used by /api/l2/game/* ----------
export const gameQueries = {
  player: (rt, addr) => rt.game.get(`gp/${addr}`),
  players: (rt) => rt.game.list('gp/').map(([, v]) => v),
  docs: (rt, ns, owner) => rt.game.list(`doc/${ns}/`)
    .map(([k, v]) => ({ id: k.slice(`doc/${ns}/`.length), ...v })).filter((d) => !owner || d.owner === owner),
  doc: (rt, ns, id) => rt.game.get(dockey(ns, id)),
  namespaces: (rt) => [...new Set(rt.game.list('doc/').map(([k]) => k.split('/')[1]))],
  actions: (rt, player, limit = 50) => rt.game.list(`act/${player}/`).slice(-limit)
    .map(([k, v]) => ({ seq: Number(k.split('/')[2]), ...v })).reverse(),
};
