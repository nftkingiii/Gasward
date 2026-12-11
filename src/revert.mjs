// Turns raw revert data into a short readable reason.
import { ethers } from 'ethers';

const KNOWN = new Map([
  [ethers.id('ZeroInput()').slice(0, 10), 'ZeroInput()'],
]);
const coder = ethers.AbiCoder.defaultAbiCoder();

export function revertData(err) {
  const candidates = [err?.data, err?.data?.data, err?.error?.data, err?.info?.error?.data];
  for (const c of candidates) if (typeof c === 'string' && c.startsWith('0x')) return c;
  return null;
}

export function decodeRevert(data, fallbackMessage = '') {
  if (!data || data === '0x') return fallbackMessage ? fallbackMessage.replace(/^execution reverted:?\s*/i, '') || 'reverted' : 'reverted without a reason';
  const sel = data.slice(0, 10);
  try {
    if (sel === '0x08c379a0') return `Error("${coder.decode(['string'], `0x${data.slice(10)}`)[0]}")`;
    if (sel === '0x4e487b71') return `Panic(0x${coder.decode(['uint256'], `0x${data.slice(10)}`)[0].toString(16)})`;
  } catch {
    // fall through
  }
  return KNOWN.get(sel) ?? `custom error ${sel}`;
}
