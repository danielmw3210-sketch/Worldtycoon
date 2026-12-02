# Worldtycoon

**Worldtycoon is live and production-ready. Numista Mainnet is live.** The
hosted game is available at <https://me.tail6f9a35.ts.net:10000>. Numista
Mainnet has mined more than 4,400 blocks; its seed peer is
`79.72.95.24:48080`, and the public remote daemon RPC is
<https://me.tail6f9a35.ts.net>.

Worldtycoon is a UK land, settlement, economy, diplomacy, and warfare game
backed by Numista blockchain assets and deeds. It has a React/Vite frontend,
Express backend, browser mining, and Windows desktop applications.

## Live features

### Core strategy and economy

- Claim UK land plots and own on-chain deeds; develop settlements through
  levels 1–10 and collect property income.
- Build resource and metal mines, gather wood, iron, tin, copper, silver, and
  gold, and forge bronze and iron equipment for soldiers.
- Trade through the marketplace and auctions, manage a bank, and invest in
  stocks.
- Explore the UK map, build castles, recruit and equip soldiers, and grow a
  settlement into a strategic stronghold.

### Diplomacy, warfare, and marching armies (v1.1)

- Found Player Guilds with member roles, guild power, and shared treasuries.
- Propose time-based, blockchain-anchored Peace, Joint Attack, and
  Trade/Tribute treaties. Treaties use collateral deposits; missed deadlines
  and peace breaches trigger automatic collateral slashing.
- Declare Player vs. Player and Guild vs. Guild wars, resolve conflicts, and
  track battle outcomes.
- View live marching armies, routes, missions, and ETAs on the UK map.

### Blockchain, mining, and desktop apps

- Use RandomX browser mining and the Numista PPLNS Stratum pool.
- Download the standalone **Online Windows Installer** to play the hosted
  game, or the **All-in-One Windows Desktop App** for integrated **Game**,
  **Node**, **Mining**, and **Wallet** tabs.
- Link the All-in-One wallet's `S...` primary address for solo mining, create
  or open wallets, send NUM, and reveal/copy the recovery seed for offline
  backup.
- Explore Numista blocks, transactions, network status, and on-chain assets.

- **UK land map:** A deterministic, seeded registry of 3,500 plots by default
  (50 columns × 70 rows). Plot rarity, prices, labels, and legacy resource deposits
  are generated from the configured grid seed. Hand-authored landmarks are
  pinned to the map.
- **Land and settlement progression:** Claim a plot, develop its Peasant Lodge
  through level 10, and collect accrued property income. Level 5 becomes a
  Motte-and-Bailey; level 10 becomes a player-owned Castle Keep.
- **Plot resources:** Every claimed plot produces 5 wood per hour for free.
  Build resource structures on any settlement for unlimited wood, iron, tin,
  copper, silver, or gold production. Their output scales with settlement level,
  and stockpiles belong to the plot.
- **Forge and armies:** Build a Settlement Forge, craft bronze and iron weapons
  or armor, equip soldiers, recruit troops, form armies, and march or siege.
  Army marches and attacks use a distance-based silver payroll.
- **Guilds and diplomacy:** Found guilds with configurable NUM fees, manage
  member roles and a shared treasury, and view guild power and player badges.
  Peace, joint-attack, and trade/tribute treaties use block-height deadlines,
  NUM collateral, and a canonical hash anchored through the chain adapter.
  Joint-attack completion is recorded from confirmed battle reports; missed
  deadlines and peace breaches settle collateral automatically.
- **Wars and marching armies:** Declare player or guild wars, resolve them by
  peace or surrender, and track battle score. The UK map shows animated army
  routes, mission and ETA; recalling an army credits unused march time for a
  later movement.
- **Game artwork:** Claimed settlements appear on the map from zoom level 6;
  zoom in to see additional buildings. Settlement, resource, troop, equipment,
  and metal artwork also appears in their respective panels. Artwork is bundled
  locally in `public/assets` and is included in production builds.
- **Owner-issued assets:** A Resource Mint lets the owner issue any stored
  resource as a fungible Numista asset, or issue silver and gold as coins or
  bars. Stock is reserved while the transaction is pending and restored if it
  definitively fails.
- **Administrator dashboard:** Shows the active network/readiness, in-game and
  native NUM supply and treasury balance, and aggregate plot prices in NUM with
  GBP launch-reference estimates. Plot asking/base totals are not market values,
  and the GBP reference is not live liquidity or a redemption quote.
- **Other game systems:** Peerage, castles, town-hall taxes, banking, stocks,
  auctions, coin collections, account/deed views, and blockchain explorers.
- **Mining:** The browser worker can connect to the built-in PPLNS Stratum
  pool or another configured endpoint. The legacy REST mining-job/share
  endpoints remain disabled; the Stratum service is separate. The Windows
  All-in-One app enables solo mining after its local node synchronizes.
- **Chain modes:** Use a local simulated chain for development, or connect a
  compatible Numista daemon and wallet RPC for mainnet or testnet operations.

### Settlement progression and buildings

| Settlement level | Milestone |
| ---: | --- |
| 1–4 | Peasant Lodge settlement |
| 5–9 | Motte-and-Bailey |
| 10 | Castle Keep (1,000 maximum integrity) |

Each settlement level allows one additional structure slot, up to 10. The
current structure catalogue has eight distinct options; duplicate structures
are not allowed. All resource buildings can be built on any settlement.

| Structure | Production | Build cost |
| --- | ---: | --- |
| Settlement Forge | — | 12 wood + 2 iron |
| Resource Mint | — | 12 wood + 2 iron |
| Woodcutter Camp | 15 wood/hour | 10 wood |
| Iron Mine | 8 iron/hour | 12 wood |
| Tin Mine | 7 tin/hour | 12 wood |
| Copper Mine | 6 copper/hour | 12 wood |
| Silver Mine | 3.5 silver/hour | 16 wood + 2 iron |
| Gold Mine | 2 gold/hour | 20 wood + 4 iron |

The listed hourly rates are multiplied by settlement level (and structure
level). The free 5 wood/hour is additional and does not scale. Legacy deposit
values are retained in saved data but no longer limit production. Production
ticks while the server is running; offline time is not accrued. The starting
stockpile includes 24 wood and 6 iron. Bronze equipment consumes
tin and copper; iron equipment consumes iron. Production rates are game values,
not real-world extraction rates. Resource assets use 1,000 chain units per
resource unit; coin and bar assets retain their fine-gram representation.
Existing silver assets and newly minted silver resource units can both pay army
payroll.

**Mainnet feature scope:** Resource and metal asset issuance is disabled on
mainnet; resource production and equipment crafting remain available in the
game. On-chain deeds and supported currency operations use the configured
Numista asset and wallet RPC services.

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
| `npm run test:desktop` | Test desktop installer and local-node IPC behavior |
| `npm start` | Start the Express server |
| `npm run test:simulated-e2e` | Run the simulated signup-to-conquest and regression suite |

There is no `npm test` script configured. The simulated integration suite
starts its own test server and exercises guilds, collateralized treaty
settlement and breach, war declarations, marching and recall, as well as
claims, upgrades through level 10, resources, owner-issued metal assets,
equipment, and transaction rollback.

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

Numista Mainnet is live with 4,400+ mined blocks. The seed peer is
`79.72.95.24:48080`; the public remote daemon RPC is
`https://me.tail6f9a35.ts.net`, and the hosted game is
`https://me.tail6f9a35.ts.net:10000`. Worldtycoon is live and production-ready.
The hosted game can be played without syncing a local chain. Local node data
can require substantial disk space and sync time; keep the local daemon RPC
bound to loopback.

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
