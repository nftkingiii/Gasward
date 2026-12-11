# Challenge requirements, and where each is met

| Requirement (from the challenge guide) | Where |
| --- | --- |
| A boundary-verification script | `scripts/verify-boundaries.mjs` |
| On-chain receipts for at least two boundary cases | B1 (approved, reverted, budget spent: forced with `--prove-burn`) and A1 (declined sponsor call: `--send-declined`), plus the S1/S2 controls and B2 self-paid. Hashes in `evidence/live/<run>/PROOF.md`. |
| A successful Account B control transaction | Case S2. `proof.json` > `summary.bControlIncluded` checks it was included, succeeded, the sponsor paid and B's balance did not move. |
| Reproducible | `npm ci && npm test && npm run simulate` offline; the live run is one command with a `.env`. Each run writes its own snapshots and receipt ledger. |
| Initial account and quota snapshots | `evidence/live/<run>/snapshot-initial.json` (and `snapshot-final.json`) |
| Transaction hashes, including the B control | `evidence/live/<run>/PROOF.md` and `proof.json` |
| Fee-attribution write-up | README, "Who paid?", and the per-account reconciliation table in `PROOF.md` |
| No private keys in the submission | Keys live only in a git-ignored `.env`; nothing Gasward writes contains a key. |

## Judging criteria

- **Practical engineering value**: an MCP server any agent can use today, which stops the two ways an agent wastes sponsor money (calls the sponsor declines, and calls the sponsor approves that then revert) and explains every payment afterwards.
- **Boundary verification**: ten cases across identity, call isolation and fee attribution, each run through the same guard the agent uses, with the guard's verdict checked against the expected one.
- **Reproducibility**: 17 offline tests, an offline end-to-end simulation, and a tamper-evident receipt ledger per run (`node bin/gasward.mjs receipts --verify --ledger <file>`).
