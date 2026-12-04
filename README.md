# Worldtycoon

Worldtycoon is a UK land, settlement, economy, diplomacy, and warfare strategy
game. Claim plots, develop settlements, gather resources, craft equipment,
build armies, form guilds, and contest territory. The project includes a
React/Vite frontend, Express game server, Numista asset integration, browser
mining, and Windows desktop apps.

The game can run against a local simulated chain for development and tests, or
use a compatible Numista node and wallet RPC when explicitly configured for
live mainnet or testnet operations. Simulation does not create real blockchain
transactions. The currently configured hosted game is
<https://me.tail6f9a35.ts.net:10000>; verify the active server URL before
building an online desktop installer.

## Game systems

- **Land and settlements:** Explore the seeded UK grid of 3,500 plots by
  default. Claim a deed, collect property income, and upgrade a Peasant Lodge
  through level 10. Level 5 becomes a Motte-and-Bailey; level 10 becomes a
  player-owned Castle Keep.
- **Resources and construction:** Every claimed plot produces free wood.
  Build resource structures, a Forge, Resource Mint, Barracks, or Stable.
  Resource stockpiles are held per plot and support crafting and minting.
- **Equipment and armies:** Forge weapons, armor, and helmets; equip soldiers;
  purchase peerage to recruit troops; then march, fight, besiege, and capture
  territory. Hostile marches require an active war and a confirmed silver
  payroll.
- **Guilds and diplomacy:** Create guilds with roles, shared treasuries, and
  guild power. Peace, Joint Attack, and Trade/Tribute treaties have block-height
  deadlines and collateral. Treaty breaches and missed obligations settle
  according to their terms. Guild treasuries accept NUM, sNUM, and gNUM;
  belligerents can dispatch armies to opposing territory from the War Room,
  inspect war-scoped battle logs, and include NUM or pegged-asset reparations
  when surrender is accepted. A surrender may specify one reparations asset;
  NUM settlement waits for chain confirmation, while pegged transfers settle
  immediately.
- **Markets and finance:** List plots for direct sale, bid in asset auctions,
  manage NUM deposits and interest, trade whole stock shares, or list and buy
  sNUM/gNUM using NUM.
- **Coins and pegged assets:** View native NUM, sNUM, and gNUM balances in the
  wallet and Coin Collection. Owned GPU-minted Crown Coins can be melted into
  their displayed rarity-pegged sNUM/gNUM value; pegged balances can also be
  used to mint available Crown Coins. Player transfers and guild treasuries
  support sNUM and gNUM.
- **Numista and desktop:** Use the browser RandomX miner and configured PPLNS
  Stratum pool, or connect a SHA-256 GPU miner to the GPU Stratum sidecar for
  game Crown Coin rewards. The Windows All-in-One app provides Game, Node,
  Mining, Wallet, and Explorer tabs; the online installer connects to a shared
  hosted game.
- **Assets and artwork:** Confirmed deeds, equipment, resource/metal assets,
  and battle reports can be represented on chain where supported. Six local
  sprite atlases supply settlement, resource, troop, equipment, and treasure
  artwork.

## Land and settlement progression

The default grid is 50 columns by 70 rows. Plot names, locations, rarity, and
base prices are generated deterministically from the configured seed.

| Rarity | Generation weight | Base price |
| --- | ---: | ---: |
| Common | 40% | 50 NUM |
| Uncommon | 25% | 500 NUM |
| Rare | 15% | 5,000 NUM |
| Super Rare | 8% | 50,000 NUM |
| Epic | 5% | 500,000 NUM |
| Legendary | 4% | 5,000,000 NUM |
| Mythic | 2% | 50,000,000 NUM |
| Transcendent | 1% | 500,000,000 NUM |

| Settlement level | Form and milestone | Structure slots |
| ---: | --- | ---: |
| 1-4 | Peasant Lodge | 1-4 |
| 5-9 | Motte-and-Bailey (level 5: 500 max integrity) | 5-9 |
| 10 | Castle Keep (1,000 max integrity) | 10 |

The starting plot has 100 maximum integrity; level 5 and level 10 milestones
raise maximum integrity to 500 and 1,000 respectively. Each level unlocks one
additional structure slot. A structure type can only be built once on a plot.

Income starts at `plot price / 1,440 hours * 0.2`, rounded to four decimal
places, and multiplies by 1.25 with each settlement level. Each upgrade costs
`plot price * 0.4 * current level`. The table shows the resulting progression
for a 50 NUM Common plot; other plot prices scale proportionally.

| Level | Upgrade cost to this level | Cumulative upgrade spend | Income per hour |
| ---: | ---: | ---: | ---: |
| 1 | - | 0 NUM | 0.0069 NUM |
| 2 | 20 NUM | 20 NUM | 0.0086 NUM |
| 3 | 40 NUM | 60 NUM | 0.0108 NUM |
| 4 | 60 NUM | 120 NUM | 0.0135 NUM |
| 5 | 80 NUM | 200 NUM | 0.0168 NUM |
| 6 | 100 NUM | 300 NUM | 0.0211 NUM |
| 7 | 120 NUM | 420 NUM | 0.0263 NUM |
| 8 | 140 NUM | 560 NUM | 0.0329 NUM |
| 9 | 160 NUM | 720 NUM | 0.0411 NUM |
| 10 | 180 NUM | 900 NUM | 0.0514 NUM |

Uncollected property income is capped at 24 hours. Common-plot level 10
therefore accrues at most about 1.2336 NUM before collection.

## Structures and resource production

| Structure | Base production | Build cost |
| --- | ---: | ---: |
| Settlement Forge | - | 12 wood + 2 iron |
| Resource Mint | - | 12 wood + 2 iron |
| Barracks | - | 20 wood + 4 iron |
| Stable | - | 24 wood + 6 iron |
| Woodcutter Camp | 15 wood/hour | 10 wood |
| Iron Mine | 8 iron/hour | 12 wood |
| Tin Mine | 7 tin/hour | 12 wood |
| Copper Mine | 6 copper/hour | 12 wood |
| Silver Mine | 3.5 silver/hour | 16 wood + 2 iron |
| Gold Mine | 2 gold/hour | 20 wood + 4 iron |

Mine and Woodcutter output is multiplied by settlement level; structures are
currently built at level 1. Every claimed plot also produces 5 wood/hour.
Storage capacity is 250
units of each resource per settlement level, and offline production catch-up
is capped at 72 hours. Legacy deposit values do not limit production. The
default starting stockpile is 24 wood and 6 iron. These are game rates, not
real-world extraction rates.

## Crafting, troops, and warfare

A Forge is required to craft or repair equipment. Crafting consumes the
materials listed below. Combat can damage equipment; repairs restore full
durability at a resource cost based on the item's wear.

| Equipment | Slot | Attack | Defense | HP bonus | Durability | Crafting cost |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Bronze Sword | Weapon | 4 | - | - | 80 | 2 wood + 1 tin + 1 copper |
| Iron Sword | Weapon | 7 | - | - | 120 | 2 wood + 2 iron |
| War Bow | Weapon | 3 | - | - | 70 | 3 wood |
| Bronze Mail | Armor | - | 4 | +15 | 100 | 2 wood + 2 tin + 2 copper |
| Iron Mail | Armor | - | 7 | +25 | 140 | 2 wood + 4 iron |
| Bronze Helmet | Helmet | - | 2 | +8 | 60 | 1 wood + 1 tin + 1 copper |
| Iron Helmet | Helmet | - | 3 | +12 | 90 | 1 wood + 2 iron |

Peerage is required before recruiting troops. Archers require a Barracks and
cavalry require a Stable. Recruitment is limited to 1-100 soldiers per order.

| Troop | NUM per soldier | Required building | HP | Attack | Defense | Speed |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| Levy Spearman | 1 | - | 100 | 6 | 2 | 1 |
| Bowman | 3 | Barracks | 75 | 8 | 1 | 1 |
| Light Cavalry | 8 | Stable | 130 | 12 | 5 | 2 |

| Peerage | NUM cost |
| --- | ---: |
| Baron / Baroness | 10 |
| Viscount / Viscountess | 25 |
| Earl / Countess | 50 |
| Marquess / Marchioness | 100 |
| Duke / Duchess | 250 |
| Sovereign Elector | 500 |

Soldiers consume 0.1 wood/hour from their home plot; when upkeep cannot be
paid, they accumulate arrears and gradually lose health. A hostile march costs
0.01 fine grams of player-issued silver per soldier per tile, paid and
confirmed before the army departs. Sieges resolve every five minutes. Plot
repairs cost 10 wood + 2 iron and restore up to 250 integrity, capped at the
plot's maximum.

## Economy, markets, and chain units

| System | Current default |
| --- | --- |
| Town Hall tax | 3.5% |
| Secondary-market sale tax | 5% |
| Stock trading | Whole shares; 1.5% broker fee and 1% tax on trades |
| Bank | 9.2% base annual interest rate |
| Guild founding | 25 NUM by default (`NUMISTA_GUILD_FOUNDING_FEE_NUM`) |
| NUM transfer network fee | Flat 0.05 NUM |
| Silver asset mint fee | 0.08 NUM per gram |
| Gold asset mint fee | 1.25 NUM per gram |
| Live Crown Treasury reward | 0.25 NUM per confirmed block (configurable) |
| PPLNS pool fee | 2% of rewards (configurable) |
| PPLNS share window | 1,000 shares (configurable) |
| Mining payout threshold | 0.25 NUM |
| Fallback mining round reward | 50 NUM when a block template has no expected reward |
| Auction duration | 1-168 hours |
| Auction minimum starting bid | 0.05 NUM |
| Direct plot-sale minimum | 1 NUM |

Payment quote defaults are separate from the GBP launch-reference estimate and
are not live market or redemption prices:

| Quote currency | Price for 1 NUM |
| --- | ---: |
| GBP | 0.025 GBP |
| EUR | 0.52 EUR |
| USD | 0.58 USD |
| USDT | 0.58 USDT |
| XMR | 0.0035 XMR |

The auction house supports plots, minted pre-1920 coins, and peerage titles.
Direct plot listings and auctions are implemented; a generalized order book
with matching and cancellation is not. Marketplace taxes apply to confirmed
secondary-market sales.

The game asset layer represents 1 NUM as 1,000 integer units (0.001 NUM
precision). The native Numista wallet uses 12 decimal atomic units per NUM.
Resource assets use 1,000 chain units per resource unit; silver and gold
coin/bar assets are denominated in fine grams. Resource Mint buildings can
issue stored resources and plot metal; resource and metal asset issuance is
disabled on mainnet.

The admin dashboard reports aggregate base/asking plot prices and a configurable
GBP launch-reference estimate. In the default simulated E2E world, the base
plot total is 22,305,168,400 NUM (about GBP 5,576,292,100 at the 0.25 GBP/NUM
reference). This is a nominal calculation, not market value, liquidity,
collateral, or a redemption promise.

## Mining, blockchain, and desktop apps

- Browser mining uses a RandomX worker and can connect to the built-in PPLNS
  Stratum pool or another configured endpoint. The pool uses the rates above;
  actual block rewards come from the connected node when available. The legacy
  REST mining-job/share endpoints remain disabled.
- GPU mining uses a separate SHA-256 Stratum listener (default TCP port `3334`)
  and is shown alongside the CPU miner in the Mining view. The GPU stats and
  block-winner feed are available there; successful GPU blocks mint random
  Crown Coin collectibles that can back sNUM or gNUM. GPU blocks are game-side
  rewards: they are not submitted to the Numista daemon and do not pay native
  NUM. Remote miners need a server-reachable hostname/IP and the configured
  port exposed by the operator. See
  [Mining limitations](./MINING_LIMITATIONS.md) for miner setup, environment
  settings, and operational caveats.
- The Coin Collection includes a Treasury Vault and sNUM/gNUM marketplace.
  Melting or minting shows the coin's exact pegged value before confirmation.
  Pegged assets can also be sent from the wallet and contributed to or
  withdrawn from guild treasuries; direct plot and auction payments remain
  separate marketplace features.
- The Windows **Online Installer** connects to a shared hosted game. The
  **All-in-One Desktop App** adds Game, Node, Mining, Wallet, and Explorer tabs,
  local wallet creation/opening, confirmed NUM sends, and solo mining after the
  local node synchronizes. It checks for Stratum port conflicts at startup and
  reports whether the GPU sidecar port is accepting connections.
- The game supports `simulate`, `live`, `auto`, and `off` chain modes. See
  [Chain modes](#chain-modes) for their behavior and mainnet requirements.
- The administrator dashboard shows chain readiness, in-game/native NUM supply
  and treasury balances, and plot price estimates. Browser, settlement,
  equipment, and treasure artwork is bundled in `public/assets`.

Live operations require a compatible Numista daemon and authenticated wallet
RPC. Keep both services private. Mainnet configuration and asset identity are
validated before chain operations are enabled; simulation is for development
and testing only.

## 🧪 Experimental Testnet: Solana-Style Layer-2 (Fast Mode) & L1 Privacy Bridge

> **Status: proposed experimental design, not implemented in this checkout.**
> The L2 runtime, UI flag/API routing, validators, bridge, ports, and commands
> below are a target specification only. No `server/l2-solana/` runtime,
> `scripts/start-l2-testnet.sh`, or L2 test runner is present here. Do not treat
> these instructions as a running testnet, a live bridge, or production-ready
> consensus.

### Dual-layer game modes

The planned client will let players choose between two distinct execution
layers:

| Mode | Intended behavior |
| --- | --- |
| **L1 Privacy Mode** | Classic Numista Layer 1, using stealth addresses and RingCT for private on-chain transfers. |
| **L2 Fast Solana Mode** | Experimental, transparent `numL2_...` accounts with approximately one-second slots and instant game-layer finality. The goal is parity for plots, economy, guilds, wars, marketplace, and NFTs. |

The L2 mode is intended for fast gameplay and is separate from Numista L1
privacy. L2 account activity is transparent; it does not inherit L1 stealth
address or RingCT privacy. Full gameplay parity and instant finality are design
goals, not verified behavior in this checkout.

The planned frontend opt-in is the Vite build-time flag
`VITE_ENABLE_L2_EXPERIMENT=true` (for example, in a local `.env.local` file).
When enabled, L2 API requests are intended to carry the
`X-Game-Layer: l2` header so the server can route them to the L2 runtime. Neither
the flag nor the header routing is currently implemented.

### Solana-style runtime, programs, NFTs, and tokenomics

The proposed runtime is organized around these built-in programs:

| Program | Planned responsibility |
| --- | --- |
| `SystemProgram` | L2 account creation and native `L2-NUM` transfers. |
| `TokenProgram` | `L2-NUM`, `sNUM`, and `gNUM` token balances and transfers. |
| `MetaplexNftProgram` | NFT minting, metadata, programmable collections, and 10% creator royalties. |
| `WorldtycoonGameProgram` | Game state and actions for plots, economy, guilds, wars, marketplace, and game assets. |

The target slot cadence is **1 second**. The proposed genesis policy credits
**10 L2-NUM per block to the genesis administrator**; this is L2 issuance, not
native NUM mined on Numista L1. L2-to-L1 withdrawals must be capped by verified
L1 backing, so unbacked L2 issuance cannot authorize withdrawals that drain L1
liquidity. These programs, issuance rules, and withdrawal controls are not yet
available to run or audit.

### Hybrid consensus: stake validators and GPU checkpoint provers

The intended consensus model combines:

- **Proof of Stake:** Validators stake L2-NUM and participate in slot
  finalization through `stake_deposit`, `stake_delegate`, and `stake_unstake`.
- **GPU checkpoint proofs:** GPU miners connect to the planned
  `stratum+tcp://<host>:3335` endpoint to seal epoch checkpoints and earn
  Proof-of-GPU-Work Numista NFT drops.

This design separates fast slot finality from GPU-produced epoch checkpoints.
The staking instructions, validator implementation, Stratum listener, and NFT
rewards are not present in this checkout.

### L1 privacy ↔ L2 transparency bridge and state anchoring

The proposed two-way bridge is intended to provide:

1. **Shielded L1 → L2 deposits:** Players deposit through Numista payment-ID
   integrated addresses, then receive the corresponding transparent L2
   balance after the deposit is verified.
2. **L2 → L1 withdrawals:** Players request a withdrawal from L2 and receive
   Numista L1 funds at a stealth address, subject to the verified-backing cap.
3. **State anchoring:** Periodic L2 Merkle state roots are anchored to Numista
   L1 under the planned **Hardfork v2** integration.

The bridge, payment-ID deposit flow, stealth withdrawal flow, Merkle anchoring,
and Hardfork v2 integration are design requirements only; no live or testnet
bridge is available in this repository.

### Isolated testnet ports and quick start

The planned testnet port allocation is:

| Service | Planned port |
| --- | ---: |
| L1 fork testnet P2P | `58080` |
| L1 fork RPC | `58081` |
| L2 Solana-style RPC / WebSocket | `58899` |
| L2 GPU Stratum | `3335` |

These are intended to be isolated from the existing live-mainnet configuration:
Numista ports `48080`–`48083` and the existing GPU Stratum port `3334` must
remain untouched. The testnet ports are not currently bound by this checkout.

The planned launch and test commands are:

```bash
./scripts/start-l2-testnet.sh
node server/l2-solana/test-solana-l2.mjs
```

Both referenced files are currently absent, so these commands will not run
until the L2 testnet implementation and its tests are added.

## Project structure

- `server/index.js` configures the app, webhook, shared helpers, and startup.
  Other API endpoints are grouped by feature in `server/routes/`.
- `server/data/store.js` owns game state, persistence, simulation, and job
  settlement. Settlement, marketplace, economy, coin, resource, equipment,
  and military methods are composed from modules in `server/data/`.
- `server/numista/`, `server/mining/`, and `server/payment/` contain the chain,
  mining, and payment integrations.
- `src/components/` contains the game UI; `src/context/GameContext.jsx` shares
  game state, and `src/context/useMining.js` owns the browser mining lifecycle.

## Requirements

- Node.js **22.5 or later** (see `package.json`).
- npm.
- For live chain transactions: a synchronized Numista daemon on the configured network with the
  required asset RPCs and an accessible, authenticated wallet RPC.
- For local simulation: no external Numista node is required.

## Run locally

1. Install dependencies and create a local environment file:

   ```sh
   npm ci
   cp .env.example .env
   ```

2. Edit `.env` and set:

   ```dotenv
   NUMISTA_CHAIN_MODE=simulate
   NUMISTA_SESSION_SECRET=replace-with-a-long-random-secret
   NUMISTA_ADMIN_PASSWORD=replace-with-a-different-long-random-secret
   ```

   Production startup requires `NUMISTA_SESSION_SECRET`; use a unique random
   value and keep it private. Set `NUMISTA_ADMIN_PASSWORD` to a unique secret
   to bootstrap the configured administrator account. Without it, no default
   admin is created and admin privileges are disabled. `password123` is
   rejected in live mode.

   Keep `.env`, wallet login files, wallet credentials, and private keys out of
   source control. `.env` is ignored by Git.

3. Start the backend and frontend in separate terminals:

   ```sh
   npm run server
   ```

   ```sh
   npm run dev
   ```

4. Open <http://localhost:5173>. Vite proxies `/api` requests to the backend on
   port 3001. The backend also serves the built frontend from `dist/` when
   available.

On Windows, `launch.bat` / `run-game.ps1` start both services. They use the
project-local `.env` settings loaded by the backend. The full-game and
server-only Windows launchers build the frontend before starting the backend,
so port 3001 does not serve an old `dist/` after a source update. For other
launch methods, run `npm run build` after updating the source and before
starting or restarting the server.

Deploy the current source, including `public/assets`, to the machine behind a
funnel before building there; a build in another checkout does not update that
machine. Verify `/assets/building-atlas.png` returns an image, not the app's
HTML, and check that the funnel and local server serve the expected build.
Existing services may need to be restarted; do not reset game or chain data.

### Chain modes

Set `NUMISTA_CHAIN_MODE` before starting the backend:

| Mode | Behavior |
| --- | --- |
| `simulate` | Uses a local simulated chain and confirmation queue. Intended for development and tests; it does not create real Numista transactions. |
| `live` | Requires a compatible Numista daemon and wallet RPC on the configured network. If the required services or asset methods are unavailable, chain operations remain disabled. |
| `auto` | Probes the live services and uses them only when ready; otherwise chain operations remain disabled. It does not silently switch to simulation. |
| `off` | Disables chain operations. |

The default chain mode is `live` and the default network is `mainnet`.
Mainnet requires explicit private daemon and wallet RPC URLs, issuer identity
and wallet, treasury username and address, and NUM currency asset ID. The
daemon must report mainnet and confirm synchronization, and the configured NUM
asset must match the expected metadata. Missing or mismatched settings leave
chain operations disabled. Set `NUMISTA_NETWORK=testnet` explicitly for a
separate testnet deployment.

Keep both RPCs on loopback or another private, access-controlled network. Do not
expose wallet RPC or unrestricted daemon RPC to the public internet.

See [gamedev.md](./gamedev.md) for historical testnet node and wallet setup and
RPC details. Its testnet scripts and ports are not mainnet configuration.

## Common commands

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the locked dependencies |
| `npm run dev` | Start the Vite development frontend on port 5173 |
| `npm run server` | Start the Express API server (default port 3001) |
| `npm run build` | Create the production frontend in `dist/` |
| `npm run desktop:build:online:win` | Build a Windows installer for a configured shared HTTPS server |
| `npm run desktop:build:allinone:win` | Build the Windows local-node and solo-mining installer |
| `npm test` | Run desktop, gameplay, and simulated end-to-end tests |
| `npm run test:desktop` | Test desktop installer and local-node IPC behavior |
| `npm start` | Start the Express server |
| `npm run test:simulated-e2e` | Run the simulated signup-to-conquest and regression suite |

The desktop tests cover Electron wallet IPC and GPU-sidecar port preflight/status.
The simulated integration suite starts its own test server and exercises
guilds, pegged treasury contributions, NUM and pegged surrender reparations,
collateralized treaty settlement and breach, war declarations, war-scoped battle
launch/log routes, marching and recall, as well as claims, upgrades through
level 10, resources, owner-issued metal assets, equipment, and transaction
rollback.

## Configuration

The server loads an optional project-root `.env` before reading its settings.
Process environment variables take precedence. `.env.example` contains
additional node, wallet, and mining settings.

| Variable | Purpose |
| --- | --- |
| `PORT` | Express server port (default `3001`) |
| `NUMISTA_CHAIN_MODE` | `live`, `simulate`, `auto`, or `off` |
| `NUMISTA_NETWORK` | `mainnet` (default) or `testnet` |
| `NUMISTA_METADATA_DIR` | Optional directory for immutable deed and asset metadata |
| `NUMISTA_CONFIRMATIONS` | Confirmations required before queued operations settle (default `10`) |
| `NUMISTA_DAEMON_RPC` | Private daemon RPC URL (required for mainnet) |
| `NUMISTA_WALLET_RPC` | Private wallet RPC URL (required for mainnet) |
| `NUMISTA_WALLET_LOGIN_FILE` | Path to the wallet RPC login file |
| `NUMISTA_RPC_USER`, `NUMISTA_RPC_PASS` | Wallet RPC credentials, when not using a login file |
| `NUMISTA_ISSUER_PUBLIC_KEY` | Public key configured for the asset issuer |
| `NUMISTA_ISSUER_WALLET`, `NUMISTA_ISSUER_WALLET_PASSWORD` | Issuer wallet configuration; keep passwords private |
| `NUMISTA_TREASURY_USER`, `NUMISTA_TREASURY_ADDRESS` | Mainnet treasury username and native address |
| `NUMISTA_CURRENCY_ASSET_ID` | Verified mainnet NUM currency asset ID |
| `NUMISTA_SESSION_SECRET` | Secret used to sign game session tokens; set a unique random value |
| `NUMISTA_ADMIN_PASSWORD` | Required to bootstrap/administer a privileged account; keep it private and never use `password123` in live mode |
| `NUMISTA_ADMINS` | Comma-separated game administrator usernames |
| `NUMISTA_DATABASE_FILE` | SQLite game-state database location |
| `NUMISTA_DATA_DIR` | Directory for persistent users, ledgers, queues, and simulated-chain data |
| `NUMISTA_STATE_FILE` | JSON game-state persistence location |
| `NUMISTA_USERS_FILE` | Game account data location |
| `NUMISTA_LEDGER_FILE` | Game ledger persistence location |
| `NUMISTA_QUEUE_FILE` | Persistent chain transaction queue location |
| `NUMISTA_SIM_FILE` | Simulated-chain state location |
| `NUMISTA_SIM_BLOCK_MS` | Simulated block interval in milliseconds |

Do not commit production secrets or wallet files. Set a private session secret
and use authenticated RPC endpoints for any shared deployment.

The external blockchain E2E script is intentionally opt-in because it changes
wallet labels and submits transactions. Run it only against a controlled test
environment with explicit `BASE_URL`, `TEST_PW`, and `NUMISTA_ADMIN_PASSWORD`
environment variables.

## Windows online installer

The online installer is a desktop window for **one shared, hosted game**. It
does not run a local server or include a private wallet; the server supplies
the game UI, accounts and world. Players need internet access. The existing
`steam:build:*` commands instead package the separate local simulated game.

The live hosted game is at
`https://me.tail6f9a35.ts.net:10000`; use this HTTPS origin when building the
online installer. Back up the existing game, account, ledger and queue data
before deploying updates. Keep wallet RPC private and do not put credentials
in a server URL.

On Windows, after `npm ci`, build an x64 installer in PowerShell:

```powershell
$env:WORLD_TYCOON_SERVER_URL = "https://me.tail6f9a35.ts.net:10000"
npm run desktop:build:online:win
```

Replace the example with the actual public HTTPS origin, without a path. The
installer is written to `steam-build/online/`. Alternatively, run the **Build
Windows desktop installers** GitHub Actions workflow manually on `main` and
enter `server_url`; the run produces both online and All-in-One installer
artifacts.
After testing it on Windows, attach the `.exe` to a GitHub Release and share
that release link. The workflow does not publish a release automatically.
The installer is unsigned unless signing is configured separately, so Windows
SmartScreen may warn players. Changing the server URL requires a new installer;
the hosted game's frontend must also be built and deployed on the server.

External HTTPS links, including payment checkout, open in the default browser;
returning from checkout does not automatically reopen the desktop window.

## Windows All-in-One node and miner

The All-in-One installer includes the Numista mainnet daemon, wallet CLI, wallet
RPC binary, and runtime DLLs. It opens the hosted game
`https://me.tail6f9a35.ts.net:10000` without starting a local node. Start, stop,
and restart the local `monerod.exe` from the Node tab when you want to sync or
use local chain tools. The daemon binds RPC to loopback port 48081, and chain
data and wallets persist under the user's Electron
`userData/numista-chain` directory. The desktop workspace has Game, Node,
Mining, Wallet, and Explorer tabs. Local RandomX mining is available only after
the node is running and synchronized. The wallet tab supports local wallet
creation/opening, balances, receive-address copying, and confirmed NUM sends.
Back up the recovery phrase offline and verify every destination before
sending; transfers are irreversible. Closing the app asks the daemon to stop
and falls back to terminating its process.

### Live mainnet

The hosted game can be played without syncing a local chain. Mainnet and
hosted-service availability are operational state, not guarantees made by this
README; check the configured server and network status before use. Local node
data can require substantial disk space and sync time; keep the local daemon
RPC bound to loopback.

The local game UI sends `/api/*` requests to the configured public HTTPS
`WORLD_TYCOON_SERVER_URL`. Local node status, mining, and wallet controls
continue to use the loopback daemon RPC; its RPC port must not be exposed.

The All-in-One build downloads the pinned `v1.0.0-mainnet` release archive
from `danielmw3210-sketch/numstacoin` and verifies it against the SHA-256
digest pinned in `scripts/stage-numista-windows.ps1` before staging the daemon,
wallet CLI, wallet RPC, and runtime DLLs in the ignored `resources/bin/win/`
directory. `NUMISTA_RELEASE_TAG` and `NUMISTA_RELEASE_SHA256` can be used to
override the pinned release and digest together. The GitHub Actions
workflow runs this same staging step through the build command, then builds
both the All-in-One and existing online installers. The workflow does not
publish either installer to a GitHub Release automatically.

To build locally, configure the public API origin and run on Windows with
PowerShell available:

```powershell
$env:WORLD_TYCOON_SERVER_URL = "https://game.example.com"
npm run desktop:build:allinone:win
```

The command downloads and verifies the latest Numista binaries before building.
To stage them without building, run
`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-numista-windows.ps1`.
The binaries are also extracted into `resources/bin/win/`.

The All-in-One installer is written to `steam-build/allinone/`. Players who only
want the hosted game do not need to start or sync the local node. Initial
mainnet synchronization may take a long time and use substantial disk space.
Keep the daemon RPC bound to loopback; do not expose port 48081 publicly.

## Project layout

```text
src/
  components/       React screens and modal interfaces
  context/          Shared application and API state
  data/             Frontend map data
  workers/          Browser RandomX mining worker
server/
  data/             Plot registry, game state, accounts, and ledger
  mining/           Mining and Stratum services
  numista/          Numista RPC adapter, simulated chain, and transaction queue
  payment/          Onramp quote calculator
  index.js          Express routes and server startup
scripts/            External/deployment test helpers
deploy/             Service and reverse-proxy templates
```

The backend persists game state in SQLite when available and also writes JSON
state files for compatibility. Accounts, transaction queues, ledgers, chain
state, and deed metadata are stored separately under `server/data/` by default.
The SQLite database also journals scanned blocks and wallet transfers, atomic
NUM ledger entries, transfer reservations, and marketplace swap/escrow state.
Player transfers and swap settlement use `BEGIN IMMEDIATE`; startup recovery
releases orphaned transfer reservations and expires stale, unbid listings.
Marketplace asset locks and unique operation nonces prevent concurrent listings
or replayed settlement jobs from claiming the same asset twice.
Runtime databases and account/state files are ignored by Git; back them up
securely before moving or replacing a deployment. **Before pulling this
revision into an existing checkout, back up and move the runtime files out of
`server/data/`**: Git will remove the previously tracked snapshots from that
directory. Set `NUMISTA_DATA_DIR` to a durable private directory outside the
repository and restore the data there. Existing tracked copies have been
removed from the current revision, but prior Git history may still contain old
account data and should be treated as exposed. Prior history also contains a
recovery seed for a retired treasury wallet: treat that wallet as compromised
and move any remaining funds to a newly generated wallet. Removing the old
operator script does not erase the seed from existing clones or Git history;
coordinate a history purge separately if repository policy permits it.
The account database contains passwords and wallet identity credentials in
plaintext; on POSIX systems the server restricts its file mode to `0600`.
Protect the host and all backups as sensitive credential storage.
The Worldtycoon rebrand preserves existing browser-storage keys, wallet
accounts, and on-chain metadata schema identifiers so existing sessions and
assets remain compatible.

## API overview

The frontend uses the Express API under `/api`. Main route groups include:

- `/api/auth/*`, `/api/account/*`, `/api/wallet/*`
- `/api/plots`, `/api/plots/:id/*`, `/api/deeds/*`, `/api/assets/*`
- `/api/army/*`, `/api/soldiers/*`, `/api/castles/*`, `/api/battles/*`
- `/api/guilds/*`, `/api/treaties/*`, `/api/wars/*`, `/api/leaderboard`
- `/api/army/marches` (public active-march map data)
- `/api/bank/*`, `/api/auctions/*`, `/api/stocks/*`, `/api/mints/*`
- `/api/mining/*`, `/api/explorer/*`, `/api/network/*`

Authenticated game actions use a bearer token. Chain-backed actions return a
job that remains pending until it confirms or reverts. The API route
definitions in [server/index.js](./server/index.js) are the source of truth for
request and response details.

## Current limitations

- GBP card checkout uses Stripe Checkout when explicitly enabled in the private
  server environment. Stripe webhook signatures are verified before any NUM
  delivery; the client cannot mark an order paid. Checkout and NUM delivery are
  disabled by default. Live mode additionally requires an explicit mainnet
  readiness flag and live chain connection. Native wallet delivery has
  non-automatic reconciliation for uncertain transfers; review the operational
  requirements in [MINING_LIMITATIONS.md](./MINING_LIMITATIONS.md) before
  enabling real payments. Crypto swaps are not implemented.
- Live chain features require a compatible Numista node and wallet
  build. The simulator is not a production blockchain.
- `deploy/setup-vps.sh` and deployment templates are starting points, not a
  verified turnkey production deployment. Check the Node.js version and review
  all service, firewall, RPC, and secret settings before use.
- Tile-map providers require network access; map tiles are not bundled with the
  application.

## Deployment and operations

Build the frontend before starting the production server:

```sh
npm ci
npm run build
NUMISTA_CHAIN_MODE=live npm start
```

On Oracle, set `NUMISTA_NETWORK=mainnet`, `PORT`, and all live RPC/wallet
settings through the service manager. A public web endpoint is not a reason to
expose daemon or wallet RPCs. Before switching an existing installation, back
up its state and reconcile all queued transactions against the intended chain;
the queue and game state are not automatically migrated or isolated by network.
Do not replay testnet or simulated jobs on mainnet.

Place
the app behind HTTPS and a reverse proxy, keep daemon and wallet RPC private,
and provision persistent storage for `server/data/`. The `deploy/` directory
contains Nginx and systemd examples; adapt them to the host before enabling
services. The VPS helper currently needs review against the Node.js engine
requirement above.

### Production readiness checklist

Before accepting players or enabling chain-backed operations:

1. Configure a unique `NUMISTA_SESSION_SECRET` and administrator password in a
   private environment file. Set `NUMISTA_DATA_DIR` to durable storage outside
   the checkout, and restrict access to the data directory, wallet files, and
   backups.
2. Verify `NUMISTA_CHAIN_MODE`, `NUMISTA_NETWORK`, daemon and wallet RPC
   endpoints, issuer identity, treasury address, and currency asset ID all
   belong to the same intended network. Do not use the testnet-specific
   `deploy/numistad.service` or `deploy/numista-wallet-rpc.service` for
   mainnet.
3. Keep daemon and wallet RPC private. Expose only the game through the HTTPS
   reverse proxy, and confirm firewall rules do not allow public access to RPC
   ports.
4. Check `/api/network/capabilities` and the administrator dashboard after
   startup. Confirm the reported mode and network readiness are what you
   expect; do not treat a running web server as proof that live chain
   operations are ready.
5. Back up persistent game state, transaction queues, account data, wallet
   files, and Stripe order state (if configured) before upgrades or
   maintenance. Restrict backups as carefully as the live files. Before
   resuming after a restore or network change, reconcile pending transactions
   against the intended chain and do not replay jobs from another network.
