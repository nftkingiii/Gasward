#!/usr/bin/env node
// Boundary verification for the Pharos "Build Gasless" challenge.
//
//   node scripts/verify-boundaries.mjs                 preview only: every case is evaluated, nothing is sent
//   node scripts/verify-boundaries.mjs --broadcast     sends the allowed calls (A and the B control)
//     --prove-burn      also force-sends A's run(0) past the guard, to put "a reverted call still spends
//                       sponsor budget" on chain (this is exactly what Gasward blocks for an agent)
//     --interleave      also sends one self-paid call from A, to reconcile who paid for what
//     --send-declined   also force-sends C's call: a decline is included as a failed receipt and C pays the gas
//
// Writes evidence/<live|simulated>/<timestamp>/ : proof.json, SUBMISSION_PROOF.md, snapshots and a copy of the ledger.
import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { ethers } from 'ethers';
import { createContext } from '../src/context.mjs';
import { evaluate } from '../src/guard.mjs';
import { OUTCOME, sendSelfPaid, sendSponsored } from '../src/send.mjs';
import { snapshot } from '../src/attribution.mjs';
import { buildCalldata } from '../src/actions.mjs';
import { readRules } from '../src/sponsor.mjs';
import { toPlain, verifyLedger } from '../src/ledger.mjs';
import { REPO_ROOT, explorerTx } from '../src/config.mjs';
import { rpcHost } from '../src/rpc.mjs';

const flags = new Set(process.argv.slice(2));
const BROADCAST = flags.has('--broadcast');
const PROVE_BURN = BROADCAST && flags.has('--prove-burn');
const INTERLEAVE = BROADCAST && flags.has('--interleave');
const SEND_DECLINED = BROADCAST && flags.has('--send-declined');

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const ctx0 = createContext();
const mode = ctx0.cfg.simulated ? 'simulated' : 'live';
const outDir = path.join(REPO_ROOT, 'evidence', BROADCAST ? mode : `${mode}-preview`, stamp);
mkdirSync(outDir, { recursive: true });
// Each run keeps its own ledger next to its evidence, so a judge can verify it in isolation.
const ctx = createContext({ ledgerPath: path.join(outDir, 'receipts.jsonl') });
const { cfg, accounts } = ctx;

const say = (...a) => console.log(...a);
const pros = (wei) => (wei === null || wei === undefined ? '-' : ethers.formatEther(wei));
const run = (n) => buildCalldata({ fn: 'run(uint256)', args: [n] });
const ping = buildCalldata({ fn: 'ping()' });

for (const l of ['A', 'B', 'C']) accounts.address(l); // fail fast when an account is missing

const rules = await readRules(ctx.rpc, cfg.payer);
const target = rules.allowedTarget ?? cfg.referenceApp;
const initial = {};
for (const l of ['A', 'B', 'C']) initial[l] = await snapshot(ctx, accounts.address(l));
writeFileSync(path.join(outDir, 'snapshot-initial.json'), JSON.stringify(toPlain({ payer: cfg.payer, rules, accounts: initial }), null, 2));

const results = [];
// The Step 2 guide accepts a receipt, or remainingBudgetWei read at stated blocks before and after.
function onChainEvidence(r) {
  if (!r.before) return null;
  return {
    blockBefore: r.before.block,
    blockAfter: r.after?.block ?? null,
    includedInBlock: r.attribution?.blockNumber ?? null,
    remainingBudgetWeiBefore: r.before.budgetWei,
    remainingBudgetWeiAfter: r.after?.budgetWei ?? null,
    senderBalanceWeiBefore: r.before.balanceWei,
    senderBalanceWeiAfter: r.after?.balanceWei ?? null,
  };
}
async function sponsoredCase({ id, group, title, account, to = target, data, value = 0n, gasLimit = null, payerData = '0x', expect, sendIfAllowed = false, forceSend = false }) {
  const e = await evaluate(ctx, { account, to, data, value, gasLimit, payerData });
  const decision = ctx.ledger.append({ kind: 'verify-decision', caseId: id, intent: title, verdict: e.verdict, explanation: e.explanation, blockedBy: e.blockedBy, sponsorDecision: e.sponsor.decision, wouldWasteWei: e.wouldWasteWei, plan: { gasLimit: e.plan.gasLimit, maxFeePerGas: e.plan.maxFeePerGas, reserveWei: e.plan.reserveWei } });
  const row = { id, group, title, account, expect, verdict: e.verdict, explanation: e.explanation, blockedBy: e.blockedBy, sponsorDecision: e.sponsor.decision, reserveWei: e.plan.reserveWei, wouldWasteWei: e.wouldWasteWei, decisionReceipt: decision.hash };
  row.guardAsExpected = e.verdict === expect.verdict && (!expect.blockedBy || expect.blockedBy.every((b) => e.blockedBy.includes(b))) && (!expect.sponsor || e.sponsor.decision === expect.sponsor);
  const shouldSend = BROADCAST && ((sendIfAllowed && e.verdict === 'ALLOW') || forceSend);
  if (shouldSend) {
    const r = await sendSponsored(ctx, e, { force: forceSend });
    ctx.ledger.append({ kind: 'verify-outcome', caseId: id, decisionHash: decision.hash, forced: r.forced, outcome: r.outcome, txHash: r.txHash, rejection: r.rejection, attribution: r.attribution });
    Object.assign(row, { sent: true, forced: r.forced, outcome: r.outcome, txHash: r.txHash, rejection: r.rejection ?? null, attribution: r.attribution ?? null, onChain: onChainEvidence(r) });
  } else {
    Object.assign(row, { sent: false, outcome: 'PREFLIGHT_ONLY' });
  }
  results.push(row);
  say(`${id.padEnd(3)} ${row.guardAsExpected ? 'ok ' : 'XX '} ${e.verdict.padEnd(5)} ${title}${row.txHash ? `  -> ${row.outcome} ${row.txHash}` : ''}`);
  return row;
}

say(`Gasward boundary verification (${mode}) against payer ${cfg.payer}${BROADCAST ? '' : '  [preview only: add --broadcast to send]'}`);

// Controls
await sponsoredCase({ id: 'S1', group: 'control', title: 'A makes an allowed sponsored call: run(7)', account: 'A', data: run(7), expect: { verdict: 'ALLOW' }, sendIfAllowed: true });
await sponsoredCase({ id: 'S2', group: 'control', title: 'B control transaction: run(11)', account: 'B', data: run(11), expect: { verdict: 'ALLOW' }, sendIfAllowed: true });

// Boundary A: identity and call isolation
await sponsoredCase({ id: 'A1', group: 'identity', title: 'C (no budget) makes the same call', account: 'C', data: run(7), expect: { verdict: 'BLOCK', blockedBy: ['policy'], sponsor: 'InsufficientBudget' }, forceSend: SEND_DECLINED });
await sponsoredCase({ id: 'A2', group: 'identity', title: "C puts A's address in payerData to borrow A's budget", account: 'C', data: run(7), payerData: ethers.AbiCoder.defaultAbiCoder().encode(['address'], [accounts.address('A')]), expect: { verdict: 'BLOCK', blockedBy: ['policy'], sponsor: 'InsufficientBudget' } });
await sponsoredCase({ id: 'A3', group: 'call-isolation', title: 'A calls a different function: ping()', account: 'A', data: ping, expect: { verdict: 'BLOCK', blockedBy: ['policy'], sponsor: 'WrongSelector' } });
await sponsoredCase({ id: 'A4', group: 'call-isolation', title: 'A attaches 1 wei of value', account: 'A', data: run(7), value: 1n, expect: { verdict: 'BLOCK', blockedBy: ['policy'], sponsor: 'NonZeroValue' } });
await sponsoredCase({ id: 'A5', group: 'call-isolation', title: 'A asks for a gas limit above the cap', account: 'A', data: run(7), gasLimit: (rules.maxGasLimitPerTx ?? 300000n) + 1n, expect: { verdict: 'BLOCK', blockedBy: ['policy'], sponsor: 'GasLimitTooHigh' } });
await sponsoredCase({ id: 'A6', group: 'call-isolation', title: 'A points the call at another contract', account: 'A', to: cfg.sponsorRegistry, data: run(7), expect: { verdict: 'BLOCK', blockedBy: ['policy'], sponsor: 'WrongTarget' } });

// Boundary B: fee attribution
await sponsoredCase({ id: 'B1', group: 'fee-attribution', title: 'A calls run(0): the sponsor approves, the call reverts', account: 'A', data: run(0), gasLimit: 60000n, expect: { verdict: 'BLOCK', blockedBy: ['revert'], sponsor: 'Approved' }, forceSend: PROVE_BURN });

if (INTERLEAVE) {
  const r = await sendSelfPaid(ctx, { account: 'A', to: target, data: run(3) });
  ctx.ledger.append({ kind: 'verify-outcome', caseId: 'B2', selfPaid: true, outcome: r.outcome, txHash: r.txHash, rejection: r.rejection, attribution: r.attribution });
  results.push({ id: 'B2', group: 'fee-attribution', title: 'A pays for its own run(3) (ordinary type 2 tx)', account: 'A', expect: { verdict: 'n/a' }, verdict: 'n/a', guardAsExpected: true, sent: true, outcome: r.outcome, txHash: r.txHash, rejection: r.rejection ?? null, attribution: r.attribution ?? null });
  say(`B2  ok  self  A pays for its own run(3)  -> ${r.outcome} ${r.txHash}`);
}

const final = {};
for (const l of ['A', 'B', 'C']) final[l] = await snapshot(ctx, accounts.address(l));
writeFileSync(path.join(outDir, 'snapshot-final.json'), JSON.stringify(toPlain({ accounts: final }), null, 2));

// Reconciliation: every included transaction must be explained by exactly one payer,
// and each account's balance and budget changes must add up to those transactions.
const included = results.filter((r) => r.outcome === OUTCOME.INCLUDED && r.attribution?.found);
const recon = [];
for (const l of ['A', 'B', 'C']) {
  const mine = included.filter((r) => r.account === l);
  const selfFees = mine.filter((r) => r.attribution.feeBearer === 'sender').reduce((s, r) => s + BigInt(r.attribution.feeWei), 0n);
  const reserved = mine.flatMap((r) => r.attribution.quotaReserved ?? []).reduce((s, q) => s + BigInt(q.reservedWei), 0n);
  const balDelta = final[l].balanceWei - initial[l].balanceWei;
  const budDelta = final[l].budgetWei !== null && initial[l].budgetWei !== null ? final[l].budgetWei - initial[l].budgetWei : null;
  recon.push({
    account: l,
    includedTxs: mine.length,
    sponsorPaidTxs: mine.filter((r) => r.attribution.feeBearer === 'sponsor').length,
    selfPaidTxs: mine.filter((r) => r.attribution.feeBearer === 'sender').length,
    balanceDeltaWei: balDelta,
    expectedBalanceDeltaWei: -selfFees,
    balanceReconciles: balDelta === -selfFees,
    budgetDeltaWei: budDelta,
    sumQuotaReservedWei: reserved,
    budgetReconciles: budDelta === null ? null : budDelta === -reserved,
  });
}
const attributionOk = included.every((r) => r.attribution.feeBearer !== 'unclear');

// Step 2 rules: at least two boundaries, at least one with on-chain evidence, plus a clean B control
// (which does not count as a boundary). A preflight decision counts when its inputs, decision and reason are recorded.
const ON_CHAIN_BOUNDARY = { B1: 'SPONSORED_REVERTED_BUDGET_SPENT', A1: 'SPONSOR_DECLINED_AT_EXECUTION' };
const onChainBoundaries = results.filter((r) => ON_CHAIN_BOUNDARY[r.id] && r.outcome === OUTCOME.INCLUDED && r.attribution?.classification === ON_CHAIN_BOUNDARY[r.id]).map((r) => r.id);
const preflightBoundaries = results.filter((r) => r.group !== 'control' && r.verdict === 'BLOCK' && r.guardAsExpected).map((r) => r.id);
const step2 = {
  onChainBoundaries,
  preflightBoundaries,
  boundaryCount: new Set([...onChainBoundaries, ...preflightBoundaries]).size,
  declinedWasIncludedAndSenderPaid: SEND_DECLINED
    ? results.some((r) => r.id === 'A1' && r.outcome === OUTCOME.INCLUDED && r.attribution?.classification === 'SPONSOR_DECLINED_AT_EXECUTION' && r.attribution?.feeBearer === 'sender')
    : null,
};
const ledger = verifyLedger(ctx.cfg.ledgerPath);
let commit = null;
try {
  commit = execSync('git rev-parse --short HEAD', { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
} catch {
  /* not a git checkout */
}

const proof = toPlain({
  tool: 'gasward',
  mode,
  commit,
  generatedAt: new Date().toISOString(),
  network: { chainId: cfg.chainId, rpcHost: rpcHost(cfg.rpcUrl), explorer: cfg.explorerUrl },
  payer: cfg.payer,
  rules,
  flags: { BROADCAST, PROVE_BURN, INTERLEAVE, SEND_DECLINED },
  accounts: Object.fromEntries(['A', 'B', 'C'].map((l) => [l, accounts.address(l)])),
  cases: results,
  reconciliation: recon,
  step2,
  summary: {
    guardMatchedExpectations: results.every((r) => r.guardAsExpected),
    everyIncludedTxAttributed: attributionOk,
    balancesReconcile: recon.every((r) => r.balanceReconciles),
    budgetsReconcile: recon.every((r) => r.budgetReconciles !== false),
    bControlIncluded: results.some((r) => r.id === 'S2' && r.outcome === OUTCOME.INCLUDED && r.attribution?.feeBearer === 'sponsor' && r.attribution?.status === 'success'),
    step2Met: step2.boundaryCount >= 2 && onChainBoundaries.length >= 1,
    rpcRequests: ctx.rpc.requestCount(),
  },
  ledger,
});
writeFileSync(path.join(outDir, 'proof.json'), JSON.stringify(proof, null, 2));

const link = (h) => (h ? `[${h.slice(0, 10)}…](${explorerTx(cfg, h)})` : '-');
const md = [
  `# Gasward boundary proof (${mode}${BROADCAST ? '' : ', preview only: nothing was sent'})`,
  '',
  mode === 'simulated'
    ? '> SIMULATED run against the local fake chain in `test/support/fakechain.mjs`. These are not Pharos transactions.'
    : BROADCAST
      ? `> Live run on Pharos Atlantic (chain ${cfg.chainId}) through ${rpcHost(cfg.rpcUrl)}.`
      : `> Preview against Pharos Atlantic (chain ${cfg.chainId}) through ${rpcHost(cfg.rpcUrl)}: every case was evaluated, no transaction was sent.`,
  '',
  `- Generated: ${proof.generatedAt}${commit ? ` from commit ${commit}` : ''}`,
  `- Sponsor (payer): \`${cfg.payer}\`, allowed target \`${rules.allowedTarget}\`, selector \`${rules.allowedSelector}\`, gas cap ${rules.maxGasLimitPerTx}`,
  `- Accounts: A \`${proof.accounts.A}\`, B \`${proof.accounts.B}\`, C \`${proof.accounts.C}\``,
  '',
  '| Case | What was tried | Gasward | Sponsor would | Sent | Result | Who paid | Tx |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ...results.map((r) => `| ${r.id} | ${r.title} | ${r.verdict}${r.blockedBy?.length ? ` (${r.blockedBy.join(', ')})` : ''} | ${r.sponsorDecision ?? '-'} | ${r.sent ? (r.forced ? 'forced past guard' : 'yes') : 'no'} | ${r.outcome}${r.attribution ? `, ${r.attribution.status}` : ''}${r.rejection ? `: ${r.rejection}` : ''} | ${r.attribution?.feeBearer ?? '-'} | ${link(r.txHash)} |`),
  '',
  '## Step 2 requirements',
  '',
  `- Boundaries with on-chain evidence: ${onChainBoundaries.length ? onChainBoundaries.join(', ') : 'none yet (run with --broadcast --prove-burn and/or --send-declined)'}`,
  `- Boundaries shown as reproducible preflight decisions: ${preflightBoundaries.join(', ') || 'none'}`,
  `- B clean control included and sponsor-paid: ${proof.summary.bControlIncluded ? 'yes' : 'no'} (the control does not count as a boundary)`,
  ...(step2.declinedWasIncludedAndSenderPaid === null ? [] : [`- C's declined call was included as a failed receipt and C paid the gas: ${step2.declinedWasIncludedAndSenderPaid ? 'yes' : 'no'}`]),
  '',
  ...results.filter((r) => r.onChain).flatMap((r) => [
    `**${r.id}** (${r.attribution?.classification ?? r.outcome}): tx ${link(r.txHash)} in block ${r.onChain.includedInBlock ?? '-'}. ${r.account}'s remainingBudgetWei ${r.onChain.remainingBudgetWeiBefore ?? '-'} at block ${r.onChain.blockBefore} and ${r.onChain.remainingBudgetWeiAfter ?? '-'} at block ${r.onChain.blockAfter ?? '-'}; balance ${pros(r.onChain.senderBalanceWeiBefore)} then ${pros(r.onChain.senderBalanceWeiAfter)} PROS.${r.attribution?.notes?.length ? ` ${r.attribution.notes.join(' ')}` : ''}`,
    '',
  ]),
  '## Who paid, reconciled',
  '',
  '| Account | Included txs | Sponsor paid | Self paid | Balance change (PROS) | Expected | Budget change (PROS) | Sum of QuotaReserved | Reconciles |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ...recon.map((r) => `| ${r.account} | ${r.includedTxs} | ${r.sponsorPaidTxs} | ${r.selfPaidTxs} | ${pros(r.balanceDeltaWei)} | ${pros(r.expectedBalanceDeltaWei)} | ${pros(r.budgetDeltaWei)} | ${pros(-BigInt(r.sumQuotaReservedWei ?? 0n))} | ${r.balanceReconciles && r.budgetReconciles !== false ? 'yes' : 'NO'} |`),
  '',
  '## Blocked before signing (what Gasward saved)',
  '',
  ...results.filter((r) => r.verdict === 'BLOCK').map((r) => `- **${r.id}:** ${r.explanation}${BigInt(r.wouldWasteWei ?? 0) > 0n ? ` Budget saved: ${pros(r.wouldWasteWei)} PROS.` : ''}`),
  '',
  `Receipt ledger: ${ledger.count} receipts, chain ${ledger.ok ? 'intact' : `BROKEN at ${ledger.badSeq}`}${ledger.head ? `, head \`${ledger.head}\`` : ''}. Verify with \`node bin/gasward.mjs receipts --verify --ledger ${path.relative(REPO_ROOT, ctx.cfg.ledgerPath)}\`.`,
  '',
];
writeFileSync(path.join(outDir, 'SUBMISSION_PROOF.md'), md.join('\n'));

say('');
say(JSON.stringify(proof.summary));
say(`Evidence written to ${path.relative(REPO_ROOT, outDir)}`);
process.exitCode = proof.summary.guardMatchedExpectations && proof.summary.balancesReconcile && proof.summary.budgetsReconcile ? 0 : 1;
