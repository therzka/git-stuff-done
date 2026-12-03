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
  './copilotArtifacts': {},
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
  artifactsSection: '_No Noodle or Gist artifacts found in available Copilot history._',
};

test('assembles Artifacts with links and retains incomplete-history warnings', () => {
  const output = assembleSection('2026-12-02', {
    ...parts,
    mentionsSection: '_No mentions found._',
    artifactsSection: '- Edited Noodle: [Planning](https://github.com/orgs/example/noodles/42)\n\n_Artifact history was incomplete._',
  });
  assert.match(output, /### Artifacts\n- Edited Noodle: \[Planning\]\(https:\/\/github.com\/orgs\/example\/noodles\/42\)/);
  assert.match(output, /Artifact history was incomplete/);
  assert.match(output, /### GitHub/);
  assert.match(output, /### Meetings/);
});

test('persists artifact links in the daily block and reuses them in the standalone summary', async (t) => {
  const savedEnv = { SLACK_TEAM: process.env.SLACK_TEAM, GITHUB_ORG: process.env.GITHUB_ORG };
  process.env.SLACK_TEAM = '';
  process.env.GITHUB_ORG = '';
  t.after(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const artifacts = loadTypeScript('src/lib/copilotArtifacts.ts', { '@github/copilot-sdk': {} });
  let log = 'My original notes.\n';
  let summary;
  let collections = 0;
  const activity = loadTypeScript('src/lib/dailyActivity.ts', {
    ...mocks,
    './github': { fetchGitHubActivity: async () => parts.gh, findAgentPRsActiveOn: async () => [] },
    './agentTasks': { fetchAgentTasks: async () => [] },
    './meetings': { fetchMeetings: async () => ({ status: 'ok', meetings: [], partial: false }), renderMeetingsSection },
    './copilotArtifacts': {
      renderArtifactsSection: artifacts.renderArtifactsSection,
      fetchCopilotArtifacts: async (date) => {
        assert.equal(date, '2026-12-02');
        collections++;
        return { status: 'ok', partial: false, artifacts: [
          { kind: 'Noodle', action: 'Edited', title: 'Planning', url: 'https://github.com/orgs/example/noodles/42' },
          { kind: 'Gist', action: 'Created', title: 'Commands', url: 'https://gist.github.com/example/abc123' },
        ] };
      },
    },
    './managedBlock': loadTypeScript('src/lib/managedBlock.ts'),
    './constants': { DAILY_ACTIVITY_KEY: 'daily-activity' },
    './files': {
      isValidDate: (date) => date === '2026-12-02',
      readLog: async () => log,
      updateLog: async (_date, updater) => { log = updater(log); },
      writeSummary: async (filename, content) => { summary = content; return filename; },
    },
    './git': { commitWorkLog: () => {} },
  });
  const section = await activity.generateDailyActivity('2026-12-02');
  assert.match(log, /^My original notes\./);
  assert.ok(log.includes(`<!-- daily-activity:start -->\n${section}\n<!-- daily-activity:end -->`));
  assert.match(section, /### Artifacts\n/);
  assert.ok(section.includes('Edited Noodle: [Planning](https://github.com/orgs/example/noodles/42)'));
  assert.ok(section.includes('Created Gist: [Commands](https://gist.github.com/example/abc123)'));
  const filename = await activity.generateAndSaveDailyActivitySummary('2026-12-02');
  assert.equal(filename, '2026-12-02-daily-activity.md');
  assert.equal(summary, section);
  assert.equal(collections, 1);
});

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
    }],
  });
  assert.match(output, /Planning/);
  assert.match(output, /Calendar results were incomplete/);
  assert.doesNotMatch(output, /attendance isn't verified/);
});
