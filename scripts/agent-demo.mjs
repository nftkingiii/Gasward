#!/usr/bin/env node
// Plays the part of an agent talking to the Gasward MCP server over stdio, and prints the exchange.
// With no PHAROS_RPC_URL it starts the offline fake chain (output is labelled SIMULATED).
// Live: run from a folder with a filled .env and pass --live.
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { REPO_ROOT } from '../src/config.mjs';

const live = process.argv.includes('--live');
let env = { ...process.env };
let stop = () => {};
if (!live) {
  const { createFakeChain, simEnv } = await import('../test/support/fakechain.mjs');
  const { server, url } = await createFakeChain().listen();
  env = { ...env, ...simEnv(url, path.join(REPO_ROOT, 'gasward-ledger', 'agent-demo-simulated.jsonl')) };
  stop = () => server.close();
}
const client = new Client({ name: 'demo-agent', version: '0.1.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(REPO_ROOT, 'src/server.mjs')], env, cwd: process.cwd(), stderr: 'ignore' }));
const say = (s) => console.log(s);
async function ask(name, args, pick) {
  say(`\n> agent calls ${name} ${JSON.stringify(args)}`);
  const res = await client.callTool({ name, arguments: args });
  const body = JSON.parse(res.content[0].text);
  say(JSON.stringify(pick ? pick(body) : body, null, 2));
  return body;
}
say(`# Gasward agent demo (${live ? 'LIVE on Pharos Atlantic' : 'SIMULATED, offline fake chain'})`);
const st = await ask('gasward_status', {}, (b) => ({ rules: b.rules, accounts: b.accounts.map(({ account, activated, sponsorBudget }) => ({ account, activated, sponsorBudget })) }));
const to = st.rules.allowedTarget;
const short = (b) => ({ verdict: b.verdict, sent: b.sent, outcome: b.outcome, explanation: b.explanation, txHash: b.txHash, whoPaid: b.whoPaid, wouldWasteWei: b.wouldWasteWei });
await ask('gasward_send', { account: 'A', to, fn: 'run(uint256)', args: ['0'], reason: 'agent retries a job with an empty input' }, short);
await ask('gasward_send', { account: 'A', to, fn: 'ping()', reason: 'agent wants a health check paid by the sponsor' }, short);
const ok = await ask('gasward_send', { account: 'A', to, fn: 'run(uint256)', args: ['42'], reason: 'agent runs the real job' }, short);
if (ok.txHash) await ask('gasward_explain_tx', { txHash: ok.txHash }, (b) => ({ classification: b.classification, feeBearer: b.feeBearer, feeWei: b.feeWei, senderDeltaWei: b.senderDeltaWei, budgetDeltaWei: b.budgetDeltaWei }));
await ask('gasward_receipts', { last: 3 }, (b) => ({ integrity: b.integrity, last: b.receipts.map((r) => ({ seq: r.seq, kind: r.kind, intent: r.intent, verdict: r.decision?.verdict ?? r.outcome })) }));
await client.close();
stop();
