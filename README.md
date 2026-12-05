# Numista (`NUM`) & Worldtycoon

Numista is a Monero-derived blockchain project with its own network identity,
privacy-oriented transactions, and a native fungible asset called NUM.
Worldtycoon is its UK land, settlement, economy, diplomacy, and warfare game:
players claim plots, develop settlements, gather resources, craft equipment,
build armies, form guilds, and contest territory.

The ecosystem combines Numista Layer 1 (L1) chain integration with the
Worldtycoon web game and an Electron All-in-One desktop client. The desktop
client can bundle the Numista daemon and wallet tools, while the game backend
can connect to a configured Numista daemon and wallet RPC. A local simulator
is also available for development and tests; simulation does not create real
Numista transactions.

## Status and scope

| Area | Verified status |
| --- | --- |
| Numista mainnet source/release | The upstream `v1.0.0-mainnet` Windows x64 archive is published and its cross-build completed. The upstream release notes say native Windows runtime verification and production cutover are outstanding. |
| Production network | The Numista operator runbook reports production cutover blocked pending build, database backup, two-node consensus, and game-integration checks. A published binary or reachable P2P port is not proof of a production-ready network. |
| Worldtycoon game | Mainnet-aware backend and wallet integration are implemented. The server verifies configured network identity, sync status, issuer/treasury settings, and NUM asset metadata before enabling chain-backed operations. |
| All-in-One app | Electron node, wallet, mining, and GPU-sidecar integrations and tests are in the repository. The Windows packaging script downloads and verifies pinned Numista binaries; this README does not claim a native Windows installer runtime test. |
| GPU sidecar | SHA-256 Stratum and Crown Coin flows are implemented as game-side rewards. The GPU blocks are not Numista L1 blocks. |
| Solana-style L2 | Experimental isolated runtime and authenticated rules adapter. Selected battle, peace-treaty, auction, and administrator coin-issuance actions now commit to L2 documents. This is still not full gameplay parity; unsupported or incomplete actions fail closed rather than falling through to L1. |

For the upstream release and operational gates, see the [Numista release
notes](https://github.com/danielmw3210-sketch/numstacoin/releases/tag/v1.0.0-mainnet),
[mainnet preparation checklist](https://github.com/danielmw3210-sketch/numstacoin/blob/master/MAINNET_PREPARATION.md),
and [mainnet operator runbook](https://github.com/danielmw3210-sketch/numstacoin/blob/master/docs/NUMISTA_MAINNET_OPERATOR_RUNBOOK.md).

## Numista L1: network, privacy, and tokenomics

Numista is a separate Monero-derived network, not Monero mainnet. Its intended
L1 transaction model uses stealth addresses and Ring Confidential Transactions
(RingCT). Mainnet commands and asset support must use Numista binaries and
network settings; do not substitute Monero binaries or network flags.

### Network ports

| Service | Port / binding | Notes |
| --- | ---: | --- |
| Numista P2P | `48080` | Mainnet peer traffic; the configured seed peer is `79.72.95.24:48080`. |
| Daemon HTTP/JSON-RPC | `48081` | Keep on loopback or a private, access-controlled network. |
| Daemon ZMQ | `48082` | ZMQ service, not a second HTTP JSON-RPC endpoint. |
| Wallet RPC | Operator-configured | Keep private and authenticated. The All-in-One bundle uses loopback port `48084`; `48083` is used as a wallet-RPC default in testnet/development configuration. |

The network source configures a 120-second target block time. Upstream
preparation notes specify that the existing emission calculation is preserved
until its normal 0.3 NUM/minute tail, then a Numista floor of 2 NUM/minute
(4 NUM per 120-second block). Those notes describe the intended consensus rule;
the release/operator documents still require consensus and production-node
verification before treating the tail rule as validated on a live network.

### Mainnet node and mining capabilities

- **Multi-node P2P:** The production profile includes a seed peer and supports
  other Numista nodes joining over P2P. The operator runbook describes a
  two-node deployment and requires both nodes to agree on chain height and tip
  hash before production cutover. It does not establish an unlimited capacity
  guarantee.
- **Solo CPU mining:** The daemon exposes the standard `start_mining` control.
  Wait for synchronization and use the daemon console or local daemon RPC.
- **Built-in RandomX PPLNS pool:** Worldtycoon starts a Stratum service on
  `NUMISTA_STRATUM_PORT` (default `3333`). It validates shares against the
  daemon template, submits network-difficulty blocks, and credits confirmed,
  non-orphaned rewards after the configured confirmation count. Current
  mining documentation reports mock-daemon testing only; live-daemon pool
  behavior has not been validated.
- **GPU Stratum sidecar:** The separate SHA-256 listener defaults to TCP port
  `3334`. Its blocks are game-side proofs and are not submitted as Numista
  blocks or paid as native NUM. Successful GPU blocks roll a Crown Coin
  collectible and queue it for minting.

The GPU-sidecar command line in the Mining view uses the configured host and
port. Remote rigs need an operator-reachable hostname/IP and an exposed TCP
port. See [MINING_LIMITATIONS.md](./MINING_LIMITATIONS.md) for pool behavior,
environment settings, and limitations.

### Crown Coins and pegged assets

Worldtycoon supports GPU-minted Crown Coin collectibles, a Crown Treasury,
and in-game Silver NUM (`sNUM`) and Gold NUM (`gNUM`) balances. The implemented
wallet and Coin Collection UI supports viewing balances, melting eligible
Crown Coins to their displayed rarity-pegged value, minting eligible coins
from pegged balances, player transfers, and sNUM/gNUM marketplace listings.
Guild treasuries and Guild War reparations also support pegged assets.

The bridge represents backing with locked digital Crown Coin assets; it is not
an audited physical-metal reserve or a bullion-redemption promise. GPU coin
provenance is represented by the game's asset/metadata flow. The current wallet
RPC integration does not inscribe arbitrary `tx_extra`; do not describe the
sidecar as placing a numismatic catalog record directly into a native NUM
transaction.

### Worldtycoon game systems

- **Land and settlements:** The default world has a seeded 50-by-70 grid.
  Claim plots, collect property income, and upgrade a Peasant Lodge through
  level 10, including Motte-and-Bailey and Castle Keep milestones.
- **Resources and construction:** Gather wood, iron, tin, copper, silver, and
  gold; build production structures, a Forge, Resource Mint, Barracks, and
  Stable; craft equipment and recruit troops.
- **Armies and Guild Wars:** Form guilds and treasuries, declare wars, launch
  battles against opposing territory, inspect war-scoped logs, capture
  territory, and resolve surrender with one NUM, sNUM, or gNUM reparation
  asset. NUM reparations settle after chain confirmation; pegged transfers
  settle immediately.
- **Markets and finance:** List plots and assets, use auctions, manage NUM
  deposits and interest, trade supported shares, and list/buy sNUM and gNUM.
- **Chain integration:** Chain-backed operations remain gated by the configured
  daemon, wallet RPC, network identity, and asset metadata. A running web app
  alone does not mean live chain operations are ready.

## Worldtycoon All-in-One Desktop App

The Electron All-in-One app provides Game, Node, Mining, Wallet, and Explorer
views. It opens the configured hosted Worldtycoon game, and can manage a local
Numista node, create/open local wallets, display balances, send confirmed NUM,
and start local CPU mining after the node synchronizes. The GPU sidecar port is
preflighted and its status is exposed over IPC.

At launch, the All-in-One app presents a network loader. **Mainnet · Live**
uses the configured hosted Worldtycoon service and the standard application
data folder. **Testnet · L1 mock + Solana L2** starts an isolated game-data
folder at `%APPDATA%/Worldtycoon/l2-testnet` on Windows, launches the bundled
L2 runtime on loopback `58899` with GPU prover Stratum on `3335`, and starts
the game directly in L2 mode. Use the top-bar **Network: … · Switch** control
or the **Network** menu to restart into the other mode. Testnet-only server
data, runtime state, keys, and player-address secret are separate from
Mainnet.

The All-in-One testnet option currently uses the L2 runtime's in-process mock
L1 adapter. It does **not** launch a Numista L1 fork on `58080`–`58083`, create
real L1 backing, or make bridge deposits/withdrawals real. The L2 UI indicates
the experiment is transparent and unbacked. Mainnet node tools are disabled
while Testnet is selected. If Windows daemon/wallet binaries are already
staged in `resources/bin/win`, the package includes them; otherwise the
installer is still buildable, but local Mainnet node/wallet controls require
those binaries. Keep any Mainnet RPC and GPU ports private and never expose
them publicly.
The L2 testnet release workflow stages the pinned, SHA-256-verified Windows
Numista daemon and wallet tools before packaging, so Mainnet node controls are
available in that installer as well.

## Experimental Solana-style Layer 2

The experimental Node.js runtime from the Numista L2 branch is in
`server/l2-solana/`. It provides an isolated L2 SQLite state, one-second slots,
L2-NUM, PoS/PoW consensus, NFTs, and bridge logic. By default it uses an
in-process mock L1; that does not make deposits, withdrawals, or L1 anchoring
real. L2 activity is transparent and does not inherit L1 stealth-address or
RingCT privacy.

The opt-in frontend flag is `VITE_ENABLE_L2_EXPERIMENT=true`. The navigation
switcher and **Solana L2 Hub** are hidden otherwise. The Worldtycoon server
registers a deterministic `numL2_...` address for each signed-in player using
`L2_PLAYER_SECRET`. Layer-tagged plot claims/upgrades/building/crafting,
resource ticks and income collection, recruitment and equipment changes,
guild membership/treasury actions, native and pegged-token transfers/listings,
plot/NFT listings, war declarations and immediate battle outcomes, peace
treaty signing/collateral, and auction bidding/buyout/expiry settlement are
validated against L2 documents and
committed as game patches. NFT swaps are atomic with the listing patch and
enforce the collection's 10% creator royalty. The Hub submits player-signed
validator staking, NFT collection/mint, and backed bridge withdrawal
transactions; it also displays bridge backing and cooldown state.

The L2 adapter currently supports peace treaties only; joint-attack/trade
tribute, marching/siege and confirmation-gated battle settlement, and other
L1-dependent or unmapped actions are not at parity. Legacy coin issuance is
represented by an L2 NFT and does not recreate the L1 mint queue or physical
coin ledger. Unsupported actions return an explicit error (HTTP 501) and do
not reach L1 handlers. Do not treat this experiment as a production
replacement for the L1 game. The L2 bridge uses the runtime's configured L1
adapter; the default in-process mock does not create real L1 deposits or
payouts.

### Run the isolated L2 experiment

Use Node.js `22.13+`. In `.env`, set:

```dotenv
VITE_ENABLE_L2_EXPERIMENT=true
L2_RPC_URL=http://127.0.0.1:58899
L2_PLAYER_SECRET=<private random secret of at least 32 characters>
```

Generate and store a unique secret privately (for example,
`openssl rand -hex 32`). Start the L2 runtime, then Worldtycoon and Vite in
separate terminals:

```sh
npm run l2:start
npm run server
npm run dev
```

The runtime defaults to RPC/REST/WebSocket on loopback `127.0.0.1:58899` and
GPU-prover Stratum on `0.0.0.0:3335`; firewall the Stratum port if it is not
intended to be reachable. Its data and keys are stored under
`server/l2-solana/data/`. Do not point L1 settings at production ports
`48080`–`48083`, or run L2 against production L1 data. Run the isolated L2
suite with `npm run l2:test`. For local-only testing, `L2_FAUCET=true` enables
the Hub's development faucet; those unbacked funds cannot be withdrawn through
the L1 bridge. Keep the faucet disabled on shared or production-facing nodes.

## Quick start

### Local Worldtycoon development

Requirements: Node.js `22.5+` and npm.

```sh
npm ci
cp .env.example .env
```

Set local-only secrets in `.env`, including `NUMISTA_CHAIN_MODE=simulate`, a
unique `NUMISTA_SESSION_SECRET`, and a separate `NUMISTA_ADMIN_PASSWORD`.
Simulation is for development; it does not create real chain transactions.
Start the backend and Vite frontend in separate terminals:

```sh
npm run server
npm run dev
```

Open <http://localhost:5173>. Vite proxies `/api` to the backend on port `3001`.
To build the frontend, run `npm run build`.

### Numista mainnet node and solo miner

The upstream Numista Windows x64 archive is published at
[GitHub Releases](https://github.com/danielmw3210-sketch/numstacoin/releases/latest);
verify its SHA-256 using the release checksum before running it. The upstream
README documents starting from the configured seed peer:

```powershell
.\monerod.exe --seed-node 79.72.95.24:48080
```

For an operator-managed existing mainnet node, the upstream runbook specifies
`--numista-mainnet`, P2P `48080`, and loopback daemon RPC `48081`. Follow that
runbook's backup, sync, and consensus gates before changing a node or database.
After the daemon is synchronized, solo mining can be started in its console:

```text
start_mining <S-address> <threads>
```

The upstream runbook currently marks production cutover blocked pending
database backups, two-node height/tip agreement, runtime checks, and game
integration validation. Do not treat these commands as production approval.

### Windows All-in-One build

Run on Windows after `npm ci`. This builds the feature-enabled renderer and
the All-in-One installer; binaries in `resources/bin/win` are bundled only
when all required files are present.

```powershell
$env:WORLD_TYCOON_SERVER_URL = "https://game.example.com"
node scripts/build-allinone.mjs
```

The installer is written under `steam-build/allinone/`. This command is
Windows-only; a successful source build or packaging test is not a native
Windows runtime validation. The build sets `VITE_ENABLE_L2_EXPERIMENT=true`
and packages `server/l2-solana/`. The release workflow
`.github/workflows/release-l2-testnet.yml` builds this installer on
`windows-latest` and attaches it to tags matching `v*-l2-testnet` as a
GitHub prerelease.

## Tests and verification

```sh
npm run build
npm run test:desktop
npm run test:simulated-e2e
npm test
```

The desktop tests cover wallet IPC and GPU-sidecar port preflight/status. The
simulated suite covers gameplay, Guild Wars, pegged treasury contributions,
NUM and pegged reparations, GPU mining logic, and transaction rollback. These
tests do not establish Numista mainnet consensus, live-daemon mining, or L2
testnet readiness.

## Roadmap

### Implemented in Worldtycoon

- Core strategy game, economy, market, diplomacy, armies, and Guild Wars.
- Numista-aware backend and Electron node/wallet integration, with chain
  readiness checks and simulated integration coverage.
- Crown Coin mint/melt and sNUM/gNUM gameplay features, including player
  transfers, market listings, guild treasury support, and war reparations.
- CPU RandomX PPLNS and separate game-side SHA-256 GPU Stratum code paths.
- Electron All-in-One packaging configuration and Windows binary staging
  script.

### Published upstream, operational verification outstanding

- Numista `v1.0.0-mainnet` Windows x64 cross-build/archive. Native Windows
  runtime behavior, two-node consensus, database/tip agreement, and production
  cutover remain open gates in the upstream operator documentation.
- Worldtycoon Windows All-in-One installer runtime verification on a native
  Windows host.
- Live daemon validation of the RandomX PPLNS pool and end-to-end live
  reconciliation of game assets and balances.

### Planned

- Implement and test the Solana-style L2 runtime, one-second slots, programs,
  PoS validators, GPU checkpoint provers, and NFT rewards.
- Implement the L1 privacy to L2 transparency bridge, L1-backed withdrawal
  controls, and periodic state-root anchoring.
- Specify, implement, and validate the proposed Hardfork v2 changes through the
  Numista C++ consensus and operator workflows.
- Add mobile and web light clients after L2 protocol and security review.

## Security and operations

Mainnet chain mode requires explicit private daemon and wallet RPC URLs,
issuer and treasury configuration, and the expected NUM asset identity. A
missing or mismatched configuration leaves chain operations disabled. Keep
wallet RPC, unrestricted daemon RPC, wallet files, login files, session
secrets, and backups private. Do not expose RPC ports to the public internet.

Stripe checkout is disabled by default and must remain disabled until the
operator completes its mainnet readiness review, inventory verification, and
payment/legal operations checklist. See [PAYMENTS.md](./PAYMENTS.md) before
configuring any payment credentials or live checkout.

See also:

- [Mining and blockchain limitations](./MINING_LIMITATIONS.md)
- [Payment operations](./PAYMENTS.md)
- [Numista mainnet operator runbook](https://github.com/danielmw3210-sketch/numstacoin/blob/master/docs/NUMISTA_MAINNET_OPERATOR_RUNBOOK.md)
- [Numista mainnet preparation](https://github.com/danielmw3210-sketch/numstacoin/blob/master/MAINNET_PREPARATION.md)
