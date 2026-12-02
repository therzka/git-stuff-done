import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

async function loadInit(t, phase) {
  const previous = process.env.NEXT_PHASE;
  if (phase === undefined) delete process.env.NEXT_PHASE;
  else process.env.NEXT_PHASE = phase;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PHASE;
    else process.env.NEXT_PHASE = previous;
  });
  let starts = 0;
  loadTypeScript('src/lib/init.ts', { './scheduler': { startScheduler: () => { starts++; } } });
  await new Promise((resolve) => setImmediate(resolve));
  return starts;
}

test('starts the scheduler when the server runs', async (t) => {
  assert.equal(await loadInit(t, undefined), 1);
});

test('does not start the scheduler during a production build', async (t) => {
  assert.equal(await loadInit(t, 'phase-production-build'), 0);
});
