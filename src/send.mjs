// Sending. A sponsored send goes through evaluate() first and refuses a BLOCK verdict,
// unless the caller passes { force: true } (used only by the verification script to put a
// deliberate boundary case on chain; the MCP tools never expose it).
import { ethers } from 'ethers';
import { signSponsored } from './codec.mjs';
import { RpcError } from './rpc.mjs';
import { attributeTx, snapshot } from './attribution.mjs';
import { planFees } from './guard.mjs';

export const OUTCOME = Object.freeze({
  INCLUDED: 'INCLUDED',
  REJECTED: 'REJECTED_BEFORE_INCLUSION',
  TIMEOUT: 'INCONCLUSIVE_TIMEOUT',
  NOT_SENT: 'NOT_SENT_BLOCKED',
});

async function waitReceipt(rpc, hash, seconds) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const r = await rpc.call('eth_getTransactionReceipt', [hash]);
    if (r) return r;
    await new Promise((res) => setTimeout(res, 2000));
  }
  return null;
}

async function broadcast(ctx, raw, hash, sender) {
  const { rpc, cfg } = ctx;
  const before = await snapshot(ctx, sender);
  try {
    await rpc.call('eth_sendRawTransaction', [raw]);
  } catch (err) {
    if (!(err instanceof RpcError)) throw err;
    return { outcome: OUTCOME.REJECTED, txHash: hash, rejection: String(err.rpcMessage).slice(0, 200), before };
  }
  const receipt = await waitReceipt(rpc, hash, cfg.receiptTimeoutSeconds);
  const after = await snapshot(ctx, sender);
  if (!receipt) return { outcome: OUTCOME.TIMEOUT, txHash: hash, before, after, note: 'No receipt yet; this proves nothing. Run `gasward explain` later.' };
  return { outcome: OUTCOME.INCLUDED, txHash: hash, before, after, attribution: await attributeTx(ctx, hash, { before, after }) };
}

export async function sendSponsored(ctx, evaluation, { force = false } = {}) {
  if (evaluation.verdict !== 'ALLOW' && !force) {
    return { outcome: OUTCOME.NOT_SENT, reason: evaluation.explanation };
  }
  const label = evaluation.account;
  const p = evaluation.plan;
  const signed = signSponsored(
    {
      chainId: p.chainId,
      nonce: p.nonce,
      maxPriorityFeePerGas: p.maxPriorityFeePerGas,
      maxFeePerGas: p.maxFeePerGas,
      gasLimit: p.gasLimit,
      to: evaluation.call.to,
      value: evaluation.call.value,
      data: evaluation.call.data,
      accessList: [],
      payer: evaluation.payer,
      payerData: p.payerData,
    },
    (digest) => ctx.accounts.signDigest(label, digest)
  );
  return { forced: evaluation.verdict !== 'ALLOW', ...(await broadcast(ctx, signed.raw, signed.hash, evaluation.sender)) };
}

/** An ordinary EIP-1559 transaction the sender pays for itself (used for the interleave proof). */
export async function sendSelfPaid(ctx, { account, to, data = '0x', value = 0n, gasLimit = null }) {
  const { rpc, cfg, accounts } = ctx;
  const from = accounts.address(account);
  const [nonceHex, fees] = await Promise.all([rpc.call('eth_getTransactionCount', [from, 'pending']), planFees(rpc, cfg)]);
  let gas = gasLimit;
  if (gas === null) {
    try {
      gas = (BigInt(await rpc.call('eth_estimateGas', [{ from, to, data, value: ethers.toQuantity(value) }])) * cfg.gasBufferBps + 9999n) / 10000n;
    } catch {
      gas = 100000n;
    }
  }
  const raw = await accounts.signLegacy(account, {
    type: 2,
    chainId: cfg.chainId,
    nonce: Number(BigInt(nonceHex)),
    to,
    data,
    value,
    gasLimit: gas,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  });
  return broadcast(ctx, raw, ethers.keccak256(raw), from);
}
