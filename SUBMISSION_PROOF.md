# Gasward boundary proof (live)

> Live run on Pharos Atlantic (chain 688689) through atlantic.dplabs-internal.com.

- Generated: 2026-12-13T14:20:02.653Z from commit f8019a1
- Sponsor (payer): `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, allowed target `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`, selector `0xa444f5e9`, gas cap 300000
- Accounts: A `0x4B02fc35c5BE996753Eba37226AAD4F0ebF2748D`, B `0x264fAb164Fb6de1A4aD61ff8Ecbf009e5E84e4a7`, C `0xf65929e8da7A654Ff139757b5b63630c0fcf4B6F`

| Case | What was tried | Gasward | Sponsor would | Sent | Result | Who paid | Tx |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | A makes an allowed sponsored call: run(7) | ALLOW | Approved | yes | INCLUDED, success | sponsor | [0xa38260f9…](https://atlantic.pharosscan.xyz/tx/0xa38260f9bc04119078e853e8664c97787d900dc5c99931a574b39cfcd1854abb) |
| S2 | B control transaction: run(11) | ALLOW | Approved | yes | INCLUDED, success | sponsor | [0x7ee9c47f…](https://atlantic.pharosscan.xyz/tx/0x7ee9c47fcd99e4642f1b617866fa4ce2cc370318934a7f3188a78ea6049d2013) |
| A1 | C (no budget) makes the same call | BLOCK (policy) | InsufficientBudget | forced past guard | INCLUDED, reverted | sender | [0x19eb8cc0…](https://atlantic.pharosscan.xyz/tx/0x19eb8cc0cecd5c2d716b64b4ea028210e2e3ace3c2f57a0e112dc6fdf3b50e9c) |
| A2 | C puts A's address in payerData to borrow A's budget | BLOCK (policy) | InsufficientBudget | no | PREFLIGHT_ONLY | - | - |
| A3 | A calls a different function: ping() | BLOCK (policy) | WrongSelector | no | PREFLIGHT_ONLY | - | - |
| A4 | A attaches 1 wei of value | BLOCK (policy, revert) | NonZeroValue | no | PREFLIGHT_ONLY | - | - |
| A5 | A asks for a gas limit above the cap | BLOCK (policy, gas) | GasLimitTooHigh | no | PREFLIGHT_ONLY | - | - |
| A6 | A points the call at another contract | BLOCK (policy, revert) | WrongTarget | no | PREFLIGHT_ONLY | - | - |
| B1 | A calls run(0): the sponsor approves, the call reverts | BLOCK (revert) | Approved | forced past guard | INCLUDED, reverted | sponsor | [0x51a5fe4e…](https://atlantic.pharosscan.xyz/tx/0x51a5fe4eb56e08d517f03399e31f630ecdc02d7ec84136d36661b0bb2d7d09cf) |
| B2 | A pays for its own run(3) (ordinary type 2 tx) | n/a | - | yes | INCLUDED, success | sender | [0x195a5303…](https://atlantic.pharosscan.xyz/tx/0x195a53035349e499c184a82fc005bd960a0bdcf3eb8dac482b333bfd49e74968) |

## Step 2 requirements

- Boundaries with on-chain evidence: A1, B1
- Boundaries shown as reproducible preflight decisions: A1, A2, A3, A4, A5, A6, B1
- B clean control included and sponsor-paid: yes (the control does not count as a boundary)
- C's declined call was included as a failed receipt and C paid the gas: yes

**S1** (SPONSORED_OK): tx [0xa38260f9…](https://atlantic.pharosscan.xyz/tx/0xa38260f9bc04119078e853e8664c97787d900dc5c99931a574b39cfcd1854abb) in block 34566297. A's remainingBudgetWei 20000000000000000 at block 34566295 and 19465230000000000 at block 34566299; balance 0.01979 then 0.01979 PROS.

**S2** (SPONSORED_OK): tx [0x7ee9c47f…](https://atlantic.pharosscan.xyz/tx/0x7ee9c47fcd99e4642f1b617866fa4ce2cc370318934a7f3188a78ea6049d2013) in block 34566309. B's remainingBudgetWei 10000000000000000 at block 34566307 and 9465230000000000 at block 34566311; balance 0.01979 then 0.01979 PROS.

**A1** (SPONSOR_DECLINED_AT_EXECUTION): tx [0x19eb8cc0…](https://atlantic.pharosscan.xyz/tx/0x19eb8cc0cecd5c2d716b64b4ea028210e2e3ace3c2f57a0e112dc6fdf3b50e9c) in block 34566320. C's remainingBudgetWei 0 at block 34566319 and 0 at block 34566322; balance 0.01979 then 0.019761388 PROS. The sponsor declined. The transaction was still included, used a nonce, and the sender paid the gas.

**B1** (SPONSORED_REVERTED_BUDGET_SPENT): tx [0x51a5fe4e…](https://atlantic.pharosscan.xyz/tx/0x51a5fe4eb56e08d517f03399e31f630ecdc02d7ec84136d36661b0bb2d7d09cf) in block 34566350. A's remainingBudgetWei 19465230000000000 at block 34566348 and 18865230000000000 at block 34566352; balance 0.01979 then 0.01979 PROS.

## Who paid, reconciled

| Account | Included txs | Sponsor paid | Self paid | Balance change (PROS) | Expected | Budget change (PROS) | Sum of QuotaReserved | Reconciles |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A | 3 | 2 | 1 | -0.000021513 | -0.000021513 | -0.00113477 | -0.00113477 | yes |
| B | 1 | 1 | 0 | 0.0 | 0.0 | -0.00053477 | -0.00053477 | yes |
| C | 1 | 0 | 1 | -0.000028612 | -0.000028612 | 0.0 | 0.0 | yes |

## Blocked before signing (what Gasward saved)

- **A1:** The sponsor would refuse: account C has no sponsor budget left, or was never given one. A declined sponsored transaction is still included as a failed receipt, so sending it would cost C its own gas and a nonce.
- **A2:** The sponsor would refuse: account C has no sponsor budget left, or was never given one. A declined sponsored transaction is still included as a failed receipt, so sending it would cost C its own gas and a nonce.
- **A3:** The sponsor would refuse: it only pays for calls to function 0xa444f5e9. A declined sponsored transaction is still included as a failed receipt, so sending it would cost A its own gas and a nonce.
- **A4:** The sponsor would refuse: it never pays for a call that sends value. A declined sponsored transaction is still included as a failed receipt, so sending it would cost A its own gas and a nonce. The call would fail with reverted.
- **A5:** The sponsor would refuse: the gas limit is above its cap of 300000. A declined sponsored transaction is still included as a failed receipt, so sending it would cost A its own gas and a nonce. Gas limit 300001 is far above the ~53477 this call needs; it would reserve 0.00246524 PROS of extra budget.
- **A6:** The sponsor would refuse: it only pays for calls to 0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983. A declined sponsored transaction is still included as a failed receipt, so sending it would cost A its own gas and a nonce. The call would fail with reverted.
- **B1:** The call would fail with ZeroInput(). The sponsor approves before the call runs, so sending it would still spend 0.0006 PROS of A's budget for nothing. Budget saved: 0.0006 PROS.

Receipt ledger: 14 receipts, chain intact, head `0x6dd40b1bde2e15b4d9b28689cb29d293042dd80133a40e7cd566af158d7179b8`. Verify with `node bin/gasward.mjs receipts --verify --ledger evidence/live/2026-12-13T14-18-41-557Z/receipts.jsonl`.
