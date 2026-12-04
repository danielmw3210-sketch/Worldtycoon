# Mining limitations and blockchain-side requirements

The project is experimental and targets Numista mainnet, with simulation and
testnet available separately.

## Current behavior

- The built-in Stratum server ([`server/mining/stratumServer.js`](./server/mining/stratumServer.js))
  starts with the backend (set `NUMISTA_DISABLE_STRATUM=1` to skip). It listens on
  `NUMISTA_STRATUM_PORT` (default 3333).
- Every share is verified server-side with RandomX
  ([`server/mining/shareVerifier.js`](./server/mining/shareVerifier.js)) against the
  daemon's block template, with per-job duplicate-nonce rejection. Share
  difficulty is `NUMISTA_SHARE_DIFFICULTY` (default 100). A hash that meets network
  difficulty is submitted with `submit_block`.
- PPLNS credit is split from the verified share window only after the block has
  `NUMISTA_PAYOUT_CONFIRMATIONS` confirmations (default 10) and is not orphaned.
  Payout balances are zeroed before sending and restored if the send fails.
- Logins must be a valid Numista address; there is no treasury fallback.
- The browser connects through the bridge, which only allows the built-in pool
  (127.0.0.1 on the Stratum port). External pools are rejected.
- The legacy `/api/mining/job` and `/api/mining/submit` APIs return HTTP 503 by design.

## Remaining limitations

- Tested only against a mock daemon ([`server/test-stratum.mjs`](./server/test-stratum.mjs));
  it has not been run against a live Numista daemon.
- RandomX cache initialisation blocks the event loop for about 5 seconds on each seed change.
- Pool state is a JSON file (`server/data/pplnsStratum.json`).

## GPU Stratum sidecar and Crown Coin bridge

- The independent GPU-friendly SHA-256 Stratum listener starts alongside CPU
  RandomX Stratum on `GPU_STRATUM_PORT` (default 3334); set
  `GPU_STRATUM_ENABLED=0` to disable it. `GPU_STRATUM_TARGET_BLOCK_SECONDS`
  defaults to 600 (clamped to 300–600 seconds), and
  `GPU_STRATUM_BLOCK_DIFFICULTY` sets its initial game-side block difficulty.
- GPU sidecar blocks are not monerod blocks and are never submitted to
  `submit_block`. They use the latest confirmed Numista block hash plus the GPU
  nonce and Numista height for a deterministic Crown Coin rarity roll. A
  successful block queues a unique collectible asset for minting; it does not
  inscribe arbitrary `tx_extra`, which this project's wallet RPC interface does
  not support.
- Melting transfers the verified Crown Coin collectible into the Crown
  Treasury before crediting sNUM/gNUM. Withdrawals spend pegged balances and
  transfer a locked collectible back after chain confirmation. These balances
  are backed by locked digital Crown Coin assets, not audited physical metal
  reserves or a promise of redemption for bullion.
- The listener's raw TCP port must be reachable to GPU miners. GPU pool state
  is stored in `server/data/gpuStratum.json` (or `GPU_STRATUM_FILE`).
- In the mining modal, choose **GPU SHA-256** and configure a Stratum V1
  SHA-256 miner with the displayed `host:port` endpoint. Use your Worldtycoon
  username or player receive address as the login; an optional `.worker-name`
  suffix distinguishes rigs, and the password can be `x`. The UI host is a
  convenience only: remote miners must use a server-reachable hostname/IP and
  the operator must expose the configured TCP port. If GPU stats report the
  sidecar unavailable, contact the server operator. This sidecar pays game
  Crown Coin collectibles, not native NUM or monerod block rewards.

## NUM quote note

The GBP exchange setting in `server/config.js` is the GBP cost per NUM used by
the quote endpoint. It is `0.025`, so Â£1 quotes as 40 NUM. Stripe Checkout is
implemented behind environment gates. Order completion is driven only by a
signed Stripe webhook; the legacy client completion route is disabled. Live
checkout requires explicit operator flags, `NUMISTA_NETWORK=mainnet`, and a live
chain connection. Live payments must remain disabled until mainnet and treasury
inventory are verified and the operational review is complete.
