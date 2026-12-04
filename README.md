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
| Solana-style L2 | Design proposal only in this branch. No L2 runtime, UI flag/API routing, validator, bridge, L2 testnet launcher, or L2 test runner is present. |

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

On Windows, the All-in-One packaging script stages the Numista daemon, wallet
CLI, wallet RPC, and runtime dependencies from the pinned upstream release. It
checks the archive hash and verifies that the binaries support the Numista
mainnet selector before packaging. The app binds daemon RPC to loopback
`48081`; its bundled wallet RPC uses loopback `48084`. Do not expose either
service publicly.

## 🧪 Experimental Testnet: Solana-Style Layer-2 (Fast Mode) & L1 Privacy Bridge

> **Design specification only; not implemented or available to run.** The
> `server/l2-solana/` directory, `docs/PROTOCOL_SPEC_V2.md`,
> `docs/hardfork-v2-l1-protocol.patch`, `scripts/start-l2-testnet.sh`, and
> `HANDOFF_TO_GAME_AGENT.md` were not present in the inspected Worldtycoon
> checkout. No L2 behavior, port, or command below should be treated as
> operational.

### Dual-layer modes

The proposed UI would let a player choose between:

| Mode | Proposed behavior |
| --- | --- |
| **L1 Privacy Mode** | Numista's private L1 transaction model, using stealth addresses and RingCT. |
| **L2 Fast Solana Mode** | An isolated, transparent `numL2_...` account system with approximately one-second slots. Full parity for plots, settlements, economy, equipment, guilds, wars, marketplace, and NFTs is a target, not a current capability. |

The proposed frontend opt-in is `VITE_ENABLE_L2_EXPERIMENT=true`. L2 API calls
would be routed using `X-Game-Layer: l2`. Neither the UI flag nor this API
header routing is implemented in this checkout. L2 account activity would be
transparent and would not inherit L1 stealth-address or RingCT privacy.

### Proposed programs and tokenomics

| Program | Proposed responsibility |
| --- | --- |
| `SystemProgram` | L2 accounts and native L2-NUM transfers. |
| `TokenProgram` | `L2-NUM`, `sNUM`, and `gNUM` balances and transfers. |
| `MetaplexNftProgram` | Programmable collections, metadata URIs, on-chain coin/item attributes, and 10% creator royalties on L2 swaps. |
| `WorldtycoonGameProgram` | L2 game state for plots, economy, guilds, wars, marketplace, and assets. |

The proposal specifies one-second slots and a 10 L2-NUM genesis-admin reward
per block. It also requires a strict L1-backed withdrawal cap so unbacked L2
issuance cannot drain L1 liquidity. These programs, rewards, and cap are not
implemented or audited.

### Proposed hybrid consensus and bridge

- **Proof of Stake:** Validators would stake L2-NUM through
  `stake_deposit`, `stake_delegate`, and `stake_unstake` to participate in slot
  finalization.
- **GPU checkpoint provers:** A proposed SHA-256 Stratum endpoint,
  `stratum+tcp://<host>:3335`, would seal epoch checkpoints and award L2-NUM
  and Proof-of-GPU-Work Numista NFT drops.
- **L1 to L2 deposits:** The design calls for shielded Numista deposits using
  payment-ID integrated addresses, then transparent L2 credits after
  verification.
- **L2 to L1 withdrawals:** The design calls for transparent L2 withdrawal
  requests paid to an L1 stealth address and constrained by verified L1
  backing.
- **State anchoring:** Periodic L2 Merkle state roots would be anchored to L1
  under a proposed Hardfork v2 protocol change.

No staking runtime, port-3335 listener, deposit/withdrawal bridge, Merkle
anchoring service, or Hardfork v2 patch was found in the inspected repositories.

### Proposed isolated testnet ports and commands

The following is a **proposed allocation only**; these ports are not started by
the current code:

| Proposed service | Port |
| --- | ---: |
| L1 fork testnet P2P | `58080` |
| L1 fork daemon RPC | `58081` |
| L1 fork ZMQ | `58082` |
| L1 fork wallet RPC | `58083` |
| L2 RPC / WebSocket | `58899` |
| L2 GPU Stratum | `3335` |

The proposal keeps testnet ports separate from the Numista mainnet profile
(`48080` P2P, `48081` daemon RPC, `48082` ZMQ) and the existing game GPU
sidecar (`3334`). The previously suggested launch/test commands
`scripts/start-l2-testnet.sh` and
`node server/l2-solana/test-solana-l2.mjs` cannot run until those files and the
L2 runtime are implemented.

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

Run on Windows with PowerShell, after `npm ci`; the staging script downloads
and verifies the pinned upstream archive:

```powershell
$env:WORLD_TYCOON_SERVER_URL = "https://game.example.com"
npm run desktop:build:allinone:win
```

The installer is written under `steam-build/allinone/`. This command is
Windows-only; a successful source build or packaging test is not a native
Windows runtime validation.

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
