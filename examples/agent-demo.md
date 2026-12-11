# Agent demo

An agent connected to Gasward over MCP tries three things with account A. The first two would waste the sponsor's money, so Gasward refuses them before anything is signed. The third goes through, and the agent asks who paid.

Reproduce it with `npm run demo` (offline, against the fake chain; the output below is that SIMULATED run). On the testbench with a filled `.env`, `node scripts/agent-demo.mjs --live` runs the same conversation on Pharos Atlantic and sends one real sponsored transaction.

Connect your own agent instead:

```bash
claude mcp add gasward -- node /path/to/gasward/src/server.mjs
```

```text
# Gasward agent demo (SIMULATED, offline fake chain)

> agent calls gasward_status {}
{
  "rules": {
    "kind": "budget-sponsor",
    "allowedTarget": "0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983",
    "allowedSelector": "0xa444f5e9",
    "maxGasLimitPerTx": "300000",
    "paused": false
  },
  "accounts": [
    {
      "account": "A",
      "activated": true,
      "sponsorBudget": "0.005"
    },
    {
      "account": "B",
      "activated": true,
      "sponsorBudget": "0.005"
    },
    {
      "account": "C",
      "activated": true,
      "sponsorBudget": "0.0"
    }
  ]
}

> agent calls gasward_send {"account":"A","to":"0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983","fn":"run(uint256)","args":["0"],"reason":"agent retries a job with an empty input"}
{
  "verdict": "BLOCK",
  "sent": false,
  "outcome": "NOT_SENT_BLOCKED",
  "explanation": "The call would fail with ZeroInput(). The sponsor approves before the call runs, so sending it would still spend 0.00015 PROS of A's budget for nothing.",
  "wouldWasteWei": "150000000000000"
}

> agent calls gasward_send {"account":"A","to":"0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983","fn":"ping()","reason":"agent wants a health check paid by the sponsor"}
{
  "verdict": "BLOCK",
  "sent": false,
  "outcome": "NOT_SENT_BLOCKED",
  "explanation": "The sponsor would refuse: it only pays for calls to function 0xa444f5e9.",
  "wouldWasteWei": "0"
}

> agent calls gasward_send {"account":"A","to":"0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983","fn":"run(uint256)","args":["42"],"reason":"agent runs the real job"}
{
  "verdict": "ALLOW",
  "sent": true,
  "outcome": "INCLUDED",
  "explanation": "Safe to send. The sponsor approves and the call succeeds in simulation. It reserves 0.000028215 PROS of A's budget, and the sponsor settles the actual gas used.",
  "txHash": "0x7ddf4b0bba3fdb2ef1d8681b6e51d056acb6a518eec8381df6ffb45cf8c7c4e5",
  "whoPaid": "sponsor"
}

> agent calls gasward_explain_tx {"txHash":"0x7ddf4b0bba3fdb2ef1d8681b6e51d056acb6a518eec8381df6ffb45cf8c7c4e5"}
{
  "classification": "SPONSORED_OK",
  "feeBearer": "sponsor",
  "feeWei": "23512000000000",
  "senderDeltaWei": "0",
  "budgetDeltaWei": "-28215000000000"
}

> agent calls gasward_receipts {"last":3}
{
  "integrity": {
    "ok": true,
    "count": 4,
    "head": "0xeece7b1cbc6bd32c43ee258db3b0668e6f14554f66ab80f10335b9ec922cdd01"
  },
  "last": [
    {
      "seq": 1,
      "kind": "send-decision",
      "intent": "agent wants a health check paid by the sponsor",
      "verdict": "BLOCK"
    },
    {
      "seq": 2,
      "kind": "send-decision",
      "intent": "agent runs the real job",
      "verdict": "ALLOW"
    },
    {
      "seq": 3,
      "kind": "send-outcome",
      "verdict": "INCLUDED"
    }
  ]
}
```
