// Pharos type 0x53 sponsored transaction codec, written from the public spec
// (PharosNetwork/pharos-proposal, proposals/sponsored_transaction.md).
//
// Envelope: 0x53 || rlp([chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit, to, value,
//                        data, accessList, payer, payerData, yParity, r, s])
// Sender digest: keccak256(0x53 || rlp(first 11 fields)). The sender signs payer and payerData too,
// so nobody can move a signed transaction onto a different payer.
import { ethers } from 'ethers';

export const TX_TYPE = 0x53;
export const WILLPAY_SELECTOR = '0x1e0cf379';

/** Canonical RLP integer: zero is the empty string, no leading zero bytes. */
export function rlpInt(value) {
  const n = BigInt(value ?? 0);
  if (n < 0n) throw new Error(`negative integer cannot be RLP encoded: ${value}`);
  if (n === 0n) return '0x';
  const hex = n.toString(16);
  return `0x${hex.length % 2 ? '0' : ''}${hex}`;
}

const rlpAddr = (a) => (a ? ethers.getAddress(a).toLowerCase() : '0x');
const rlpAccessList = (list = []) =>
  list.map(({ address, storageKeys = [] }) => [
    rlpAddr(address),
    storageKeys.map((k) => ethers.zeroPadValue(k, 32)),
  ]);

function unsignedFields(tx) {
  if (!tx.payer || ethers.getAddress(tx.payer) === ethers.ZeroAddress) {
    throw new Error('a 0x53 transaction needs a non-zero payer');
  }
  return [
    rlpInt(tx.chainId),
    rlpInt(tx.nonce),
    rlpInt(tx.maxPriorityFeePerGas),
    rlpInt(tx.maxFeePerGas),
    rlpInt(tx.gasLimit),
    rlpAddr(tx.to),
    rlpInt(tx.value ?? 0n),
    ethers.hexlify(tx.data ?? '0x'),
    rlpAccessList(tx.accessList),
    rlpAddr(tx.payer),
    ethers.hexlify(tx.payerData ?? '0x'),
  ];
}

export function senderDigest(tx) {
  return ethers.keccak256(ethers.concat([Uint8Array.of(TX_TYPE), ethers.encodeRlp(unsignedFields(tx))]));
}

/**
 * Signs with a signer function (digest -> ethers.Signature), so callers never hold the key.
 * Returns { raw, hash, digest }.
 */
export function signSponsored(tx, signDigest) {
  const digest = senderDigest(tx);
  const sig = signDigest(digest);
  const raw = ethers.concat([
    Uint8Array.of(TX_TYPE),
    ethers.encodeRlp([
      ...unsignedFields(tx),
      rlpInt(sig.yParity),
      // r and s are RLP integers: leading zero bytes must be stripped or the node rejects the tx.
      rlpInt(BigInt(sig.r)),
      rlpInt(BigInt(sig.s)),
    ]),
  ]);
  return { raw: ethers.hexlify(raw), hash: ethers.keccak256(raw), digest };
}

/** Decodes a raw 0x53 envelope and recovers the sender from the signature. */
export function decodeSponsored(rawHex) {
  const bytes = ethers.getBytes(rawHex);
  if (bytes[0] !== TX_TYPE) throw new Error(`not a 0x53 transaction (type byte 0x${bytes[0]?.toString(16)})`);
  const f = ethers.decodeRlp(bytes.slice(1));
  if (!Array.isArray(f) || f.length !== 14) throw new Error(`expected 14 fields, got ${f?.length}`);
  const int = (h) => (h === '0x' ? 0n : BigInt(h));
  for (const i of [0, 1, 2, 3, 4, 6, 11, 12, 13]) {
    if (f[i] !== '0x' && f[i].startsWith('0x00')) throw new Error(`non-canonical integer in field ${i}`);
  }
  const digest = ethers.keccak256(ethers.concat([Uint8Array.of(TX_TYPE), ethers.encodeRlp(f.slice(0, 11))]));
  const sig = {
    r: ethers.zeroPadValue(f[12] === '0x' ? '0x00' : f[12], 32),
    s: ethers.zeroPadValue(f[13] === '0x' ? '0x00' : f[13], 32),
    yParity: Number(int(f[11])),
  };
  return {
    type: TX_TYPE,
    hash: ethers.keccak256(bytes),
    chainId: int(f[0]),
    nonce: int(f[1]),
    maxPriorityFeePerGas: int(f[2]),
    maxFeePerGas: int(f[3]),
    gasLimit: int(f[4]),
    to: f[5] === '0x' ? null : ethers.getAddress(f[5]),
    value: int(f[6]),
    data: f[7],
    accessList: f[8],
    payer: ethers.getAddress(f[9]),
    payerData: f[10],
    sender: ethers.recoverAddress(digest, sig),
  };
}
