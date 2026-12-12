// Who paid for a transaction? The receipt does not say, so Gasward reconstructs it from four
// independent facts: the transaction type and payer field (from the tx body), the settled fee
// (gasUsed * effectiveGasPrice), the sender's own balance change, and the sponsor's per-sender
// QuotaReserved log plus budget change. A shared vault balance change is never used on its own.
import { ethers } from 'ethers';
import { QUOTA_RESERVED_TOPIC, readBudget, sponsorIface } from './sponsor.mjs';

export async function snapshot(ctx, address, block = 'latest') {
  const { rpc, cfg } = ctx;
  const [bal, nonce, blockHex] = await Promise.all([
    rpc.call('eth_getBalance', [address, block]),
    rpc.call('eth_getTransactionCount', [address, block]),
    block === 'latest' ? rpc.call('eth_blockNumber', []) : Promise.resolve(block),
  ]);
  const budget = await readBudget(rpc, cfg.payer, address, block);
  return {
    address: ethers.getAddress(address),
    block: BigInt(blockHex),
    balanceWei: BigInt(bal),
    nonce: BigInt(nonce),
    budgetWei: budget.remainingWei,
    granted: budget.granted,
  };
}

export async function attributeTx(ctx, txHash, { before = null, after = null } = {}) {
  const { rpc, cfg } = ctx;
  const [tx, receipt] = await Promise.all([
    rpc.call('eth_getTransactionByHash', [txHash]),
    rpc.call('eth_getTransactionReceipt', [txHash]),
  ]);
  if (!receipt) return { found: false, txHash };

  const type = String(receipt.type ?? tx?.type ?? '0x0').toLowerCase();
  const sponsored = type === '0x53';
  const ok = BigInt(receipt.status) === 1n;
  const sender = ethers.getAddress(receipt.from);
  const payerRaw = tx?.payer ?? receipt.payer ?? null;
  const payer = sponsored && payerRaw ? ethers.getAddress(payerRaw) : null;
  const gasUsed = BigInt(receipt.gasUsed);
  const price = BigInt(receipt.effectiveGasPrice ?? tx?.gasPrice ?? 0);
  const feeWei = gasUsed * price;
  const valueWei = BigInt(tx?.value ?? 0);
  const blockNumber = BigInt(receipt.blockNumber);

  // Sender balance change: prefer adjacent block state (exact for this block), else the snapshots.
  let senderDeltaWei = null;
  let deltaSource = null;
  try {
    const [b0, b1] = await Promise.all([
      rpc.call('eth_getBalance', [sender, ethers.toQuantity(blockNumber - 1n)]),
      rpc.call('eth_getBalance', [sender, ethers.toQuantity(blockNumber)]),
    ]);
    senderDeltaWei = BigInt(b1) - BigInt(b0);
    deltaSource = 'adjacent-blocks';
  } catch {
    if (before && after) {
      senderDeltaWei = after.balanceWei - before.balanceWei;
      deltaSource = 'snapshots';
    }
  }

  const reserved = [];
  for (const log of receipt.logs ?? []) {
    if (payer && log.address?.toLowerCase() === payer.toLowerCase() && log.topics?.[0] === QUOTA_RESERVED_TOPIC) {
      const parsed = sponsorIface.parseLog(log);
      if (parsed.args.sender.toLowerCase() === sender.toLowerCase()) {
        reserved.push({ nonce: parsed.args.nonce, reservedWei: parsed.args.reservedWei, remainingWei: parsed.args.remainingWei });
      }
    }
  }

  let budgetDeltaWei = null;
  if (payer && payer.toLowerCase() === cfg.payer.toLowerCase()) {
    try {
      const [b0, b1] = await Promise.all([
        readBudget(rpc, payer, sender, ethers.toQuantity(blockNumber - 1n)),
        readBudget(rpc, payer, sender, ethers.toQuantity(blockNumber)),
      ]);
      if (b0.remainingWei !== null && b1.remainingWei !== null) budgetDeltaWei = b1.remainingWei - b0.remainingWei;
    } catch {
      // historical state may be pruned
    }
    if (budgetDeltaWei === null && before?.budgetWei != null && after?.budgetWei != null) {
      budgetDeltaWei = after.budgetWei - before.budgetWei;
    }
  }

  let feeBearer = 'unclear';
  if (senderDeltaWei !== null) {
    if (sponsored && senderDeltaWei === -(ok ? valueWei : 0n)) feeBearer = 'sponsor';
    else if (senderDeltaWei === -(feeWei + (ok ? valueWei : 0n))) feeBearer = 'sender';
  } else if (!sponsored) {
    feeBearer = 'sender';
  }

  let classification;
  if (!sponsored) classification = ok ? 'SELF_PAID_OK' : 'SELF_PAID_REVERTED';
  else if (reserved.length && ok) classification = 'SPONSORED_OK';
  else if (reserved.length && !ok) classification = 'SPONSORED_REVERTED_BUDGET_SPENT';
  else if (ok && feeBearer === 'sponsor') classification = 'SPONSORED_OK';
  // A decline is included as a failed receipt with no QuotaReserved log; the budget does not move and
  // the sender pays for the gas used up to the decline.
  else if (!ok && (budgetDeltaWei === 0n || (budgetDeltaWei === null && feeBearer === 'sender'))) classification = 'SPONSOR_DECLINED_AT_EXECUTION';
  else classification = ok ? 'SPONSORED_OK_UNCONFIRMED_PAYER' : 'SPONSORED_REVERTED_UNCONFIRMED';

  const notes = [];
  const gasLimit = tx?.gas ? BigInt(tx.gas) : null;
  if (classification === 'SPONSOR_DECLINED_AT_EXECUTION') {
    notes.push(feeBearer === 'sender'
      ? 'The sponsor declined. The transaction was still included, used a nonce, and the sender paid the gas.'
      : 'The sponsor declined. The transaction was still included and used a nonce; who paid the gas is not confirmed.');
    if (gasLimit !== null && gasUsed === gasLimit) {
      notes.push('gasUsed equals gasLimit, so willPay may have run out of gas rather than declined. Retry with a higher gas limit before reading this as a policy decision.');
    }
  }

  return {
    found: true,
    txHash,
    explorer: `${cfg.explorerUrl}/tx/${txHash}`,
    blockNumber,
    type,
    status: ok ? 'success' : 'reverted',
    sender,
    payer,
    gasLimit,
    gasUsed,
    effectiveGasPriceWei: price,
    feeWei,
    senderDeltaWei,
    senderDeltaSource: deltaSource,
    budgetDeltaWei,
    quotaReserved: reserved,
    feeBearer,
    classification,
    notes,
  };
}
