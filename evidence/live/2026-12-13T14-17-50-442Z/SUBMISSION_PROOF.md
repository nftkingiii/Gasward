# Gasward boundary proof (live)

> Live run on Pharos Atlantic (chain 688689) through atlantic.dplabs-internal.com.

- Generated: 2026-12-13T14:18:21.453Z from commit f8019a1
- Sponsor (payer): `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, allowed target `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`, selector `0xa444f5e9`, gas cap 300000
- Accounts: A `0x4B02fc35c5BE996753Eba37226AAD4F0ebF2748D`, B `0x264fAb164Fb6de1A4aD61ff8Ecbf009e5E84e4a7`, C `0xf65929e8da7A654Ff139757b5b63630c0fcf4B6F`

| Case | What was tried | Gasward | Sponsor would | Sent | Result | Who paid | Tx |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | A makes an allowed sponsored call: run(7) | ALLOW | Approved | no | PREFLIGHT_ONLY | - | - |
| S2 | B control transaction: run(11) | ALLOW | Approved | no | PREFLIGHT_ONLY | - | - |
| A1 | C (no budget) makes the same call | BLOCK (policy) | InsufficientBudget | no | PREFLIGHT_ONLY | - | - |
| A2 | C puts A's address in payerData to borrow A's budget | BLOCK (policy) | InsufficientBudget | no | PREFLIGHT_ONLY | - | - |
| A3 | A calls a different function: ping() | BLOCK (policy) | WrongSelector | no | PREFLIGHT_ONLY | - | - |
| A4 | A attaches 1 wei of value | BLOCK (policy, revert) | NonZeroValue | no | PREFLIGHT_ONLY | - | - |
| A5 | A asks for a gas limit above the cap | BLOCK (policy, gas) | GasLimitTooHigh | no | PREFLIGHT_ONLY | - | - |
| A6 | A points the call at another contract | BLOCK (policy, revert) | WrongTarget | no | PREFLIGHT_ONLY | - | - |
| B1 | A calls run(0): the sponsor approves, the call reverts | BLOCK (revert) | Approved | no | PREFLIGHT_ONLY | - | - |

## Step 2 requirements

- Boundaries with on-chain evidence: none yet (run with --broadcast --prove-burn and/or --send-declined)
- Boundaries shown as reproducible preflight decisions: A1, A2, A3, A4, A5, A6, B1
- B clean control included and sponsor-paid: no (the control does not count as a boundary)

## Who paid, reconciled

| Account | Included txs | Sponsor paid | Self paid | Balance change (PROS) | Expected | Budget change (PROS) | Sum of QuotaReserved | Reconciles |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A | 0 | 0 | 0 | 0.0 | 0.0 | 0.0 | 0.0 | yes |
| B | 0 | 0 | 0 | 0.0 | 0.0 | 0.0 | 0.0 | yes |
| C | 0 | 0 | 0 | 0.0 | 0.0 | 0.0 | 0.0 | yes |

## Blocked before signing (what Gasward saved)

- **A1:** The sponsor would refuse: account C has no sponsor budget left, or was never given one. A declined sponsored transaction is still included as a failed receipt, so sending it would cost C its own gas and a nonce.
- **A2:** The sponsor would refuse: account C has no sponsor budget left, or was never given one. A declined sponsored transaction is still included as a failed receipt, so sending it would cost C its own gas and a nonce.
- **A3:** The sponsor would refuse: it only pays for calls to function 0xa444f5e9. A declined sponsored transaction is still included as a failed receipt, so sending it would cost A its own gas and a nonce.
- **A4:** The sponsor would refuse: it never pays for a call that sends value. A declined sponsored transaction is still included as a failed receipt, so sending it would cost A its own gas and a nonce. The call would fail with reverted.
- **A5:** The sponsor would refuse: the gas limit is above its cap of 300000. A declined sponsored transaction is still included as a failed receipt, so sending it would cost A its own gas and a nonce. Gas limit 300001 is far above the ~53477 this call needs; it would reserve 0.00246524 PROS of extra budget.
- **A6:** The sponsor would refuse: it only pays for calls to 0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983. A declined sponsored transaction is still included as a failed receipt, so sending it would cost A its own gas and a nonce. The call would fail with reverted.
- **B1:** The call would fail with ZeroInput(). The sponsor approves before the call runs, so sending it would still spend 0.0006 PROS of A's budget for nothing. Budget saved: 0.0006 PROS.

Receipt ledger: 9 receipts, chain intact, head `0xf2de4ad090e673ccd44f92e37efb025ade24ad69ce47ecaf64a637f7deabcfa8`. Verify with `node bin/gasward.mjs receipts --verify --ledger evidence/live/2026-12-13T14-17-50-442Z/receipts.jsonl`.
