// Append-only, hash-chained receipts for every decision Gasward makes (sent or blocked).
// Each line carries the hash of the line before it, so editing or deleting a past receipt
// breaks `verifyLedger`. Receipts never contain keys.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';

export const GENESIS = ethers.ZeroHash;

export function toPlain(value) {
  return JSON.parse(JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

/** Stable JSON: object keys sorted, so the same receipt always hashes the same way. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export const receiptHash = (body) => ethers.keccak256(ethers.toUtf8Bytes(canonical(body)));

export function readLedger(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

export function openLedger(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  return {
    file,
    append(entry) {
      const prior = readLedger(file);
      const last = prior.at(-1);
      const body = toPlain({ seq: prior.length, at: new Date().toISOString(), prevHash: last ? last.hash : GENESIS, ...entry });
      const hash = receiptHash(body);
      const line = { ...body, hash };
      appendFileSync(file, `${JSON.stringify(line)}\n`);
      return line;
    },
    all: () => readLedger(file),
  };
}

export function verifyLedger(file) {
  const rows = readLedger(file);
  let prev = GENESIS;
  for (const [i, row] of rows.entries()) {
    const { hash, ...body } = row;
    if (row.seq !== i) return { ok: false, count: rows.length, badSeq: i, why: 'sequence gap' };
    if (row.prevHash !== prev) return { ok: false, count: rows.length, badSeq: i, why: 'chain link broken' };
    if (receiptHash(body) !== hash) return { ok: false, count: rows.length, badSeq: i, why: 'receipt edited' };
    prev = hash;
  }
  return { ok: true, count: rows.length, head: prev };
}
