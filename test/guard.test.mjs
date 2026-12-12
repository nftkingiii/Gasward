// Guard and attribution against the offline fake chain (see test/support/fakechain.mjs).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createFakeChain, simEnv } from './support/fakechain.mjs';

let server;
let ctx;
let actions;
const APP = '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983';

before(async () => {
  const chain = createFakeChain();
  const l = await chain.listen();
  server = l.server;
  Object.assign(process.env, simEnv(l.url, path.join(mkdtempSync(path.join(tmpdir(), 'gasward-guard-')), 'receipts.jsonl')));
  ({ createContext: ctx } = await import('../src/context.mjs'));
  ctx = ctx();
  actions = await import('../src/actions.mjs');
});
after(() => server.close());

const call = (account, extra = {}) => ({ account, to: APP, fn: 'run(uint256)', args: [7], reason: 'test', ...extra });

test('an allowed call is ALLOWed with a sized gas limit and a reserve', async () => {
  const r = await actions.check(ctx, call('A'));
  assert.equal(r.verdict, 'ALLOW');
  assert.equal(r.sponsorDecision, 'Approved');
  assert.ok(BigInt(r.plan.gasLimit) < 60000n);
  assert.equal(BigInt(r.plan.reserveWei), BigInt(r.plan.gasLimit) * BigInt(r.plan.maxFeePerGas));
});

test('each sponsor rule maps to a BLOCK with a plain reason', async () => {
  const cases = [
    [call('C'), 'InsufficientBudget'],
    [call('A', { fn: 'ping()', args: [] }), 'WrongSelector'],
    [call('A', { value: '1' }), 'NonZeroValue'],
    [call('A', { gasLimit: '300001' }), 'GasLimitTooHigh'],
    [call('A', { to: '0x6971878d08a820dcd2ac83a879752788ade4f6c5' }), 'WrongTarget'],
  ];
  for (const [input, decision] of cases) {
    const r = await actions.check(ctx, input);
    assert.equal(r.verdict, 'BLOCK', decision);
    assert.equal(r.sponsorDecision, decision);
    assert.ok(r.explanation.length > 10);
  }
});

test('a call the sponsor approves but that would revert is blocked, with the budget it would burn', async () => {
  const r = await actions.check(ctx, call('A', { args: [0] }));
  assert.equal(r.verdict, 'BLOCK');
  assert.equal(r.sponsorDecision, 'Approved');
  assert.match(r.explanation, /ZeroInput/);
  assert.ok(BigInt(r.wouldWasteWei) > 0n);
});

test('send refuses a blocked call and never signs it', async () => {
  const before = (await actions.status(ctx)).accounts.find((a) => a.account === 'A');
  const r = await actions.send(ctx, call('A', { args: [0] }));
  assert.equal(r.sent, false);
  assert.equal(r.outcome, 'NOT_SENT_BLOCKED');
  const afterA = (await actions.status(ctx)).accounts.find((a) => a.account === 'A');
  assert.equal(afterA.sponsorBudget, before.sponsorBudget);
});

test('send includes an allowed call; the sponsor pays and the sender balance does not move', async () => {
  const r = await actions.send(ctx, call('B', { args: [11] }));
  assert.equal(r.outcome, 'INCLUDED');
  assert.equal(r.whoPaid, 'sponsor');
  assert.equal(r.attribution.classification, 'SPONSORED_OK');
  assert.equal(r.attribution.senderDeltaWei, '0');
  assert.equal(BigInt(r.attribution.budgetDeltaWei), -BigInt(r.attribution.quotaReserved[0].reservedWei));
  const again = await actions.explain(ctx, r.txHash);
  assert.equal(again.feeBearer, 'sponsor');
});

test('every decision lands in an intact receipt chain', () => {
  const r = actions.receipts(ctx, { last: 50 });
  assert.equal(r.integrity.ok, true);
  assert.ok(r.receipts.some((x) => x.kind === 'send-outcome'));
});

test('an account funded at nonce 0 counts as activated (Atlantic v0.19)', async () => {
  const s = await actions.status(ctx);
  for (const row of s.accounts) assert.equal(row.activated, true, row.account);
});

test('a declined call forced past the guard is included, fails, and the sender pays the gas', async () => {
  const { evaluate } = await import('../src/guard.mjs');
  const { sendSponsored, OUTCOME } = await import('../src/send.mjs');
  const e = await evaluate(ctx, { account: 'C', to: APP, data: actions.buildCalldata({ fn: 'run(uint256)', args: [7] }) });
  assert.equal(e.verdict, 'BLOCK');
  assert.match(e.explanation, /its own gas and a nonce/);
  const r = await sendSponsored(ctx, e, { force: true });
  assert.equal(r.outcome, OUTCOME.INCLUDED);
  assert.equal(r.attribution.status, 'reverted');
  assert.equal(r.attribution.classification, 'SPONSOR_DECLINED_AT_EXECUTION');
  assert.equal(r.attribution.feeBearer, 'sender');
  assert.equal(r.after.nonce, r.before.nonce + 1n);
  assert.equal(r.after.balanceWei, r.before.balanceWei - BigInt(r.attribution.feeWei));
});
