# Step 2 requirements, and where each is met

Gasward is a Track 2 entry (a preflight tool), tested against `ChallengeSponsor` (`0xfa21…431B`) and the `ReferenceApp` from starter kit v0.20.0.

| Requirement (from the Step 2 guide) | Where |
| --- | --- |
| One reusable deliverable | The MCP server (`src/server.mjs`), the guard it uses (`src/guard.mjs`) and the CLI (`bin/gasward.mjs`). No copy of the reference contracts. |
| Two boundaries relevant to the work, at least one with on-chain evidence | On chain: B1 (approved, reverted, budget spent, forced with `--prove-burn`) and A1 (declined, included as a failed receipt, C paid the gas, forced with `--send-declined`). Each lists its receipt and `remainingBudgetWei` at stated blocks before and after. Preflight decisions with inputs, decision and reason: A1 to A6 and B1. See "Step 2 requirements" in `SUBMISSION_PROOF.md`. |
| One successful control transaction from B (not a boundary) | Case S2. `proof.json` > `summary.bControlIncluded` checks it was included, succeeded, the sponsor paid and B's balance did not move. |
| Source code, `SUBMISSION_PROOF.md` and evidence files | This repo, plus `evidence/live/<run>/` (`SUBMISSION_PROOF.md`, `proof.json`, snapshots, receipt ledger). |
| No private keys | Keys live only in a git-ignored `.env`; nothing Gasward writes contains a key. |
| Reproducible | `npm ci && npm test && npm run simulate` offline; the live run is one command with a `.env`. Each run writes its own snapshots and receipt ledger. |

## What Gasward adds

- **Practical engineering value**: an MCP server any agent can use today. It stops the two costly mistakes an agent makes with a sponsor: calls the sponsor declines (which on Pharos still cost the agent its own gas and a nonce) and calls the sponsor approves that then revert (which spend the sponsor's budget). It explains every payment afterwards.
- **Boundary verification**: ten cases across identity, call isolation and fee attribution, each run through the same guard the agent uses, with the guard's verdict checked against the expected one.
- **Reproducibility**: 19 offline tests, an offline end-to-end simulation, and a tamper-evident receipt ledger per run (`node bin/gasward.mjs receipts --verify --ledger <file>`).
