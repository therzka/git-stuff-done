import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

function repository(t, { empty = false } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'gsd-git-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'work');
  const remote = path.join(root, 'origin.git');
  mkdirSync(cwd);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  delete env.GIT_INDEX_FILE;
  const git = (...args) => execFileSync('git', args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  git('init', '--quiet', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', path.join(root, 'no-hooks'));
  mkdirSync(path.join(cwd, 'logs'));
  writeFileSync(path.join(cwd, 'logs', 'day.md'), 'original');
  writeFileSync(path.join(cwd, 'code.txt'), 'original');
  if (!empty) {
    git('add', '.');
    git('commit', '--quiet', '-m', 'Initial fixture');
  }
  git('init', '--bare', '--quiet', '-b', 'main', remote);
  git('remote', 'add', 'origin', remote);
  if (!empty) git('push', '--quiet', '-u', 'origin', 'main');
  const lib = loadTypeScript('src/lib/git.ts', {
    './files': { getDataRoot: () => cwd, getTodayDate: () => '2026-10-14' },
    child_process: {
      execFileSync: (command, args, options) => execFileSync(command, args, {
        ...options, env, stdio: ['ignore', 'pipe', 'pipe'],
      }),
    },
  });
  return { cwd, remote, git, commitWorkLog: lib.commitWorkLog };
}

test('commits only data paths while preserving unrelated staged and unstaged changes', (t) => {
  const { cwd, git, commitWorkLog } = repository(t);
  writeFileSync(path.join(cwd, 'code.txt'), 'staged code');
  git('add', 'code.txt');
  writeFileSync(path.join(cwd, 'code.txt'), 'unstaged code');
  writeFileSync(path.join(cwd, 'logs', 'day.md'), 'updated log');
  const result = commitWorkLog('Update fixture');
  assert.equal(result.committed, true);
  assert.deepEqual(git('show', '--pretty=', '--name-only', 'HEAD').split('\n'), ['logs/day.md']);
  assert.equal(git('show', ':code.txt'), 'staged code');
  assert.equal(readFileSync(path.join(cwd, 'code.txt'), 'utf8'), 'unstaged code');
});

test('does not commit unrelated staged files when data has not changed', (t) => {
  const { cwd, git, commitWorkLog } = repository(t);
  writeFileSync(path.join(cwd, 'code.txt'), 'staged code');
  git('add', 'code.txt');
  const head = git('rev-parse', 'HEAD');
  assert.equal(commitWorkLog().committed, false);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('diff', '--cached', '--name-only'), 'code.txt');
});

test('reports failed pushes and retries without requiring another data edit', (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const { cwd, remote, git, commitWorkLog } = repository(t);
  git('remote', 'set-url', 'origin', path.join(cwd, 'missing.git'));
  writeFileSync(path.join(cwd, 'logs', 'day.md'), 'updated log');
  const failed = commitWorkLog();
  assert.equal(failed.committed, true);
  assert.equal(failed.pushed, false);
  assert.match(failed.pushError, /.+/);
  assert.equal(errors.mock.calls.length, 1);
  const head = git('rev-parse', 'HEAD');
  git('remote', 'set-url', 'origin', remote);
  const retried = commitWorkLog();
  assert.equal(retried.committed, false);
  assert.equal(retried.pushed, true);
  assert.equal(git('rev-parse', 'refs/remotes/origin/main'), head);
});

test('commits deletion of the last file in a data directory', (t) => {
  const { cwd, git, commitWorkLog } = repository(t);
  rmSync(path.join(cwd, 'logs', 'day.md'));
  assert.equal(commitWorkLog().committed, true);
  assert.equal(git('show', '--pretty=', '--name-status', 'HEAD'), 'D\tlogs/day.md');
});

test('includes an already-staged deletion of the last data file', (t) => {
  const { git, commitWorkLog } = repository(t);
  git('rm', 'logs/day.md');
  assert.equal(commitWorkLog().committed, true);
  assert.equal(git('show', '--pretty=', '--name-status', 'HEAD'), 'D\tlogs/day.md');
});

test('creates the first data-only commit without consuming unrelated staged code', (t) => {
  t.mock.method(console, 'error', () => {});
  const { git, commitWorkLog } = repository(t, { empty: true });
  git('add', 'code.txt');
  const result = commitWorkLog();
  assert.equal(result.committed, true);
  assert.equal(git('show', '--pretty=', '--name-only', 'HEAD'), 'logs/day.md');
  assert.equal(git('diff', '--cached', '--name-only'), 'code.txt');
});

test('GIT_STUFF_DONE_PUSH=false commits locally without pushing', (t) => {
  const previous = process.env.GIT_STUFF_DONE_PUSH;
  process.env.GIT_STUFF_DONE_PUSH = 'false';
  t.after(() => {
    if (previous === undefined) delete process.env.GIT_STUFF_DONE_PUSH;
    else process.env.GIT_STUFF_DONE_PUSH = previous;
  });
  const { cwd, git, commitWorkLog } = repository(t);
  const remoteHead = git('rev-parse', 'refs/remotes/origin/main');
  writeFileSync(path.join(cwd, 'logs', 'day.md'), 'local only');
  const result = commitWorkLog();
  assert.equal(result.committed, true);
  assert.equal(result.pushed, false);
  assert.equal(result.pushSkipped, true);
  assert.notEqual(git('rev-parse', 'HEAD'), remoteHead);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/main').split('\t')[0], remoteHead);
});
