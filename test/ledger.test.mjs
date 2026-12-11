import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openLedger, verifyLedger } from '../src/ledger.mjs';

function fresh() {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'gasward-ledger-')), 'receipts.jsonl');
  const l = openLedger(file);
  l.append({ kind: 'check', amount: 5n });
  l.append({ kind: 'send-decision', verdict: 'BLOCK' });
  l.append({ kind: 'check', verdict: 'ALLOW' });
  return file;
}

test('an untouched ledger verifies', () => {
  const res = verifyLedger(fresh());
  assert.equal(res.ok, true);
  assert.equal(res.count, 3);
});

test('editing a receipt is detected', () => {
  const file = fresh();
  const lines = readFileSync(file, 'utf8').trim().split('\n');
  lines[1] = lines[1].replace('"BLOCK"', '"ALLOW"');
  writeFileSync(file, `${lines.join('\n')}\n`);
  assert.deepEqual({ ok: verifyLedger(file).ok, badSeq: verifyLedger(file).badSeq, why: verifyLedger(file).why }, { ok: false, badSeq: 1, why: 'receipt edited' });
});

test('deleting a receipt is detected', () => {
  const file = fresh();
  const lines = readFileSync(file, 'utf8').trim().split('\n');
  lines.splice(1, 1);
  writeFileSync(file, `${lines.join('\n')}\n`);
  assert.equal(verifyLedger(file).ok, false);
});
