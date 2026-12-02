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
  // A second clone stands in for edits made directly on the remote (e.g. on GitHub).
  const pushFromElsewhere = (file, content) => {
    const other = mkdtempSync(path.join(root, 'other-'));
    execFileSync('git', ['clone', '--quiet', remote, other], { env, stdio: 'ignore' });
    const otherGit = (...args) => execFileSync('git', args, { cwd: other, env, stdio: 'ignore' });
    otherGit('config', 'user.name', 'Elsewhere');
    otherGit('config', 'user.email', 'elsewhere@example.invalid');
    otherGit('config', 'commit.gpgsign', 'false');
    mkdirSync(path.dirname(path.join(other, file)), { recursive: true });
    writeFileSync(path.join(other, file), content);
    otherGit('add', file);
    otherGit('commit', '--quiet', '-m', `Remote edit ${file}`);
    otherGit('push', '--quiet', 'origin', 'main');
  };
  return { cwd, remote, git, pushFromElsewhere, commitWorkLog: lib.commitWorkLog, getLastSyncResult: lib.getLastSyncResult };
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

test('pulls remote edits to other logs before pushing local changes', (t) => {
  const { cwd, git, pushFromElsewhere, commitWorkLog } = repository(t);
  pushFromElsewhere('logs/other.md', 'edited on remote');
  writeFileSync(path.join(cwd, 'logs', 'day.md'), 'updated log');
  const result = commitWorkLog();
  assert.equal(result.committed, true);
  assert.equal(result.pushed, true);
  assert.equal(readFileSync(path.join(cwd, 'logs', 'other.md'), 'utf8'), 'edited on remote');
  assert.equal(git('rev-parse', 'refs/remotes/origin/main'), git('rev-parse', 'HEAD'));
  assert.equal(git('rev-list', '--merges', '--count', 'HEAD'), '0');
});

test('pulls remote edits when there is nothing local to commit', (t) => {
  const { cwd, git, pushFromElsewhere, commitWorkLog } = repository(t);
  pushFromElsewhere('logs/day.md', 'edited on remote');
  const result = commitWorkLog();
  assert.equal(result.committed, false);
  assert.equal(result.pushed, true);
  assert.equal(readFileSync(path.join(cwd, 'logs', 'day.md'), 'utf8'), 'edited on remote');
  assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'refs/remotes/origin/main'));
});

test('stops without pushing or changing local files when the same log conflicts', (t) => {
  t.mock.method(console, 'error', () => {});
  const { cwd, remote, git, pushFromElsewhere, commitWorkLog } = repository(t);
  pushFromElsewhere('logs/day.md', 'edited on remote');
  const remoteHead = execFileSync('git', ['--git-dir', remote, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
  writeFileSync(path.join(cwd, 'logs', 'day.md'), 'edited locally');
  const result = commitWorkLog();
  assert.equal(result.committed, true);
  assert.equal(result.pushed, false);
  assert.match(result.pushError, /logs\/day\.md/);
  assert.equal(readFileSync(path.join(cwd, 'logs', 'day.md'), 'utf8'), 'edited locally');
  assert.equal(git('log', '-1', '--format=%s'), result.message);
  assert.equal(git('status', '--porcelain'), '');
  assert.throws(() => git('rev-parse', '--verify', '--quiet', 'REBASE_HEAD'));
  assert.equal(execFileSync('git', ['--git-dir', remote, 'rev-parse', 'main'], { encoding: 'utf8' }).trim(), remoteHead);
});

test('keeps unrelated uncommitted changes when pulling remote edits', (t) => {
  const { cwd, git, pushFromElsewhere, commitWorkLog } = repository(t);
  pushFromElsewhere('logs/other.md', 'edited on remote');
  writeFileSync(path.join(cwd, 'code.txt'), 'unstaged code');
  writeFileSync(path.join(cwd, 'logs', 'day.md'), 'updated log');
  const result = commitWorkLog();
  assert.equal(result.pushed, true);
  assert.equal(readFileSync(path.join(cwd, 'logs', 'other.md'), 'utf8'), 'edited on remote');
  assert.equal(readFileSync(path.join(cwd, 'code.txt'), 'utf8'), 'unstaged code');
  assert.equal(git('stash', 'list'), '');
});

test('records the latest sync result so a background conflict can be shown', (t) => {
  t.mock.method(console, 'error', () => {});
  const { cwd, git, pushFromElsewhere, commitWorkLog, getLastSyncResult } = repository(t);
  pushFromElsewhere('logs/day.md', 'edited on remote');
  writeFileSync(path.join(cwd, 'logs', 'day.md'), 'edited locally');
  commitWorkLog();
  const failed = getLastSyncResult();
  assert.equal(failed.pushed, false);
  assert.match(failed.pushError, /logs\/day\.md/);
  assert.ok(!Number.isNaN(Date.parse(failed.at)));

  git('reset', '--quiet', '--hard', 'origin/main');
  commitWorkLog();
  assert.equal(getLastSyncResult().pushed, true);
  assert.equal(getLastSyncResult().pushError, undefined);
});
