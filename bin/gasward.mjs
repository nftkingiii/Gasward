#!/usr/bin/env node
// Gasward command line. Same actions as the MCP server, for people and for scripts.
//   gasward doctor                 is everything set up? which sponsor holds your budgets?
//   gasward status                 sponsor rules, vault health, your accounts
//   gasward check A run(uint256) 7 would this call be paid for and survive? (sends nothing)
//   gasward send  A run(uint256) 7 check, then send only if every check passes
//   gasward explain <txHash>       who paid for any transaction
//   gasward receipts [--verify] [--ledger file] [--last n]
import { ethers } from 'ethers';
import { createContext } from '../src/context.mjs';
import * as actions from '../src/actions.mjs';
import { readBudget, readPool, readRules } from '../src/sponsor.mjs';
import { DEFAULTS } from '../src/config.mjs';
import { rpcHost } from '../src/rpc.mjs';
import { verifyLedger } from '../src/ledger.mjs';

const json = (v) => console.log(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x), 2));
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  argv.splice(i, v && !v.startsWith('--') ? 2 : 1);
  return v && !v.startsWith('--') ? v : true;
};

function usage(code = 0) {
  console.log(`Usage:
  gasward doctor
  gasward status
  gasward check <A|B|C> <fn signature> [args...] [--to addr] [--value wei] [--gas n] [--reason text]
  gasward send  <A|B|C> <fn signature> [args...] [--to addr] [--value wei] [--gas n] [--reason text]
  gasward explain <txHash>
  gasward receipts [--verify] [--ledger file] [--last n]

The call target defaults to the sponsor's allowed target (the challenge ReferenceApp).
Example: gasward check A "run(uint256)" 7`);
  process.exit(code);
}

async function doctor() {
  const ctx = createContext();
  const { cfg, rpc, accounts } = ctx;
  const out = { ok: true, notes: [] };
  const note = (ok, msg) => {
    out.notes.push(`${ok ? 'ok  ' : 'FIX '} ${msg}`);
    if (!ok) out.ok = false;
  };
  note(true, `RPC host ${rpcHost(cfg.rpcUrl)}${cfg.simulated ? ' (SIMULATED)' : ''}`);
  let chainId;
  try {
    chainId = BigInt(await rpc.call('eth_chainId', []));
  } catch (err) {
    note(false, `RPC unreachable: ${err.message}`);
    out.notes.forEach((n) => console.log(n));
    process.exit(1);
  }
  note(chainId === BigInt(cfg.chainId), `chain id ${chainId} (expected ${cfg.chainId})`);
  const labels = accounts.labels();
  note(labels.length > 0, labels.length ? `accounts loaded: ${labels.map((l) => `${l}${accounts.canSign(l) ? '' : ' (watch-only)'}`).join(', ')}` : 'no accounts: set GASWARD_KEY_A/B/C (or GASWARD_ADDR_A/B/C) in .env');
  if (labels.length && !labels.includes('B')) note(false, 'account B is missing; the challenge needs a B control transaction');

  // Which sponsor actually holds budgets for these accounts? The guide and the starter kit name different addresses.
  const candidates = [...new Map([[cfg.payer, 'GASWARD_PAYER'], [DEFAULTS.payer, 'ChallengeSponsor (kit)'], [cfg.targetedSponsor, 'TargetedSponsor (guide)']].map(([a, n]) => [ethers.getAddress(a), n])).entries()];
  out.sponsors = [];
  for (const [addr, name] of candidates) {
    const [rules, pool] = await Promise.all([readRules(rpc, addr), readPool(rpc, cfg.sponsorRegistry, addr)]);
    const budgets = {};
    for (const l of labels) {
      const b = await readBudget(rpc, addr, accounts.address(l));
      budgets[l] = b.remainingWei === null ? null : ethers.formatEther(b.remainingWei);
    }
    out.sponsors.push({ address: addr, name, kind: rules.kind, paused: rules.paused, allowedTarget: rules.allowedTarget, vaultLocked: pool.lockedWei === null ? null : ethers.formatEther(pool.lockedWei), budgets });
  }
  const current = out.sponsors.find((s) => s.address === ethers.getAddress(cfg.payer));
  const holds = (s) => Object.values(s.budgets).some((v) => v !== null && Number(v) > 0);
  if (current && holds(current)) note(true, `payer ${cfg.payer} holds budget for your accounts`);
  else {
    const other = out.sponsors.find(holds);
    note(false, other ? `payer ${cfg.payer} shows no budget for your accounts, but ${other.address} (${other.name}) does: set GASWARD_PAYER=${other.address}` : `no checked sponsor shows a budget for your accounts yet (has Pharos sent your address pack?)`);
  }
  if (current?.paused) note(false, 'the sponsor is paused');
  out.accounts = (await actions.status(ctx)).accounts;
  for (const a of out.accounts) if (!a.activated) note(false, `${a.account} is not activated (nonce 0 and no balance); it needs to receive funds first`);
  out.notes.forEach((n) => console.log(n));
  console.log('');
  json({ sponsors: out.sponsors, accounts: out.accounts });
  process.exit(out.ok ? 0 : 1);
}

function callInput() {
  const to = flag('--to');
  const value = flag('--value');
  const gas = flag('--gas');
  const reason = flag('--reason');
  const [, account, fn, ...args] = argv;
  if (!account || !fn) usage(1);
  return { account, fn, args, ...(to ? { to } : {}), ...(value ? { value: BigInt(value) } : {}), ...(gas ? { gasLimit: BigInt(gas) } : {}), reason: reason ?? 'cli' };
}

async function withDefaultTarget(ctx, input) {
  if (input.to) return input;
  const rules = await readRules(ctx.rpc, ctx.cfg.payer);
  return { ...input, to: rules.allowedTarget ?? ctx.cfg.referenceApp };
}

const cmd = argv[0];
try {
  switch (cmd) {
    case 'doctor':
      await doctor();
      break;
    case 'status':
      json(await actions.status(createContext()));
      break;
    case 'check':
    case 'send': {
      const ctx = createContext();
      const input = await withDefaultTarget(ctx, callInput());
      const res = await actions[cmd](ctx, input);
      json(res);
      process.exit(res.verdict === 'ALLOW' ? 0 : 2);
      break;
    }
    case 'explain':
      if (!/^0x[0-9a-fA-F]{64}$/.test(argv[1] ?? '')) usage(1);
      json(await actions.explain(createContext(), argv[1]));
      break;
    case 'receipts': {
      const ledgerFile = flag('--ledger');
      const verify = flag('--verify');
      const last = Number(flag('--last') ?? 20);
      if (verify) {
        const res = verifyLedger(ledgerFile && ledgerFile !== true ? ledgerFile : createContext().cfg.ledgerPath);
        json(res);
        process.exit(res.ok ? 0 : 1);
      }
      const ctx = createContext(ledgerFile && ledgerFile !== true ? { ledgerPath: ledgerFile } : {});
      json(actions.receipts(ctx, { last }));
      break;
    }
    case undefined:
    case '-h':
    case '--help':
      usage(0);
      break;
    default:
      usage(1);
  }
} catch (err) {
  console.error(`gasward: ${err.message}`);
  process.exit(1);
}
