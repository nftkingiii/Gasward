// Network defaults, contract addresses and account loading.
// Keys come only from the environment (or a local, git-ignored .env file).
// Nothing in this module ever returns a private key to a caller outside it.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Public Pharos Atlantic testnet defaults. Every value can be overridden by an env variable.
export const DEFAULTS = Object.freeze({
  chainId: 688689,
  rpcUrl: 'https://atlantic.dplabs-internal.com',
  explorerUrl: 'https://atlantic.pharosscan.xyz',
  nativeSymbol: 'PROS',
  // Sponsor that holds the A/B/C budgets in the challenge starter kit. Run `gasward doctor` to confirm.
  payer: '0xfa219F1493D5ee63cEbC266327E40F0A299D431B',
  targetedSponsor: '0x78e4F60a08118F57b63f063bAC296cC38a4adA66',
  faucetSponsor: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356',
  sponsorRegistry: '0x6971878d08a820dcd2ac83a879752788ade4f6c5',
  referenceApp: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983',
  defaultMaxFeeGwei: '1',
  defaultTipGwei: '0',
  gasBufferBps: 12000, // estimate * 1.20
  oversizeFactorBps: 15000, // a caller gas limit above 1.5x the need is flagged as quota waste
  receiptTimeoutSeconds: 90,
});

/** Minimal .env reader: KEY=value lines, # comments. Shell variables always win. */
export function loadDotEnv(file = path.join(process.cwd(), '.env')) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

const env = (name, fallback) => {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
};

export function loadConfig() {
  loadDotEnv();
  const cfg = {
    chainId: Number(env('PHAROS_CHAIN_ID', DEFAULTS.chainId)),
    rpcUrl: env('PHAROS_RPC_URL', DEFAULTS.rpcUrl),
    explorerUrl: env('PHAROS_EXPLORER_URL', DEFAULTS.explorerUrl),
    nativeSymbol: env('PHAROS_NATIVE_SYMBOL', DEFAULTS.nativeSymbol),
    payer: ethers.getAddress(env('GASWARD_PAYER', DEFAULTS.payer)),
    targetedSponsor: ethers.getAddress(env('PHAROS_TARGETED_SPONSOR', DEFAULTS.targetedSponsor)),
    faucetSponsor: ethers.getAddress(env('PHAROS_FAUCET_SPONSOR', DEFAULTS.faucetSponsor)),
    sponsorRegistry: ethers.getAddress(env('PHAROS_SPONSOR_REGISTRY', DEFAULTS.sponsorRegistry)),
    referenceApp: ethers.getAddress(env('PHAROS_REFERENCE_APP', DEFAULTS.referenceApp)),
    maxFeePerGas: ethers.parseUnits(env('GASWARD_MAX_FEE_GWEI', DEFAULTS.defaultMaxFeeGwei), 'gwei'),
    tip: ethers.parseUnits(env('GASWARD_TIP_GWEI', DEFAULTS.defaultTipGwei), 'gwei'),
    gasBufferBps: BigInt(env('GASWARD_GAS_BUFFER_BPS', DEFAULTS.gasBufferBps)),
    oversizeFactorBps: BigInt(env('GASWARD_OVERSIZE_BPS', DEFAULTS.oversizeFactorBps)),
    receiptTimeoutSeconds: Number(env('GASWARD_RECEIPT_TIMEOUT', DEFAULTS.receiptTimeoutSeconds)),
    ledgerPath: path.resolve(env('GASWARD_LEDGER', path.join(process.cwd(), 'gasward-ledger', 'receipts.jsonl'))),
    simulated: env('GASWARD_SIMULATED', '') === '1',
  };
  return cfg;
}

const LABELS = ['A', 'B', 'C'];

/**
 * Loads the A/B/C accounts. Each comes from GASWARD_KEY_<L> (signing), else the starter kit's PRIVATE_KEY_<L>
 * so one .env serves both, or GASWARD_ADDR_<L> (watch only).
 * Returns a vault object: callers can ask for an address or for a signature, never for the key.
 */
export function loadAccounts() {
  loadDotEnv();
  const wallets = new Map();
  const addresses = new Map();
  for (const label of LABELS) {
    const key = process.env[`GASWARD_KEY_${label}`] || process.env[`PRIVATE_KEY_${label}`];
    const addr = process.env[`GASWARD_ADDR_${label}`];
    if (key) {
      const wallet = new ethers.Wallet(key.startsWith('0x') ? key : `0x${key}`);
      wallets.set(label, wallet);
      addresses.set(label, wallet.address);
      if (addr && ethers.getAddress(addr) !== wallet.address) {
        throw new Error(`GASWARD_ADDR_${label} does not match the address of GASWARD_KEY_${label}`);
      }
    } else if (addr) {
      addresses.set(label, ethers.getAddress(addr));
    }
  }
  return Object.freeze({
    labels: () => [...addresses.keys()],
    address(label) {
      const a = addresses.get(label);
      if (!a) throw new Error(`Account ${label} is not configured. Set GASWARD_KEY_${label} or GASWARD_ADDR_${label}.`);
      return a;
    },
    canSign: (label) => wallets.has(label),
    labelOf(address) {
      for (const [l, a] of addresses) if (a.toLowerCase() === String(address).toLowerCase()) return l;
      return null;
    },
    signDigest(label, digest) {
      const w = wallets.get(label);
      if (!w) throw new Error(`Account ${label} is watch-only here (no GASWARD_KEY_${label}).`);
      return ethers.Signature.from(w.signingKey.sign(digest));
    },
    signLegacy(label, tx) {
      const w = wallets.get(label);
      if (!w) throw new Error(`Account ${label} is watch-only here (no GASWARD_KEY_${label}).`);
      return w.signTransaction(tx);
    },
  });
}

export const explorerTx = (cfg, hash) => `${cfg.explorerUrl}/tx/${hash}`;
export const explorerAddress = (cfg, addr) => `${cfg.explorerUrl}/address/${addr}`;
