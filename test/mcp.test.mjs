// End to end over MCP: an agent connects to the stdio server and can only use the five tools.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SIM_KEYS, createFakeChain, simEnv } from './support/fakechain.mjs';
import { REPO_ROOT } from '../src/config.mjs';

let server;
let client;
const APP = '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983';
const parse = (res) => JSON.parse(res.content[0].text);

before(async () => {
  const l = await createFakeChain().listen();
  server = l.server;
  const env = { ...process.env, ...simEnv(l.url, path.join(mkdtempSync(path.join(tmpdir(), 'gasward-mcp-')), 'receipts.jsonl')) };
  client = new Client({ name: 'gasward-test-agent', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(REPO_ROOT, 'src/server.mjs')], env, cwd: REPO_ROOT, stderr: 'ignore' }));
});
after(async () => {
  await client?.close();
  server?.close();
});

test('exposes exactly five tools and no way to pass a key, payer, payerData or force', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['gasward_check', 'gasward_explain_tx', 'gasward_receipts', 'gasward_send', 'gasward_status']);
  const props = tools.flatMap((t) => Object.keys(t.inputSchema?.properties ?? {}));
  for (const banned of ['key', 'privateKey', 'payer', 'payerData', 'force']) assert.ok(!props.includes(banned), banned);
  const status = parse(await client.callTool({ name: 'gasward_status', arguments: {} }));
  const text = JSON.stringify(status).toLowerCase();
  for (const key of Object.values(SIM_KEYS)) assert.ok(!text.includes(key.slice(2).toLowerCase()), 'status must not leak a key');
});

test('an agent call that would revert is refused, an allowed one is sent and attributed', async () => {
  const blocked = parse(await client.callTool({ name: 'gasward_send', arguments: { account: 'A', to: APP, fn: 'run(uint256)', args: ['0'], reason: 'agent tries a bad input' } }));
  assert.equal(blocked.sent, false);
  assert.match(blocked.explanation, /ZeroInput/);
  const ok = parse(await client.callTool({ name: 'gasward_send', arguments: { account: 'A', to: APP, fn: 'run(uint256)', args: ['5'], reason: 'agent does its job' } }));
  assert.equal(ok.outcome, 'INCLUDED');
  assert.equal(ok.whoPaid, 'sponsor');
  const explained = parse(await client.callTool({ name: 'gasward_explain_tx', arguments: { txHash: ok.txHash } }));
  assert.equal(explained.classification, 'SPONSORED_OK');
  const rec = parse(await client.callTool({ name: 'gasward_receipts', arguments: { last: 10 } }));
  assert.equal(rec.integrity.ok, true);
  assert.ok(rec.receipts.some((r) => r.intent === 'agent tries a bad input'));
});

test('a missing reason is rejected by the schema', async () => {
  const res = await client.callTool({ name: 'gasward_check', arguments: { account: 'A', to: APP, fn: 'run(uint256)', args: ['1'] } }).catch((e) => ({ isError: true, content: [{ text: e.message }] }));
  assert.equal(res.isError, true);
});
