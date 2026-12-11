#!/usr/bin/env node
// Gasward MCP server (stdio). Gives any MCP-capable AI agent gas-sponsored transactions on Pharos
// with a firewall in front: every proposed call is checked before signing, unsafe calls are
// refused, and every decision is written to a hash-chained receipt ledger.
//
// What the agent can never do through these tools: see or pass a private key, choose the payer,
// set payerData, or force a blocked call through.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createContext } from './context.mjs';
import * as actions from './actions.mjs';

const ctx = createContext();
const labels = ctx.accounts.labels();
const log = (...a) => console.error('[gasward]', ...a); // stdout belongs to the MCP protocol

const accountSchema = labels.length ? z.enum(labels) : z.string();
const callShape = {
  account: accountSchema.describe(`Which configured account sends the call: ${labels.join(', ') || 'none configured'}.`),
  to: z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe('Contract to call.'),
  fn: z.string().optional().describe('Function signature, e.g. "run(uint256)". Use this or data.'),
  args: z.array(z.union([z.string(), z.number(), z.boolean()])).optional().describe('Arguments for fn, in order.'),
  data: z.string().regex(/^0x[0-9a-fA-F]*$/).optional().describe('Raw calldata instead of fn/args.'),
  value: z.string().regex(/^\d+$/).optional().describe('Wei to send with the call. Sponsors usually refuse any value.'),
  gasLimit: z.string().regex(/^\d+$/).optional().describe('Leave empty: Gasward sizes it from an estimate.'),
  reason: z.string().min(3).describe('Why you want to make this call. Stored in the receipt.'),
};

const asText = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });
const guarded = (fn) => async (input) => {
  try {
    return asText(await fn(input));
  } catch (err) {
    log('tool error:', err.message);
    return { isError: true, content: [{ type: 'text', text: `Gasward error: ${err.message}` }] };
  }
};

const server = new McpServer({ name: 'gasward', version: '0.1.0' });

server.registerTool(
  'gasward_status',
  {
    title: 'Gas sponsorship status',
    description:
      "Shows the sponsor's rules, the health of its vault, and each account's activation, balance and remaining sponsor budget. Call this first.",
    inputSchema: {},
  },
  guarded(() => actions.status(ctx))
);

server.registerTool(
  'gasward_check',
  {
    title: 'Check a sponsored call',
    description:
      'Dry run. Says whether a gas-sponsored call would be approved and succeed, and if not, why and how much sponsor budget it would waste. Never signs or sends. Writes a receipt.',
    inputSchema: callShape,
  },
  guarded((input) => actions.check(ctx, input))
);

server.registerTool(
  'gasward_send',
  {
    title: 'Send a sponsored call',
    description:
      'Checks the call and sends it as a gas-sponsored (type 0x53) transaction only if every check passes. A blocked call is not sent, and the reply says why. Returns the transaction hash and who paid the gas. Writes receipts.',
    inputSchema: callShape,
  },
  guarded((input) => actions.send(ctx, input))
);

server.registerTool(
  'gasward_explain_tx',
  {
    title: 'Explain who paid for a transaction',
    description: 'For any transaction hash: was it sponsored, did it succeed, who paid the gas, and how much sponsor budget it used.',
    inputSchema: { txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) },
  },
  guarded(({ txHash }) => actions.explain(ctx, txHash))
);

server.registerTool(
  'gasward_receipts',
  {
    title: 'Decision receipts',
    description: 'Lists the latest receipts (sends and blocks) and checks that the receipt chain has not been edited.',
    inputSchema: { last: z.number().int().min(1).max(200).optional() },
  },
  guarded(({ last }) => actions.receipts(ctx, { last }))
);

await server.connect(new StdioServerTransport());
log(`ready: accounts ${labels.join(',') || 'none'}, payer ${ctx.cfg.payer}, ledger ${ctx.cfg.ledgerPath}`);
