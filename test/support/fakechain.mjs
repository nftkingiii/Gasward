// A small in-process stand-in for Pharos Atlantic, for offline tests and the simulated demo only.
// It follows the rules of the starter kit's ChallengeSponsor and ReferenceApp and the 0x53 spec:
// willPay runs before the target, an approved call that reverts still spends budget, the vault
// pays the settled fee, and the sender's balance does not move. A sponsor decline is included as a
// failed receipt (status 0x0) that consumes the sender's nonce and charges the sender for the gas
// used up to the decline, as the Step 2 guide describes. It is NOT a real node: fees use fixed gas numbers.
import http from 'node:http';
import { ethers } from 'ethers';
import { decodeSponsored } from '../../src/codec.mjs';
import { QUOTA_RESERVED_TOPIC, registryIface, sponsorIface } from '../../src/sponsor.mjs';
import { DEFAULTS } from '../../src/config.mjs';

export const SIM_KEYS = {
  A: ethers.id('gasward-sim-account-A'),
  B: ethers.id('gasward-sim-account-B'),
  C: ethers.id('gasward-sim-account-C'),
};
const appIface = new ethers.Interface(['function run(uint256) view returns (uint256)', 'function ping() view returns (bool)', 'error ZeroInput()']);
const GWEI = 10n ** 9n;
const DECLINE_GAS = 26318n; // gas a declined sponsored tx burns in the simulation (willPay plus intrinsic)
const lc = (a) => String(a).toLowerCase();

class Revert extends Error {
  constructor(data) {
    super('execution reverted');
    this.data = data;
  }
}

export function createFakeChain(opts = {}) {
  const chainId = BigInt(opts.chainId ?? DEFAULTS.chainId);
  const payer = lc(opts.payer ?? DEFAULTS.payer);
  const registry = lc(opts.registry ?? DEFAULTS.sponsorRegistry);
  const app = lc(opts.app ?? DEFAULTS.referenceApp);
  const cap = 300000n;
  const selector = appIface.getFunction('run').selector;
  const maxGasPrice = 20n * GWEI;
  const baseFee = 1n * GWEI;
  const wallets = Object.fromEntries(Object.entries(SIM_KEYS).map(([l, k]) => [l, new ethers.Wallet(k)]));

  // Mutable world state, with a copy kept per block for historical reads.
  let state = {
    balances: {},
    nonces: {},
    budgets: {},
    granted: {},
    locked: 410n * 10n ** 18n,
  };
  for (const l of ['A', 'B', 'C']) {
    const a = lc(wallets[l].address);
    state.balances[a] = 2n * 10n ** 16n; // ~0.02 PROS pre-funded, as the Step 2 guide says
    state.nonces[a] = 0n; // activated by the pre-funding alone, as on v0.19 (no transaction sent yet)
  }
  for (const [l, budget] of [['A', 2n * 10n ** 16n], ['B', 10n ** 16n]]) {
    const a = lc(wallets[l].address);
    state.budgets[a] = budget; // Step 2 quotas on ChallengeSponsor: A 0.02 PROS, B 0.01 PROS, C none
    state.granted[a] = true;
  }
  let block = 100n;
  const history = new Map([[block, structuredClone(state)]]);
  const txs = new Map();
  const receipts = new Map();

  const at = (tag) => {
    if (tag === undefined || tag === 'latest' || tag === 'pending') return state;
    const n = BigInt(tag);
    for (let b = n; b >= 0n; b--) if (history.has(b)) return history.get(b);
    return history.get(100n);
  };

  function evaluate(s, ctx, msgSender) {
    const sender = lc(ctx.sender);
    const available = s.budgets[sender] ?? 0n;
    if (msgSender && lc(msgSender) !== sender) return [3, 0n, available];
    if (BigInt(ctx.chainId) !== chainId) return [2, 0n, available];
    if (ctx.calls.length !== 1) return [4, 0n, available];
    const c = ctx.calls[0];
    if (lc(c.to) !== app) return [5, 0n, available];
    if (BigInt(c.value) !== 0n) return [6, 0n, available];
    if (c.data.length < 10 || c.data.slice(0, 10) !== selector) return [7, 0n, available];
    if (BigInt(ctx.gasLimit) > cap) return [8, 0n, available];
    const reserve = BigInt(ctx.gasLimit) * BigInt(ctx.maxFeePerGas);
    if (available === 0n || available < reserve) return [9, reserve, available];
    return [0, reserve, available];
  }

  function execApp(data) {
    const sel = data.slice(0, 10);
    if (sel === selector) {
      const [n] = appIface.decodeFunctionData('run', data);
      if (n === 0n) throw new Revert(appIface.encodeErrorResult('ZeroInput', []));
      return { out: appIface.encodeFunctionResult('run', [n]), gas: 23512n };
    }
    if (sel === appIface.getFunction('ping').selector) return { out: appIface.encodeFunctionResult('ping', [true]), gas: 21412n };
    throw new Revert('0x');
  }

  function ethCall(s, { from, to, data = '0x' }) {
    const t = lc(to);
    if (t === app) return execApp(data).out;
    if (t === registry) {
      const f = registryIface.parseTransaction({ data });
      if (!f) throw new Revert('0x');
      if (f.name === 'lockedBalanceOf') return registryIface.encodeFunctionResult(f.name, [lc(f.args[0]) === payer ? s.locked : 0n]);
      if (f.name === 'maxGasPriceOf') return registryIface.encodeFunctionResult(f.name, [lc(f.args[0]) === payer ? maxGasPrice : 0n]);
      if (f.name === 'withdrawalOf') return registryIface.encodeFunctionResult(f.name, [0n, 0n]);
    }
    if (t === payer) {
      const f = sponsorIface.parseTransaction({ data });
      if (!f) throw new Revert('0x');
      switch (f.name) {
        case 'remainingBudgetWei':
          return sponsorIface.encodeFunctionResult(f.name, [s.budgets[lc(f.args[0])] ?? 0n]);
        case 'granted':
          return sponsorIface.encodeFunctionResult(f.name, [Boolean(s.granted[lc(f.args[0])])]);
        case 'paused':
          return sponsorIface.encodeFunctionResult(f.name, [false]);
        case 'allowedTarget':
          return sponsorIface.encodeFunctionResult(f.name, [ethers.getAddress(app)]);
        case 'allowedSelector':
          return sponsorIface.encodeFunctionResult(f.name, [selector]);
        case 'maxGasLimitPerTx':
          return sponsorIface.encodeFunctionResult(f.name, [cap]);
        case 'checkPayment':
          return sponsorIface.encodeFunctionResult(f.name, evaluate(s, f.args[0], null));
        case 'willPay':
          return sponsorIface.encodeFunctionResult(f.name, [evaluate(s, f.args[0], from)[0] === 0]);
        default:
          break;
      }
    }
    throw new Revert('0x');
  }

  function mine(hash, tx, receipt) {
    block += 1n;
    receipt.blockNumber = ethers.toQuantity(block);
    receipt.transactionHash = hash;
    receipt.transactionIndex = '0x0';
    tx.blockNumber = receipt.blockNumber;
    txs.set(hash, tx);
    receipts.set(hash, receipt);
    history.set(block, structuredClone(state));
  }

  function sendRaw(raw) {
    const hash = ethers.keccak256(raw);
    if (raw.startsWith('0x53')) {
      const t = decodeSponsored(raw);
      const sender = lc(t.sender);
      if (t.chainId !== chainId) throw { code: -32000, message: 'TX_INVALID_CHAIN_ID' };
      if ((state.nonces[sender] ?? 0n) === 0n && (state.balances[sender] ?? 0n) === 0n) throw { code: -32000, message: 'TX_SENDER_NOT_ACTIVATED' };
      if (t.nonce !== state.nonces[sender]) throw { code: -32000, message: 'TX_NONCE_MISMATCH' };
      if (lc(t.payer) !== payer) throw { code: -32000, message: 'TX_GAS_PAYER_AUTH_NULL' };
      if (t.maxFeePerGas > maxGasPrice) throw { code: -32000, message: 'TX_SPONSOR_GASPRICE_TOO_HIGH' };
      const ctx = { chainId: t.chainId, sender: t.sender, nonce: t.nonce, gasLimit: t.gasLimit, maxFeePerGas: t.maxFeePerGas, maxPriorityFeePerGas: t.maxPriorityFeePerGas, calls: [{ to: t.to, value: t.value, data: t.data }], payerData: t.payerData };
      const [decision, reserve, available] = evaluate(state, ctx, t.sender);
      const price = baseFee + t.maxPriorityFeePerGas < t.maxFeePerGas ? baseFee + t.maxPriorityFeePerGas : t.maxFeePerGas;
      if (decision !== 0) {
        // Declined: included, failed, the sender pays for willPay's gas, the budget does not move.
        const gasUsed = DECLINE_GAS < t.gasLimit ? DECLINE_GAS : t.gasLimit;
        const fee = gasUsed * price;
        if ((state.balances[sender] ?? 0n) < fee) throw { code: -32000, message: 'insufficient funds for gas * price' };
        state.balances[sender] -= fee;
        state.nonces[sender] += 1n;
        mine(hash, { hash, type: '0x53', from: t.sender, to: t.to, gas: ethers.toQuantity(t.gasLimit), maxFeePerGas: ethers.toQuantity(t.maxFeePerGas), value: ethers.toQuantity(t.value), input: t.data, nonce: ethers.toQuantity(t.nonce), payer: t.payer, payerData: t.payerData }, {
          type: '0x53', status: '0x0', from: t.sender, to: t.to, gasUsed: ethers.toQuantity(gasUsed), effectiveGasPrice: ethers.toQuantity(price), logs: [],
        });
        return hash;
      }
      state.budgets[sender] = available - reserve;
      const logs = [
        {
          address: ethers.getAddress(payer),
          topics: [QUOTA_RESERVED_TOPIC, ethers.zeroPadValue(t.sender, 32), ethers.toBeHex(t.nonce, 32)],
          data: ethers.AbiCoder.defaultAbiCoder().encode(['uint256', 'uint256'], [reserve, state.budgets[sender]]),
        },
      ];
      let status = 1n;
      let gasUsed;
      try {
        gasUsed = lc(t.to) === app ? execApp(t.data).gas : 21000n;
      } catch {
        status = 0n;
        gasUsed = 22104n;
      }
      state.locked -= gasUsed * price; // the vault pays; the sender's balance does not move
      state.nonces[sender] += 1n;
      mine(hash, { hash, type: '0x53', from: t.sender, to: t.to, gas: ethers.toQuantity(t.gasLimit), maxFeePerGas: ethers.toQuantity(t.maxFeePerGas), value: ethers.toQuantity(t.value), input: t.data, nonce: ethers.toQuantity(t.nonce), payer: t.payer, payerData: t.payerData }, {
        type: '0x53', status: ethers.toQuantity(status), from: t.sender, to: t.to, gasUsed: ethers.toQuantity(gasUsed), effectiveGasPrice: ethers.toQuantity(price), logs,
      });
      return hash;
    }
    const t = ethers.Transaction.from(raw);
    const sender = lc(t.from);
    if (t.nonce !== Number(state.nonces[sender] ?? 0n)) throw { code: -32000, message: 'nonce too low' };
    const price = baseFee + t.maxPriorityFeePerGas < t.maxFeePerGas ? baseFee + t.maxPriorityFeePerGas : t.maxFeePerGas;
    let status = 1n;
    let gasUsed;
    try {
      gasUsed = lc(t.to) === app ? execApp(t.data).gas : 21000n;
    } catch {
      status = 0n;
      gasUsed = 22104n;
    }
    const fee = gasUsed * price;
    if (state.balances[sender] < fee + t.value) throw { code: -32000, message: 'insufficient funds' };
    state.balances[sender] -= fee + (status ? t.value : 0n);
    state.nonces[sender] += 1n;
    mine(hash, { hash, type: '0x2', from: t.from, to: t.to, gas: ethers.toQuantity(t.gasLimit), maxFeePerGas: ethers.toQuantity(t.maxFeePerGas), value: ethers.toQuantity(t.value), input: t.data, nonce: ethers.toQuantity(t.nonce) }, {
      type: '0x2', status: ethers.toQuantity(status), from: t.from, to: t.to, gasUsed: ethers.toQuantity(gasUsed), effectiveGasPrice: ethers.toQuantity(price), logs: [],
    });
    return hash;
  }

  const handlers = {
    eth_chainId: () => ethers.toQuantity(chainId),
    eth_blockNumber: () => ethers.toQuantity(block),
    eth_gasPrice: () => ethers.toQuantity(baseFee),
    eth_getBlockByNumber: () => ({ number: ethers.toQuantity(block), baseFeePerGas: ethers.toQuantity(baseFee) }),
    eth_getBalance: ([a, tag]) => ethers.toQuantity(at(tag).balances[lc(a)] ?? 0n),
    eth_getTransactionCount: ([a, tag]) => ethers.toQuantity(at(tag).nonces[lc(a)] ?? 0n),
    eth_call: ([req, tag]) => ethCall(at(tag), req),
    eth_estimateGas: ([req]) => {
      if (lc(req.to) === app) return ethers.toQuantity(execApp(req.data ?? '0x').gas);
      ethCall(state, req);
      return ethers.toQuantity(30000n);
    },
    eth_sendRawTransaction: ([raw]) => sendRaw(raw),
    eth_getTransactionReceipt: ([h]) => receipts.get(h) ?? null,
    eth_getTransactionByHash: ([h]) => txs.get(h) ?? null,
  };

  function handle({ id, method, params }) {
    const fn = handlers[method];
    if (!fn) return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } };
    try {
      return { jsonrpc: '2.0', id, result: fn(params ?? []) };
    } catch (err) {
      if (err instanceof Revert) return { jsonrpc: '2.0', id, error: { code: 3, message: 'execution reverted', data: err.data } };
      if (err && err.code) return { jsonrpc: '2.0', id, error: err };
      return { jsonrpc: '2.0', id, error: { code: -32603, message: String(err?.message ?? err) } };
    }
  }

  return {
    wallets,
    handle,
    listen(port = 0) {
      const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const out = handle(JSON.parse(body));
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(out, (_, v) => (typeof v === 'bigint' ? ethers.toQuantity(v) : v)));
        });
      });
      return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
    },
  };
}

/** Environment that points Gasward at a running fake chain. */
export function simEnv(url, ledgerPath) {
  return {
    PHAROS_RPC_URL: url,
    GASWARD_SIMULATED: '1',
    GASWARD_KEY_A: SIM_KEYS.A,
    GASWARD_KEY_B: SIM_KEYS.B,
    GASWARD_KEY_C: SIM_KEYS.C,
    GASWARD_RECEIPT_TIMEOUT: '5',
    ...(ledgerPath ? { GASWARD_LEDGER: ledgerPath } : {}),
  };
}
