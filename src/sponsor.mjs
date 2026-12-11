// Read-only views of a sponsor (payer contract) and the SponsorRegistry vault.
import { ethers } from 'ethers';
import { WILLPAY_SELECTOR } from './codec.mjs';

const CTX =
  'tuple(uint256 chainId, address sender, uint64 nonce, uint64 gasLimit, uint256 maxFeePerGas, uint256 maxPriorityFeePerGas, tuple(address to, uint256 value, bytes data)[] calls, bytes payerData)';

export const sponsorIface = new ethers.Interface([
  `function willPay(${CTX} ctx) returns (bool)`,
  `function checkPayment(${CTX} ctx) view returns (uint8 decision, uint256 reserveWei, uint256 remainingWei)`,
  'function remainingBudgetWei(address) view returns (uint256)',
  'function granted(address) view returns (bool)',
  'function paused() view returns (bool)',
  'function allowedTarget() view returns (address)',
  'function allowedSelector() view returns (bytes4)',
  'function maxGasLimitPerTx() view returns (uint64)',
  'function sponsoredTarget(address) view returns (address)',
  'event QuotaReserved(address indexed sender, uint64 indexed nonce, uint256 reservedWei, uint256 remainingWei)',
]);

if (sponsorIface.getFunction('willPay').selector !== WILLPAY_SELECTOR) {
  throw new Error('willPay selector mismatch: PaymentContext layout changed');
}

export const registryIface = new ethers.Interface([
  'function lockedBalanceOf(address) view returns (uint256)',
  'function maxGasPriceOf(address) view returns (uint256)',
  'function withdrawalOf(address) view returns (uint256 amount, uint256 readyBlock)',
]);

// Index order of ChallengeSponsor.Decision.
export const DECISIONS = [
  'Approved',
  'Paused',
  'WrongChain',
  'SenderMismatch',
  'NotSingleCall',
  'WrongTarget',
  'NonZeroValue',
  'WrongSelector',
  'GasLimitTooHigh',
  'InsufficientBudget',
];

export const QUOTA_RESERVED_TOPIC = sponsorIface.getEvent('QuotaReserved').topicHash;

async function view(rpc, to, iface, fn, args = [], { from, block = 'latest' } = {}) {
  const raw = await rpc.call('eth_call', [{ to, data: iface.encodeFunctionData(fn, args), ...(from ? { from } : {}) }, block]);
  return iface.decodeFunctionResult(fn, raw);
}

async function tryView(...a) {
  try {
    return await view(...a);
  } catch {
    return null;
  }
}

export function buildContext({ chainId, sender, nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas, to, value, data, payerData = '0x' }) {
  return [BigInt(chainId), sender, BigInt(nonce), BigInt(gasLimit), BigInt(maxFeePerGas), BigInt(maxPriorityFeePerGas), [[to, BigInt(value), data]], payerData];
}

/** Rules of a ChallengeSponsor-style payer, or null fields when the payer does not expose them. */
export async function readRules(rpc, payer) {
  const [target, selector, cap, paused] = await Promise.all([
    tryView(rpc, payer, sponsorIface, 'allowedTarget'),
    tryView(rpc, payer, sponsorIface, 'allowedSelector'),
    tryView(rpc, payer, sponsorIface, 'maxGasLimitPerTx'),
    tryView(rpc, payer, sponsorIface, 'paused'),
  ]);
  return {
    kind: target && selector && cap ? 'budget-sponsor' : 'generic-sponsor',
    allowedTarget: target ? ethers.getAddress(target[0]) : null,
    allowedSelector: selector ? selector[0] : null,
    maxGasLimitPerTx: cap ? BigInt(cap[0]) : null,
    paused: paused ? Boolean(paused[0]) : null,
  };
}

export async function readBudget(rpc, payer, account, block = 'latest') {
  const [rem, granted] = await Promise.all([
    tryView(rpc, payer, sponsorIface, 'remainingBudgetWei', [account], { block }),
    tryView(rpc, payer, sponsorIface, 'granted', [account], { block }),
  ]);
  return { remainingWei: rem ? BigInt(rem[0]) : null, granted: granted ? Boolean(granted[0]) : null };
}

export async function readPool(rpc, registry, payer) {
  const [locked, cap, exit] = await Promise.all([
    tryView(rpc, registry, registryIface, 'lockedBalanceOf', [payer]),
    tryView(rpc, registry, registryIface, 'maxGasPriceOf', [payer]),
    tryView(rpc, registry, registryIface, 'withdrawalOf', [payer]),
  ]);
  return {
    lockedWei: locked ? BigInt(locked[0]) : null,
    maxGasPriceWei: cap ? BigInt(cap[0]) : null,
    pendingExitWei: exit ? BigInt(exit[0]) : null,
    exitReadyBlock: exit ? BigInt(exit[1]) : null,
  };
}

/**
 * Asks the payer what it would decide. ChallengeSponsor-style payers explain themselves through
 * checkPayment; any other ISponsor is asked through an eth_call of willPay from the real sender
 * (state changes in an eth_call are thrown away).
 */
export async function previewDecision(rpc, payer, ctxFields) {
  const ctx = buildContext(ctxFields);
  const explained = await tryView(rpc, payer, sponsorIface, 'checkPayment', [ctx]);
  if (explained) {
    const idx = Number(explained[0]);
    return {
      source: 'checkPayment',
      approved: idx === 0,
      decision: DECISIONS[idx] ?? `Unknown(${idx})`,
      reserveWei: BigInt(explained[1]),
      remainingWei: BigInt(explained[2]),
    };
  }
  try {
    const [ok] = await view(rpc, payer, sponsorIface, 'willPay', [ctx], { from: ctxFields.sender });
    return { source: 'willPay-eth_call', approved: Boolean(ok), decision: ok ? 'Approved' : 'Declined', reserveWei: null, remainingWei: null };
  } catch (err) {
    return { source: 'willPay-eth_call', approved: false, decision: 'Declined (reverted)', detail: String(err.rpcMessage || err.message).slice(0, 160) };
  }
}
