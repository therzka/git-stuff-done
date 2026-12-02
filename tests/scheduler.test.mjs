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
