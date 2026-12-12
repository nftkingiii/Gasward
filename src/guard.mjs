// The firewall. Before anything is signed, Gasward asks five questions:
//   1. Is the account able to use sponsorship at all (right chain, activated)?
//   2. Will the transaction even reach the sponsor (vault funded, not exiting, gas price under the cap)?
//   3. Will the sponsor approve it (policy preview from the real sender)?
//   4. Will the call itself succeed? An approved call that reverts still spends the sponsor's money.
//   5. Is the gas limit sized to the need? The sponsor reserves gasLimit * maxFeePerGas up front.
// Any "block" answer stops the send. Every answer lands in a receipt.
import { ethers } from 'ethers';
import { previewDecision, readBudget, readPool, readRules } from './sponsor.mjs';
import { decodeRevert, revertData } from './revert.mjs';

const fmt = (wei) => (wei === null || wei === undefined ? 'unknown' : `${ethers.formatEther(wei)} PROS`);

function policyMessage(decision, rules, label) {
  switch (decision) {
    case 'InsufficientBudget':
      return `The sponsor would refuse: account ${label} has no sponsor budget left, or was never given one.`;
    case 'WrongTarget':
      return `The sponsor would refuse: it only pays for calls to ${rules.allowedTarget}.`;
    case 'WrongSelector':
      return `The sponsor would refuse: it only pays for calls to function ${rules.allowedSelector}.`;
    case 'NonZeroValue':
      return 'The sponsor would refuse: it never pays for a call that sends value.';
    case 'GasLimitTooHigh':
      return `The sponsor would refuse: the gas limit is above its cap of ${rules.maxGasLimitPerTx}.`;
    case 'Paused':
      return 'The sponsor would refuse: sponsorship is paused.';
    case 'NotSingleCall':
      return 'The sponsor would refuse: it pays for exactly one call.';
    case 'WrongChain':
      return 'The sponsor would refuse: the chain id does not match.';
    case 'SenderMismatch':
      return 'The sponsor would refuse: the sender does not match.';
    default:
      return `The sponsor would refuse (${decision}).`;
  }
}

export async function planFees(rpc, cfg) {
  const [block, gasPriceHex] = await Promise.all([
    rpc.call('eth_getBlockByNumber', ['latest', false]),
    rpc.call('eth_gasPrice', []),
  ]);
  const gasPrice = BigInt(gasPriceHex);
  const baseFee = block?.baseFeePerGas ? BigInt(block.baseFeePerGas) : gasPrice;
  const floor = gasPrice > baseFee + cfg.tip ? gasPrice : baseFee + cfg.tip;
  return { maxFeePerGas: cfg.maxFeePerGas >= floor ? cfg.maxFeePerGas : floor, maxPriorityFeePerGas: cfg.tip, baseFee };
}

async function estimate(rpc, req) {
  try {
    return { gas: BigInt(await rpc.call('eth_estimateGas', [req, 'latest'])), error: null };
  } catch (err) {
    return { gas: null, error: String(err.rpcMessage || err.message).slice(0, 160) };
  }
}

/**
 * Evaluates one proposed sponsored call. Never signs, never sends.
 * @param ctx { cfg, rpc, accounts }
 * @param req { account: 'A'|'B'|'C', to, data, value?, gasLimit?, payerData?, reason? }
 */
export async function evaluate(ctx, req) {
  const { cfg, rpc, accounts } = ctx;
  const label = req.account;
  const sender = accounts.address(label);
  const to = ethers.getAddress(req.to);
  const data = ethers.hexlify(req.data ?? '0x');
  const value = BigInt(req.value ?? 0);
  const payer = cfg.payer;
  const payerData = req.payerData ?? '0x';
  const checks = [];
  const add = (id, status, message, detail = undefined) => checks.push({ id, status, message, ...(detail ? { detail } : {}) });

  const [chainIdHex, nonceLatestHex, noncePendingHex, balanceHex, rules, pool, budget, fees] = await Promise.all([
    rpc.call('eth_chainId', []),
    rpc.call('eth_getTransactionCount', [sender, 'latest']),
    rpc.call('eth_getTransactionCount', [sender, 'pending']),
    rpc.call('eth_getBalance', [sender, 'latest']),
    readRules(rpc, payer),
    readPool(rpc, cfg.sponsorRegistry, payer),
    readBudget(rpc, payer, sender),
    planFees(rpc, cfg),
  ]);
  const nonce = BigInt(noncePendingHex);

  // 1. Account readiness
  if (Number(BigInt(chainIdHex)) !== cfg.chainId) {
    add('chain', 'block', `Connected to chain ${BigInt(chainIdHex)}, expected ${cfg.chainId}.`);
  } else add('chain', 'pass', `Chain ${cfg.chainId}.`);
  // On Atlantic v0.19 an account is activated once it has received funds, even at nonce 0.
  if (BigInt(nonceLatestHex) === 0n && BigInt(balanceHex) === 0n) {
    add('activated', 'block', `Account ${label} is not activated yet (nonce 0 and no balance). It needs to receive funds first.`);
  } else add('activated', 'pass', `Account ${label} is activated (nonce ${BigInt(nonceLatestHex)}, balance ${fmt(BigInt(balanceHex))}).`);

  // 2. Will it reach the sponsor at all?
  if (pool.pendingExitWei && pool.pendingExitWei > 0n) {
    add('pool', 'block', 'The sponsor is withdrawing its vault, so the network rejects every transaction it would pay for.');
  } else if (pool.maxGasPriceWei !== null && fees.maxFeePerGas > pool.maxGasPriceWei) {
    add('pool', 'block', `Max fee ${ethers.formatUnits(fees.maxFeePerGas, 'gwei')} gwei is above the sponsor's cap of ${ethers.formatUnits(pool.maxGasPriceWei, 'gwei')} gwei; the network would reject it before inclusion.`);
  } else if (pool.lockedWei === 0n) {
    add('pool', 'block', 'The sponsor has nothing locked in the SponsorRegistry vault.');
  } else {
    add('pool', 'pass', `Sponsor vault holds ${fmt(pool.lockedWei)}; gas price cap ${pool.maxGasPriceWei === null ? 'unknown' : `${ethers.formatUnits(pool.maxGasPriceWei, 'gwei')} gwei`}.`);
  }

  // 5 (computed first, used by 3). Size the gas limit from an estimate, capped by the sponsor's own cap.
  const est = await estimate(rpc, {
    from: sender,
    to,
    data,
    value: ethers.toQuantity(value),
    payer,
    payerData,
    maxFeePerGas: ethers.toQuantity(fees.maxFeePerGas),
    maxPriorityFeePerGas: ethers.toQuantity(fees.maxPriorityFeePerGas),
    ...(rules.maxGasLimitPerTx ? { gas: ethers.toQuantity(rules.maxGasLimitPerTx) } : {}),
  });
  const plain = est.gas === null ? await estimate(rpc, { from: sender, to, data, value: ethers.toQuantity(value) }) : est;
  const needed = plain.gas === null ? null : (plain.gas * cfg.gasBufferBps + 9999n) / 10000n;
  let gasLimit;
  if (req.gasLimit !== undefined && req.gasLimit !== null) {
    gasLimit = BigInt(req.gasLimit);
  } else if (needed !== null) {
    gasLimit = rules.maxGasLimitPerTx && needed > rules.maxGasLimitPerTx ? rules.maxGasLimitPerTx : needed;
  } else {
    gasLimit = 150000n;
  }
  const reserveWei = gasLimit * fees.maxFeePerGas;

  // 3. Policy preview from the real sender. The agent never chooses payer or payerData in the MCP tools.
  const preview = await previewDecision(rpc, payer, {
    chainId: cfg.chainId,
    sender,
    nonce,
    gasLimit,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    to,
    value,
    data,
    payerData,
  });
  if (preview.approved) {
    add('policy', 'pass', `The sponsor approves (${preview.source}). Reserves ${fmt(reserveWei)} of ${label}'s budget.`);
  } else {
    add('policy', 'block', `${policyMessage(preview.decision, rules, label)} A declined sponsored transaction is still included as a failed receipt, so sending it would cost ${label} its own gas and a nonce.`, preview.detail);
  }
  if (payerData !== '0x') {
    add('identity', 'info', `payerData is set (${payerData.length / 2 - 1} bytes), but the sponsor still sees the signed sender ${sender}.`);
  }

  // 4. Will the call itself succeed?
  let simulation = { ok: true, reason: null };
  try {
    await rpc.call('eth_call', [{ from: sender, to, data, value: ethers.toQuantity(value), gas: ethers.toQuantity(gasLimit) }, 'pending']);
    add('revert', 'pass', 'The call succeeds in simulation.');
  } catch (err) {
    simulation = { ok: false, reason: decodeRevert(revertData(err), err.rpcMessage || err.message) };
    const burn = preview.approved
      ? ` The sponsor approves before the call runs, so sending it would still spend ${fmt(reserveWei)} of ${label}'s budget for nothing.`
      : '';
    add('revert', 'block', `The call would fail with ${simulation.reason}.${burn}`);
  }

  // 5. Gas sizing
  if (needed !== null && req.gasLimit && gasLimit * 10000n > needed * cfg.oversizeFactorBps) {
    add('gas', 'block', `Gas limit ${gasLimit} is far above the ~${needed} this call needs; it would reserve ${fmt(gasLimit * fees.maxFeePerGas - needed * fees.maxFeePerGas)} of extra budget.`);
  } else if (needed === null && simulation.ok) {
    add('gas', 'warn', `Could not estimate gas (${plain.error ?? est.error}); using ${gasLimit}.`);
  } else {
    add('gas', 'pass', `Gas limit ${gasLimit}${plain.gas !== null ? ` (estimate ${plain.gas} + ${Number(cfg.gasBufferBps - 10000n) / 100}%)` : ''}.`);
  }

  const blocked = checks.filter((c) => c.status === 'block');
  const verdict = blocked.length ? 'BLOCK' : 'ALLOW';
  // Money the sponsor would actually lose if this were sent anyway: only when the sponsor would approve.
  const wasteWei = verdict === 'BLOCK' && preview.approved ? reserveWei : 0n;
  const explanation =
    verdict === 'ALLOW'
      ? `Safe to send. The sponsor approves and the call succeeds in simulation. It reserves ${fmt(reserveWei)} of ${label}'s budget, and the sponsor settles the actual gas used.`
      : blocked.map((c) => c.message).join(' ');

  return {
    verdict,
    explanation,
    account: label,
    sender,
    payer,
    call: { to, data, selector: data.slice(0, 10), value },
    plan: {
      chainId: cfg.chainId,
      nonce,
      gasLimit,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      payerData,
      reserveWei,
    },
    sponsor: { decision: preview.decision, source: preview.source, rules },
    simulation,
    budgetBeforeWei: budget.remainingWei,
    senderBalanceWei: BigInt(balanceHex),
    wouldWasteWei: wasteWei,
    checks,
    blockedBy: blocked.map((c) => c.id),
  };
}
