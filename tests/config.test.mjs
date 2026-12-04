import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

function dataDir(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'gsd-config-test-'));
  const previous = process.env.GIT_STUFF_DONE_DATA_DIR;
  process.env.GIT_STUFF_DONE_DATA_DIR = root;
  t.after(() => {
    if (previous === undefined) delete process.env.GIT_STUFF_DONE_DATA_DIR;
    else process.env.GIT_STUFF_DONE_DATA_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test('automatic Daily Activity is on by default', async (t) => {
  dataDir(t);
  const { readConfig } = loadTypeScript('src/lib/files.ts');
  assert.equal((await readConfig()).dailyActivityAutoRun, true);
});

test('reads a saved choice to turn automatic Daily Activity off', async (t) => {
  const root = dataDir(t);
  mkdirSync(path.join(root, 'data'));
  writeFileSync(path.join(root, 'data', 'config.json'), JSON.stringify({ dailyActivityAutoRun: false }));
  const { readConfig } = loadTypeScript('src/lib/files.ts');
  assert.equal((await readConfig()).dailyActivityAutoRun, false);
});

function configRoute(saved) {
  return loadTypeScript('src/app/api/config/route.ts', {
    'next/server': { NextResponse: { json: (body, init) => ({ body, init }) } },
    '@/lib/files': {
      readConfig: async () => ({ ignoredRepos: [], fontSize: '1', slackChannels: [], blockedSlackChannels: [], dailyActivityAutoRun: true }),
      writeConfig: async (config) => { saved.push(config); },
    },
  });
}

test('settings can turn automatic Daily Activity off', async () => {
  const saved = [];
  const { PUT } = configRoute(saved);
  const response = await PUT({ json: async () => ({ dailyActivityAutoRun: false }) });
  assert.equal(saved[0].dailyActivityAutoRun, false);
  assert.equal(response.body.dailyActivityAutoRun, false);
});

test('ignores a non-boolean automatic Daily Activity value', async () => {
  const saved = [];
  const { PUT } = configRoute(saved);
  await PUT({ json: async () => ({ dailyActivityAutoRun: 'no' }) });
  assert.equal(saved[0].dailyActivityAutoRun, true);
});
