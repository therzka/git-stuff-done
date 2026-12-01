import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

const mocks = {
  '@github/copilot-sdk': {},
  './github': {},
  './slackThreadContext': {},
  './slackChannels': {},
  './agentTasks': {},
  './managedBlock': {},
  './files': {},
  './git': {},
  './copilot': {},
  './constants': {},
  './meetings': {},
};
const { assembleSection } = loadTypeScript('src/lib/dailyActivity.ts', mocks);
const { renderMeetingsSection } = loadTypeScript('src/lib/meetings.ts', {
  '@github/copilot-sdk': {},
});

const parts = {
  gh: {
    prsOpened: [], prsMerged: [], prsClosedUnmerged: [], issuesOpened: [],
    issuesClosed: [], reviews: [], comments: [], commits: [], truncated: false,
  },
  agent: [],
  meetingsSection: '_No accepted or organized meetings._',
};

test('omits empty Slack Mentions but retains content and warnings', () => {
  for (const mentionsSection of ['', '_No mentions found._']) {
    const output = assembleSection('2026-11-25', { ...parts, mentionsSection });
    assert.doesNotMatch(output, /### Slack Mentions|### Slack\n/);
  }
  for (const mentionsSection of ['- A mention', '_Mentions summary unavailable._', '_⚠️ Some messages may be missing._']) {
    const output = assembleSection('2026-11-25', { ...parts, mentionsSection });
    assert.ok(output.includes(`### Slack Mentions\n${mentionsSection}`));
  }
});

test('renders meetings without the attendance disclaimer and retains coverage warnings', () => {
  const output = renderMeetingsSection({
    status: 'ok',
    partial: true,
    meetings: [{
      subject: 'Planning',
      start: new Date('2026-11-25T18:00:00Z'),
      end: new Date('2026-11-25T19:00:00Z'),
      organized: false,
      recording: 'not-teams',
    }],
  });
  assert.match(output, /Planning/);
  assert.match(output, /Calendar results were incomplete/);
  assert.doesNotMatch(output, /attendance isn't verified/);
});
