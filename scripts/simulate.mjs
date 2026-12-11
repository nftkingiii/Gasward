#!/usr/bin/env node
// Offline demo: starts the fake chain and runs the full boundary verification against it.
// Output goes to evidence/simulated/. Nothing here touches Pharos.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createFakeChain, simEnv } from '../test/support/fakechain.mjs';
import { REPO_ROOT } from '../src/config.mjs';

const chain = createFakeChain();
const { server, url } = await chain.listen();
const child = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts/verify-boundaries.mjs'), '--broadcast', '--prove-burn', '--interleave', '--send-declined'], {
  cwd: REPO_ROOT,
  env: { ...process.env, ...simEnv(url) },
  stdio: 'inherit',
});
child.on('exit', (code) => {
  server.close();
  process.exit(code ?? 1);
});
