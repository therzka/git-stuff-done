import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'gsd-log-test-'));
  const previous = process.env.GIT_STUFF_DONE_DATA_DIR;
  process.env.GIT_STUFF_DONE_DATA_DIR = root;
  t.after(() => {
    if (previous === undefined) delete process.env.GIT_STUFF_DONE_DATA_DIR;
    else process.env.GIT_STUFF_DONE_DATA_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const files = loadTypeScript('src/lib/files.ts');
  const route = loadTypeScript('src/app/api/log/route.ts', {
    '@/lib/files': files,
  });
  const request = (body) => new Request('http://localhost/api/log', {
    method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  });
  return { files, root, route, request };
}

test('a stale editor save cannot erase an external addition', async (t) => {
  const { files, root } = fixture(t);
  const date = '2026-11-30';
  await files.writeLog(date, 'Original notes\n');
  const baseContent = await files.readLog(date);
  await files.writeLog(date, 'Original notes\n\n[Standup recap](https://example.invalid/recap)\n');
  await assert.rejects(files.writeLog(date, 'Original notes plus pending edits\n', baseContent), {
    name: 'LogConflictError',
  });
  assert.equal(readFileSync(path.join(root, 'logs', `${date}.md`), 'utf8'),
    'Original notes\n\n[Standup recap](https://example.invalid/recap)\n');
});

test('an accepted editor save returns the persisted content', async (t) => {
  const { files } = fixture(t);
  assert.equal(await files.writeLog('2026-11-30', 'My notes', ''), 'My notes');
});

test('the API rejects unguarded and stale saves without changing the log', async (t) => {
  const { files, route, request } = fixture(t);
  const date = '2026-11-30';
  await files.writeLog(date, 'Newer notes');
  assert.equal((await route.PUT(request({ date, content: 'Stale notes' }))).status, 400);
  const response = await route.PUT(request({ date, content: 'Pending edit', baseContent: 'Old notes' }));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).content, 'Newer notes');
  assert.equal(await files.readLog(date), 'Newer notes');
});

test('concurrent duplicate link additions append once and keep existing notes', async (t) => {
  const { files, route, request } = fixture(t);
  const date = '2026-11-30';
  await files.writeLog(date, 'Existing notes\n');
  const body = { date, title: 'Standup recap', url: 'https://example.invalid/recap' };
  const responses = await Promise.all(Array.from({ length: 5 }, () => route.POST(request(body))));
  assert.ok(responses.every((response) => response.ok));
  assert.equal(await files.readLog(date),
    'Existing notes\n\n- [Standup recap](https://example.invalid/recap)\n');
});

test('link insertion validates dates and URLs and escapes markdown labels', async (t) => {
  const { files, route, request } = fixture(t);
  const body = { date: '2026-11-30', title: 'Recap [notes]\nnext', url: 'https://example.invalid/recap' };
  for (const invalid of [{ date: '../escape' }, { url: 'javascript:alert(1)' }, { title: '' }]) {
    assert.equal((await route.POST(request({ ...body, ...invalid }))).status, 400);
  }
  assert.equal((await route.POST(request(body))).status, 200);
  assert.equal(await files.readLog(body.date),
    '- [Recap \\[notes\\] next](https://example.invalid/recap)\n');
});

test('a different recap URL with a shared prefix is not treated as a duplicate', async (t) => {
  const { files, route, request } = fixture(t);
  const date = '2026-11-30';
  await files.writeLog(date, '- [Other](https://example.invalid/recap-other)\n');
  const response = await route.POST(request({ date, title: 'Recap', url: 'https://example.invalid/recap' }));
  assert.equal((await response.json()).added, true);
  assert.match(await files.readLog(date), /\[Recap\]\(https:\/\/example.invalid\/recap\)/);
});

test('linkifying cannot erase a recap that arrives while transformation is running', async (t) => {
  const { files, route, request } = fixture(t);
  const date = '2026-11-30';
  await files.writeLog(date, 'Notes');
  const linkify = loadTypeScript('src/app/api/linkify/route.ts', {
    '@/lib/files': files,
    '@/lib/copilot': { linkifyWorkLog: async () => {
      await route.POST(request({ date, title: 'Recap', url: 'https://example.invalid/recap' }));
      return 'Linkified notes';
    } },
  });
  assert.equal((await linkify.POST(request({ date }))).status, 409);
  assert.equal(await files.readLog(date), 'Notes\n\n- [Recap](https://example.invalid/recap)\n');
});
