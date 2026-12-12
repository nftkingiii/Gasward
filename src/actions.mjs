// The four things an agent (or a person at the CLI) can ask Gasward to do.
// The MCP server and the CLI are thin wrappers around these.
import { ethers } from 'ethers';
import { evaluate } from './guard.mjs';
import { OUTCOME, sendSponsored } from './send.mjs';
import { attributeTx, snapshot } from './attribution.mjs';
import { readPool, readRules } from './sponsor.mjs';
import { toPlain, verifyLedger } from './ledger.mjs';
import { explorerTx } from './config.mjs';

/** Builds calldata from either raw `data` or a human signature like "run(uint256)" plus args. */
export function buildCalldata({ data, fn, args = [] }) {
  if (data && fn) throw new Error('Give either data or fn, not both.');
  if (data) return ethers.hexlify(data);
  if (!fn) return '0x';
  const sig = fn.trim().startsWith('function ') ? fn.trim() : `function ${fn.trim()}`;
  const iface = new ethers.Interface([sig]);
  const frag = iface.fragments[0];
  return iface.encodeFunctionData(frag, args);
}

function summarizeDecision(e) {
  return {
    verdict: e.verdict,
    explanation: e.explanation,
    account: e.account,
    sender: e.sender,
    payer: e.payer,
    call: e.call,
    plan: { gasLimit: e.plan.gasLimit, maxFeePerGas: e.plan.maxFeePerGas, reserveWei: e.plan.reserveWei, nonce: e.plan.nonce },
    sponsorDecision: e.sponsor.decision,
    simulation: e.simulation,
    budgetBeforeWei: e.budgetBeforeWei,
    wouldWasteWei: e.wouldWasteWei,
    checks: e.checks.map(({ id, status, message }) => ({ id, status, message })),
  };
}

export async function status(ctx) {
  const { cfg, rpc, accounts } = ctx;
  const [rules, pool] = await Promise.all([readRules(rpc, cfg.payer), readPool(rpc, cfg.sponsorRegistry, cfg.payer)]);
  const rows = [];
  for (const label of accounts.labels()) {
    const s = await snapshot(ctx, accounts.address(label));
    rows.push({
      account: label,
      address: s.address,
      canSign: accounts.canSign(label),
      activated: s.nonce > 0n || s.balanceWei > 0n, // v0.19: receiving funds activates an account, even at nonce 0
      balance: ethers.formatEther(s.balanceWei),
      sponsorBudget: s.budgetWei === null ? null : ethers.formatEther(s.budgetWei),
      granted: s.granted,
    });
  }
  return toPlain({
    network: { chainId: cfg.chainId, simulated: cfg.simulated },
    payer: cfg.payer,
    rules,
    pool: {
      locked: pool.lockedWei === null ? null : ethers.formatEther(pool.lockedWei),
      maxGasPriceGwei: pool.maxGasPriceWei === null ? null : ethers.formatUnits(pool.maxGasPriceWei, 'gwei'),
      exiting: pool.pendingExitWei ? pool.pendingExitWei > 0n : false,
    },
    accounts: rows,
    ledger: verifyLedger(cfg.ledgerPath),
  });
}

export async function check(ctx, input) {
  const evaluation = await evaluate(ctx, { account: input.account, to: input.to, data: buildCalldata(input), value: input.value ?? 0n, gasLimit: input.gasLimit ?? null });
  const receipt = ctx.ledger.append({ kind: 'check', intent: input.reason ?? null, decision: summarizeDecision(evaluation) });
  return toPlain({ ...summarizeDecision(evaluation), receipt: { seq: receipt.seq, hash: receipt.hash } });
}

export async function send(ctx, input) {
  const evaluation = await evaluate(ctx, { account: input.account, to: input.to, data: buildCalldata(input), value: input.value ?? 0n, gasLimit: input.gasLimit ?? null });
  const decision = ctx.ledger.append({ kind: 'send-decision', intent: input.reason ?? null, decision: summarizeDecision(evaluation) });
  if (evaluation.verdict !== 'ALLOW') {
    return toPlain({ sent: false, outcome: OUTCOME.NOT_SENT, ...summarizeDecision(evaluation), receipt: { seq: decision.seq, hash: decision.hash } });
  }
  const result = await sendSponsored(ctx, evaluation);
  const outcome = ctx.ledger.append({
    kind: 'send-outcome',
    decisionSeq: decision.seq,
    decisionHash: decision.hash,
    outcome: result.outcome,
    txHash: result.txHash,
    rejection: result.rejection,
    attribution: result.attribution,
  });
  return toPlain({
    sent: result.outcome !== OUTCOME.REJECTED,
    outcome: result.outcome,
    txHash: result.txHash,
    explorer: explorerTx(ctx.cfg, result.txHash),
    rejection: result.rejection,
    whoPaid: result.attribution?.feeBearer ?? null,
    attribution: result.attribution,
    verdict: evaluation.verdict,
    explanation: evaluation.explanation,
    receipts: [
      { seq: decision.seq, hash: decision.hash },
      { seq: outcome.seq, hash: outcome.hash },
    ],
  });
}

export async function explain(ctx, txHash) {
  return toPlain(await attributeTx(ctx, txHash));
}

export function receipts(ctx, { last = 20 } = {}) {
  const all = ctx.ledger.all();
  return toPlain({ integrity: verifyLedger(ctx.cfg.ledgerPath), receipts: all.slice(-last) });
}
