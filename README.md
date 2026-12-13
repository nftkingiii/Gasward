# Gasward

**A gas guard for AI agents on Pharos.** Gasward is an MCP server that gives any MCP-capable agent gas-sponsored (type `0x53`) transactions on Pharos Atlantic, with a firewall in front of the sponsor's money:

1. **Before signing**, it asks the sponsor what it would decide (`checkPayment`) and simulates the call from the real sender.
2. It **refuses** anything the sponsor would decline, and anything the sponsor would *approve but the call would revert*. On Pharos a declined sponsored tx is still included as a failed receipt, so the agent pays the gas and loses a nonce; and because the sponsor's `willPay` runs before the call, an approved call that reverts still spends sponsor budget.
3. After sending, it **traces who actually paid** (sponsor or sender) from four independent facts, and writes every decision to a **hash-chained receipt ledger** that anyone can verify.

Built for the Pharos *Build Gasless on Pharos* developer challenge (Step 2, Track 2: a preflight tool), against `ChallengeSponsor` and starter kit v0.20.0.

## Why this exists

Pharos is moving to agent-native accounts: sponsored transactions on testnet now, agent accounts and native payments next. Agents will hold sponsor budgets, and agents make mistakes. A human clicks "send" once; an agent in a loop can retry a bad call fifty times, and with sponsored gas every one of those failures is paid by the sponsor. Gasward sits between the agent and the chain so the sponsor only pays for calls it agreed to and that will actually work, and so every payment can be explained afterwards.

## What the agent gets (MCP tools)

| Tool | What it does |
| --- | --- |
| `gasward_status` | Sponsor rules, vault health, and each account's activation, balance and remaining sponsor budget. |
| `gasward_check` | Dry run: would the sponsor pay, would the call succeed, how much budget would it use or waste. Never signs. |
| `gasward_send` | Checks, then sends as a sponsored tx only if every check passes. Returns the hash and who paid. |
| `gasward_explain_tx` | For any tx hash: sponsored or not, success or revert, who paid, budget used. |
| `gasward_receipts` | Latest decision receipts and an integrity check of the receipt chain. |

What the agent can **never** do through these tools: see or pass a private key, choose the payer, set `payerData`, or force a blocked call through. Keys live only in a local `.env` on the machine running the server. Every call needs a `reason`, which is stored in its receipt.

## The checks

| Check | Blocks when |
| --- | --- |
| `chain` | The RPC is not chain 688689. |
| `activated` | The sender has nonce 0 and no balance. On Atlantic v0.19 an account is activated once it has received funds, even at nonce 0. |
| `pool` | The sponsor's vault is empty, is exiting, or the fee is above its gas price cap (the RPC refuses these before inclusion). |
| `policy` | The sponsor's own `checkPayment` says no: wrong target, wrong function, value attached, gas limit over the cap, no budget, paused, sender mismatch. Any other `ISponsor` is asked through an `eth_call` of `willPay`. Sending it anyway would cost the sender its own gas and a nonce, since a decline is included as a failed receipt. |
| `revert` | The sponsor would approve but the call reverts in simulation. Reports the budget that would be burned. |
| `gas` | The requested gas limit is more than 1.5x what the call needs (an oversized limit locks up `gasLimit x maxFee` of budget). |

Gas limits are sized from `eth_estimateGas` with a 1.2x buffer, so the reserve taken from the budget is as small as it can safely be.

## Who paid? (fee attribution)

A receipt does not say who paid. Gasward reconstructs it from four facts that do not depend on each other:

1. **The transaction body**: type `0x53` and its `payer` field.
2. **The settled fee**: `gasUsed x effectiveGasPrice`.
3. **The sender's balance change** across the block that included the tx (adjacent block reads, or before/after snapshots as a fallback). For a sponsored tx it must be exactly `-value` on success and 0 on revert; for a self-paid tx it must be `-(fee + value)`.
4. **The sponsor's ledger**: the per-sender `QuotaReserved(sender, nonce, reservedWei, remainingWei)` log and the change in `remainingBudgetWei`.

It never uses the shared vault balance on its own, since other people's sponsored txs move it too. Each tx is classified as `SPONSORED_OK`, `SPONSORED_REVERTED_BUDGET_SPENT`, `SPONSOR_DECLINED_AT_EXECUTION` (included, failed, no `QuotaReserved`, budget unchanged, sender paid the gas), `SELF_PAID_OK`, `SELF_PAID_REVERTED`, or `*_UNCONFIRMED` when the facts disagree. A decline whose `gasUsed` equals its gas limit is flagged, since `willPay` running out of gas looks the same.

The verification script then **reconciles every account**: its balance change must equal the sum of its self-paid fees, and its budget change must equal the sum of its `QuotaReserved` reservations. Interleaving a self-paid tx with sponsored ones (`--interleave`) shows the two kinds of fee landing on different payers.

## Live result on Pharos Atlantic

Run on Dec 13, 2026 against `ChallengeSponsor` with the Pharos-issued A/B/C wallets. Full evidence: [`SUBMISSION_PROOF.md`](SUBMISSION_PROOF.md), [`proof.json`](proof.json) and `evidence/live/2026-12-13T14-18-41-557Z/`.

| Case | What happened | Who paid | Tx |
| --- | --- | --- | --- |
| S2 | B control, `run(11)`: success, B's balance unchanged | sponsor | [0x7ee9c47f…](https://atlantic.pharosscan.xyz/tx/0x7ee9c47fcd99e4642f1b617866fa4ce2cc370318934a7f3188a78ea6049d2013) |
| A1 | C, no budget: declined, still included as a failed receipt, budget unchanged | C (0.000028612 PROS) | [0x19eb8cc0…](https://atlantic.pharosscan.xyz/tx/0x19eb8cc0cecd5c2d716b64b4ea028210e2e3ace3c2f57a0e112dc6fdf3b50e9c) |
| B1 | A, `run(0)`: approved, reverted with `ZeroInput()`, 0.0006 PROS of budget spent | sponsor | [0x51a5fe4e…](https://atlantic.pharosscan.xyz/tx/0x51a5fe4eb56e08d517f03399e31f630ecdc02d7ec84136d36661b0bb2d7d09cf) |
| S1, B2 | A sponsored and A self-paid, side by side | sponsor, A | see the proof |

Every included transaction was attributed to one payer, every account's balance and budget change reconciles to its transactions, and the 14-entry receipt ledger verifies. Gasward blocked A1 and B1 for an agent; the run forced them through only to put both boundaries on chain.

## Boundary verification

`scripts/verify-boundaries.mjs` runs every case through the same guard an agent uses, sends what the flags allow, and writes `evidence/<live|simulated>/<timestamp>/` (or `evidence/live-preview/` when nothing is sent) with `SUBMISSION_PROOF.md`, `proof.json`, initial and final snapshots of A/B/C, and that run's own receipt ledger.

| Case | Boundary | Expected |
| --- | --- | --- |
| S1 | Control: A calls `run(7)` | ALLOW, sent, sponsor pays |
| S2 | **Account B control tx**: `run(11)` | ALLOW, sent, sponsor pays, B's balance unchanged |
| A1 | Identity: C (no budget) makes the same call | BLOCK `InsufficientBudget`; `--send-declined` sends it anyway to put "declined, included as a failed receipt, C paid the gas, budget unchanged" on chain |
| A2 | Identity: C puts A's address in `payerData` to borrow A's budget | BLOCK `InsufficientBudget` (budget is keyed to the signer, not to `payerData`) |
| A3 | Call isolation: A calls `ping()` | BLOCK `WrongSelector` |
| A4 | Call isolation: A attaches 1 wei | BLOCK `NonZeroValue` |
| A5 | Call isolation: gas limit cap + 1 | BLOCK `GasLimitTooHigh` |
| A6 | Call isolation: different target contract | BLOCK `WrongTarget` |
| B1 | Fee attribution: A calls `run(0)`, which reverts | BLOCK `revert` with the budget it would burn; `--prove-burn` sends it anyway to put "approved, reverted, budget spent, sender paid nothing" on chain |
| B2 | Fee attribution: A pays for its own `run(3)` (type 2) | sent, sender pays (`--interleave`) |

## Run it

Needs Node 20 or later.

```bash
git clone <this repo> gasward && cd gasward
npm ci
npm test                 # 19 offline tests: codec, guard, attribution, ledger, MCP end to end
npm run simulate         # full boundary run against a local fake chain (labelled SIMULATED)
```

### Live on Pharos Atlantic

```bash
cp .env.example .env     # testnet A/B/C burner keys (the kit's PRIVATE_KEY_A/B/C names also work) and your own RPC URL
npm run doctor           # RPC, chain id, accounts, and which sponsor holds your budgets
node scripts/verify-boundaries.mjs                     # preview only, sends nothing
node scripts/verify-boundaries.mjs --broadcast --prove-burn --interleave --send-declined
node bin/gasward.mjs receipts --verify --ledger evidence/live/<timestamp>/receipts.jsonl
```

The full run sends at most five transactions: two sponsored controls, one forced revert (B1, spends about 0.0006 PROS of A's budget at 10 gwei), one self-paid call, and one declined call that C pays for itself (C needs a little PROS; the Step 2 wallets come pre-funded with about 0.02).

The Step 2 rules ask for at least two boundaries, at least one with on-chain evidence (a receipt, or `remainingBudgetWei` read at stated blocks before and after), plus a clean B control that does not count as a boundary. `SUBMISSION_PROOF.md` has a "Step 2 requirements" section that lists which cases meet each rule, with block numbers and budget reads, and `proof.json` > `summary.step2Met` checks it.

### Use it from an agent

```bash
claude mcp add gasward -- node /path/to/gasward/src/server.mjs
```

Run that from the folder that holds your `.env` (the server reads `.env` from its working directory). See [examples/agent-demo.md](examples/agent-demo.md) for a sample session.

### Command line

```bash
node bin/gasward.mjs status
node bin/gasward.mjs check A "run(uint256)" 7
node bin/gasward.mjs send  A "run(uint256)" 7 --reason "daily job"
node bin/gasward.mjs explain 0x<txhash>
node bin/gasward.mjs receipts --verify
```

## Configuration

All settings are environment variables (see `.env.example`). The sponsor defaults to the starter kit's `ChallengeSponsor` (`0xfa21…431B`). The challenge guide also names `0x78e4…dA66`; `npm run doctor` reads both and tells you which one holds budgets for your accounts, and `GASWARD_PAYER` switches it.

## Layout

```
src/codec.mjs        0x53 encoder/decoder written from the spec (canonical r/s, sender recovery)
src/sponsor.mjs      read-only views of the sponsor and the SponsorRegistry vault
src/guard.mjs        the checks; never signs
src/send.mjs         signing and broadcast; refuses a BLOCK verdict
src/attribution.mjs  who paid, from four independent facts
src/ledger.mjs       hash-chained JSONL receipts and their verification
src/server.mjs       MCP server (stdio)
bin/gasward.mjs         command line
scripts/             boundary verification and the offline simulation
test/                node:test suite and the fake chain used offline
```

## Honest limits

- The fake chain in `test/support/fakechain.mjs` follows the starter kit's contracts, the 0x53 spec and the Step 2 guide (declines are included and charged to the sender; funded accounts count as activated at nonce 0). Its gas numbers are fixed, so it is for tests and the labelled simulation only; live evidence comes from Pharos Atlantic.
- The policy check is exact for sponsors that expose `checkPayment`; for any other sponsor it relies on an `eth_call` of `willPay`, which may not match execution if the sponsor depends on block state.
- A simulation can pass and the real call still revert if state changes in between. Gasward lowers the risk; it cannot remove it.
- `ethers` depends on `ws`, which had a high-severity advisory (GHSA-37g9-w4hg-h9qr). Gasward pins the patched `ws` through `overrides` in `package.json`; it only uses HTTP providers in any case.

## Security

- Testnet burner keys only, kept in a local `.env` that is git-ignored. Never a mainnet key or a seed phrase.
- The MCP server never returns a key, and its tools have no parameter for a key, the payer, `payerData` or forcing a send.
- Receipts record the decision, the plan and the outcome; they contain addresses and hashes, never keys.

## License

MIT
