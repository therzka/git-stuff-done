import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

async function startsOnRegister(t, env) {
  const keys = ['NEXT_RUNTIME', 'NEXT_PHASE', 'NEXT_PUBLIC_DEMO'];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) {
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  t.after(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  let starts = 0;
  const { register } = loadTypeScript('src/instrumentation.ts', {
    './lib/scheduler': { startScheduler: () => { starts++; } },
  });
  await register();
  return starts;
}

test('starts the scheduler when the Node.js server boots', async (t) => {
  assert.equal(await startsOnRegister(t, { NEXT_RUNTIME: 'nodejs' }), 1);
});

test('does not start the scheduler during a production build', async (t) => {
  assert.equal(await startsOnRegister(t, { NEXT_RUNTIME: 'nodejs', NEXT_PHASE: 'phase-production-build' }), 0);
});

test('does not start the scheduler in the edge runtime', async (t) => {
  assert.equal(await startsOnRegister(t, { NEXT_RUNTIME: 'edge' }), 0);
});

test('does not start the scheduler in demo mode', async (t) => {
  assert.equal(await startsOnRegister(t, { NEXT_RUNTIME: 'nodejs', NEXT_PUBLIC_DEMO: 'true' }), 0);
});
