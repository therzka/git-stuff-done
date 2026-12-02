import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

test('GET reports the latest background sync result', async () => {
  const lastSync = { committed: false, pushed: false, message: 'Nothing to commit', pushError: 'logs/day.md conflicted', at: '2026-12-02T15:00:00.000Z' };
  const { GET } = loadTypeScript('src/app/api/commit/route.ts', {
    'next/server': { NextResponse: { json: (body, init) => ({ body, init }) } },
    '@/lib/git': { commitWorkLog: () => { throw new Error('GET must not sync'); }, getLastSyncResult: () => lastSync },
  });
  const response = await GET();
  assert.deepEqual(response.body, { lastSync });
});
