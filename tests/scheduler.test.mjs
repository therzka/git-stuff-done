import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

test('syncs with the remote as soon as the scheduler starts', (t) => {
  t.mock.method(console, 'log', () => {});
  let syncs = 0;
  const { startScheduler, stopScheduler } = loadTypeScript('src/lib/scheduler.ts', {
    './git': {
      commitWorkLog: () => {
        syncs++;
        return { committed: false, pushed: true, message: 'Nothing to commit' };
      },
      isNewDay: () => false,
    },
    './files': { getTodayDate: () => '2026-12-02', readConfig: async () => ({ dailyActivityHour: 24, dailySummaryFileHour: 24 }) },
    './dailyActivity': {
      generateDailyActivity: async () => {},
      generateAndSaveDailyActivitySummary: async () => '',
      dailyActivityBlockExists: async () => false,
    },
  });
  t.after(() => stopScheduler());
  startScheduler();
  assert.equal(syncs, 1);
});

async function runSchedulerOnce(t, config) {
  t.mock.method(console, 'log', () => {});
  const calls = { generate: 0, save: 0 };
  const { startScheduler, stopScheduler } = loadTypeScript('src/lib/scheduler.ts', {
    './git': {
      commitWorkLog: () => ({ committed: false, pushed: true, message: 'Nothing to commit' }),
      isNewDay: () => false,
    },
    './files': { getTodayDate: () => '2026-12-02', readConfig: async () => config },
    './dailyActivity': {
      generateDailyActivity: async () => { calls.generate++; },
      generateAndSaveDailyActivitySummary: async () => { calls.save++; return 'summary.md'; },
      dailyActivityBlockExists: async () => false,
    },
  });
  t.after(() => stopScheduler());
  startScheduler();
  await new Promise((resolve) => setTimeout(resolve, 50));
  return calls;
}

test('does not run Daily Activity automatically when the setting is off', async (t) => {
  const calls = await runSchedulerOnce(t, { dailyActivityAutoRun: false, dailyActivityHour: 0, dailySummaryFileHour: 0 });
  assert.deepEqual(calls, { generate: 0, save: 0 });
});

test('runs Daily Activity automatically when the setting is on', async (t) => {
  const calls = await runSchedulerOnce(t, { dailyActivityAutoRun: true, dailyActivityHour: 0, dailySummaryFileHour: 0 });
  assert.deepEqual(calls, { generate: 1, save: 1 });
});
