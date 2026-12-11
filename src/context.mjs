import { loadAccounts, loadConfig } from './config.mjs';
import { createRpc } from './rpc.mjs';
import { openLedger } from './ledger.mjs';

export function createContext(overrides = {}) {
  const cfg = { ...loadConfig(), ...overrides };
  return { cfg, rpc: createRpc(cfg.rpcUrl), accounts: loadAccounts(), ledger: openLedger(cfg.ledgerPath) };
}
