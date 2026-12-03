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
const gist = {
  id: 'abc123', description: 'Useful commands', public: false,
  htmlUrl: 'https://gist.github.com/example/abc123',
  createdAt: '2026-12-03T07:00:00Z', updatedAt: '2026-12-03T07:00:00Z',
  files: [{ filename: 'commands.md', content: 'Do not persist file contents', truncated: false }],
};

function collector(sessions, histories) {
  class Client {
    started = false;
    async start() { this.started = true; }
    async listSessions() {
      assert.equal(this.started, true, 'SDK transport must be started before listing');
      if (sessions instanceof Error) throw sessions;
      return sessions;
    }
    async resumeSession() { throw new Error('History collection must never resume a session'); }
    rpc = {
      sessions: {
        readPersistedEvents: async ({ sessionId, cursor }) => {
          const history = histories[sessionId];
          if (history instanceof Error) throw history;
          const pages = Array.isArray(history) ? [history] : history.pages;
          const index = cursor === undefined ? 0 : Number(cursor);
          if (pages[index] instanceof Error) throw pages[index];
          return {
            events: pages[index], cursor: String(index + 1),
            hasMore: index + 1 < pages.length, cursorStatus: 'ok',
          };
        },
      },
    };
    async stop() { return []; }
    async forceStop() {}
  }
  return loadTypeScript('src/lib/copilotArtifacts.ts', {
    '@github/copilot-sdk': { CopilotClient: Client },
  });
}

test('labels native-shaped mutations Created or Edited, deduplicates, and sorts by title across history pages', async () => {
  const { fetchCopilotArtifacts, renderArtifactsSection } = collector(
    [metadata('active'), {
      ...metadata('old'), startTime: new Date('2026-11-29T18:00:00Z'),
      modifiedTime: new Date('2026-11-30T18:00:00Z'),
    }],
    { active: { pages: [[
      start('n', 'noodles-remote-noodle_create_doc'),
      start('g', 'functions.invoke_canvas_action', { instanceId: 'my-gists', actionName: 'create_gist' }),
    ], [
      complete('g', { content: JSON.stringify({ result: { gist, source: 'github', untrustedContent: true } }) }),
      complete('n', { content: '', structuredContent: { document: noodle } }),
      start('edit', 'noodle_edit_doc_markdown'),
      complete('edit', { content: JSON.stringify(noodle) }),
      start('prior', 'noodle_update_doc_title'),
      complete('prior', { content: JSON.stringify({ title: 'A prior document', url: 'https://github.com/orgs/example/noodles/43' }) }),
    ]] } },
  );
  const result = await fetchCopilotArtifacts(date);
  assert.equal(result.status, 'ok');
  assert.equal(result.partial, false);
  assert.deepEqual(result.artifacts.map(({ title, url, action }) => ({ title, url, action })), [
    { title: 'A prior document', url: 'https://github.com/orgs/example/noodles/43', action: 'Edited' },
    { title: 'Release notes', url: noodle.url, action: 'Created' },
    { title: 'Useful commands', url: gist.htmlUrl, action: 'Created' },
  ]);
  const output = renderArtifactsSection(result);
  assert.match(output, /Created Noodle: \[Release notes\]\(https:\/\/github.com\/orgs\/example\/noodles\/42\)/);
  assert.match(output, /Created Gist: \[Useful commands\]\(https:\/\/gist.github.com\/example\/abc123\)/);
  assert.match(output, /Edited Noodle: \[A prior document\]/);
  assert.doesNotMatch(JSON.stringify(result), /Do not persist file contents/);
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

test('links metadata-only Noodle edits to a successful read result with the same document id', async () => {
  const url = 'https://noodles.github.com/example/30/documents/doc-42';
  const { fetchCopilotArtifacts, renderArtifactsSection } = collector([metadata('active')], { active: [
    start('read', 'noodle_get_doc', { url }),
    complete('read', { content: '', structuredContent: {
      id: 'doc-42', title: 'Planning', markdown: 'Private document body must not be persisted',
    } }),
    start('edit', 'noodle_edit_doc_markdown', { document_id: 'doc-42', operation: { markdown: 'Never use request content' } }),
    complete('edit', { content: '', structuredContent: {
      capabilities: ['edit'], edit: { base_sequence: '12', changed: true }, schema_version: '1',
    } }),
  ] });
  const result = await fetchCopilotArtifacts(date);
  assert.equal(result.partial, false);
  assert.deepEqual(result.artifacts, [{ kind: 'Noodle', action: 'Edited', title: 'Planning', url }]);
  assert.match(renderArtifactsSection(result), /Edited Noodle: \[Planning\]\(https:\/\/noodles.github.com\/example\/30\/documents\/doc-42\)/);
  assert.doesNotMatch(JSON.stringify(result), /Private document|Never use/);
});

test('reports metadata-only Noodle edits as incomplete when no read result matches the document id', async () => {
  const { fetchCopilotArtifacts, renderArtifactsSection } = collector([metadata('active')], { active: [
    start('read', 'noodle_get_doc', { url: 'https://noodles.github.com/example/30/documents/other-doc' }),
    complete('read', { content: '', structuredContent: { id: 'other-doc', title: 'Wrong document' } }),
    start('edit', 'noodle_edit_doc_markdown', { document_id: 'doc-42' }),
    complete('edit', { content: '', structuredContent: { edit: { changed: true, base_sequence: '12' } } }),
  ] });
  const result = await fetchCopilotArtifacts(date);
  assert.equal(result.partial, true);
  assert.deepEqual(result.artifacts, []);
  assert.match(renderArtifactsSection(result), /incomplete/i);
  assert.doesNotMatch(renderArtifactsSection(result), /Wrong document/);
});

test('retains confirmed artifacts and reports unreadable or missing history instead of a complete no-match', async () => {
  const { fetchCopilotArtifacts, renderArtifactsSection } = collector(
    [metadata('active'), metadata('unreadable')],
    { active: { pages: [[
      start('g', 'invoke_canvas_action', { actionName: 'update_gist' }),
      complete('g', { content: JSON.stringify(gist) }),
      start('missing', 'noodle_update_doc_title', { title: 'Do not persist', url: noodle.url }),
      complete('missing', { content: '', structuredContent: {
        capabilities: ['edit'], edit: { base_sequence: '12', changed: true }, schema_version: '1',
      } }),
    ], new Error('later history page unavailable')] }, unreadable: new Error('private history must not appear in output') },
  );
  const result = await fetchCopilotArtifacts(date);
  assert.equal(result.partial, true);
  assert.equal(result.artifacts.length, 1);
  assert.equal(result.artifacts[0].action, 'Edited');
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
