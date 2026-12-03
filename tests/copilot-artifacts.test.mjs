import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

const date = '2026-12-02';
const metadata = (sessionId) => ({
  sessionId, startTime: new Date('2026-12-01T18:00:00Z'),
  modifiedTime: new Date('2026-12-03T07:30:00Z'), isRemote: false,
});
const event = (type, data, timestamp = '2026-12-03T07:00:00Z') => ({
  id: crypto.randomUUID(), parentId: null, type, timestamp, data,
});
const start = (toolCallId, toolName, args = {}) =>
  event('tool.execution_start', { toolCallId, toolName, arguments: args });
const complete = (toolCallId, result, success = true) =>
  event('tool.execution_complete', { toolCallId, success, result });
const noodle = { title: 'Release notes', url: 'https://github.com/orgs/example/noodles/42' };
const gist = { description: 'Useful commands', html_url: 'https://gist.github.com/example/abc123' };

function collector(sessions, histories) {
  class Client {
    async listSessions() {
      if (sessions instanceof Error) throw sessions;
      return sessions;
    }
    async resumeSession(id, config) {
      // Preserve pending work without emitting a resume event or repairing history.
      assert.equal(config.continuePendingWork, true);
      assert.equal(config.suppressResumeEvent, true);
      assert.equal(config.allowTranscriptRecovery, false);
      return {
        getEvents: async () => {
          if (histories[id] instanceof Error) throw histories[id];
          return histories[id];
        },
        disconnect: async () => {},
      };
    }
    async stop() { return []; }
    async forceStop() {}
  }
  return loadTypeScript('src/lib/copilotArtifacts.ts', {
    '@github/copilot-sdk': { CopilotClient: Client },
  });
}

test('collects correlated Noodle and Gist mutations by Pacific completion day and deduplicates links', async () => {
  const { fetchCopilotArtifacts, renderArtifactsSection } = collector(
    [metadata('active'), {
      ...metadata('old'), startTime: new Date('2026-11-29T18:00:00Z'),
      modifiedTime: new Date('2026-11-30T18:00:00Z'),
    }],
    { active: [
      start('n', 'noodles-remote-noodle_create_doc'),
      start('g', 'functions.invoke_canvas_action', { instanceId: 'my-gists', actionName: 'create_gist' }),
      complete('g', { content: JSON.stringify({ gist }) }),
      complete('n', { content: '', structuredContent: { document: noodle } }),
      start('edit', 'noodle_edit_doc_markdown'),
      complete('edit', { content: JSON.stringify(noodle) }),
    ] },
  );
  const result = await fetchCopilotArtifacts(date);
  assert.equal(result.status, 'ok');
  assert.equal(result.partial, false);
  assert.deepEqual(result.artifacts.map(({ title, url }) => ({ title, url })).sort((a, b) => a.title.localeCompare(b.title)), [
    { title: 'Release notes', url: noodle.url },
    { title: 'Useful commands', url: gist.html_url },
  ]);
  const output = renderArtifactsSection(result);
  assert.match(output, /\[Release notes\]\(https:\/\/github.com\/orgs\/example\/noodles\/42\)/);
  assert.match(output, /\[Useful commands\]\(https:\/\/gist.github.com\/example\/abc123\)/);
});

test('excludes failed, read-only, unrelated and off-day calls without mining request contents', async () => {
  const { fetchCopilotArtifacts, renderArtifactsSection } = collector([metadata('active')], { active: [
    start('failed', 'noodle_create_doc'),
    complete('failed', { content: JSON.stringify(noodle) }, false),
    start('read', 'noodle_get_doc'),
    complete('read', { content: JSON.stringify(noodle) }),
    start('delete', 'invoke_canvas_action', { actionName: 'delete_gist' }),
    complete('delete', { content: JSON.stringify(gist) }),
    start('error', 'noodle_update_doc_title'),
    complete('error', { content: JSON.stringify({ isError: true, ...noodle }) }),
    start('unrelated', 'bash'),
    complete('unrelated', { content: JSON.stringify(noodle) }),
    start('tomorrow', 'noodle_replace_doc_html'),
    { ...complete('tomorrow', { content: JSON.stringify(noodle) }), timestamp: '2026-12-03T08:00:00Z' },
  ] });
  const result = await fetchCopilotArtifacts(date);
  assert.equal(result.status, 'ok');
  assert.equal(result.partial, false);
  assert.deepEqual(result.artifacts, []);
  assert.match(renderArtifactsSection(result), /No .*artifacts/i);
});

test('retains confirmed artifacts and reports unreadable or missing history instead of a complete no-match', async () => {
  const { fetchCopilotArtifacts, renderArtifactsSection } = collector(
    [metadata('active'), metadata('unreadable')],
    { active: [
      start('g', 'invoke_canvas_action', { actionName: 'update_gist' }),
      complete('g', { content: JSON.stringify(gist) }),
      start('missing', 'noodle_update_doc_title', { title: 'Do not persist', url: noodle.url }),
      complete('missing', { content: 'Updated successfully' }),
    ], unreadable: new Error('private history must not appear in output') },
  );
  const result = await fetchCopilotArtifacts(date);
  assert.equal(result.partial, true);
  assert.equal(result.artifacts.length, 1);
  assert.match(renderArtifactsSection(result), /Useful commands/);
  assert.match(renderArtifactsSection(result), /incomplete/i);
  assert.doesNotMatch(JSON.stringify(result), /Do not persist|private history/);

  const unavailable = collector(new Error('not connected'), {});
  const missing = await unavailable.fetchCopilotArtifacts(date);
  assert.equal(missing.status, 'unavailable');
  assert.match(unavailable.renderArtifactsSection(missing), /unavailable/i);
  assert.doesNotMatch(unavailable.renderArtifactsSection(missing), /No .*artifacts/i);

  const disconnected = loadTypeScript('src/lib/copilotArtifacts.ts', {
    '@github/copilot-sdk': {
      CopilotClient: class { constructor() { throw new Error('SDK connection unavailable'); } },
    },
  });
  assert.equal((await disconnected.fetchCopilotArtifacts(date)).status, 'unavailable');
});
