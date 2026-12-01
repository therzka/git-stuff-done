import assert from 'node:assert/strict';
import test from 'node:test';
import { loadGitHub, loadWithOrgs, searchItem } from './helpers/github-fixture.mjs';

test('linkifies all configured organizations case-insensitively and respects ignored repositories', async () => {
  const github = loadGitHub({}, { ignoredRepos: ['beta/ignored', 'legacy'] });
  const urls = [
    'https://github.com/Alpha/repo/issues/1',
    'https://github.com/beta/repo/pull/2',
    'https://github.com/other/repo/pull/3',
    'https://github.com/beta/ignored/issues/4',
    'https://github.com/alpha/legacy/issues/5',
  ];
  assert.deepEqual(await github.extractGitHubUrls(urls.join('\n')), urls.slice(0, 2));
});

test('issue searches use separate normalized organization qualifiers', async () => {
  let query;
  const client = {
    users: { getAuthenticated: async () => ({ data: { login: 'me' } }) },
    search: { issuesAndPullRequests: async ({ q }) => {
      query = q;
      return { data: { total_count: 1, items: [searchItem(1, 'beta')] } };
    } },
    graphql: async () => ({}),
  };
  const issues = await loadGitHub(client).fetchMyIssues();
  assert.match(query, /org:alpha org:beta/);
  assert.doesNotMatch(query, /,/);
  assert.equal(issues[0].repoFullName, 'beta/repo');
});

test('notifications include both organizations but exclude unrelated and ignored repositories', async () => {
  const notification = (id, owner, repo = 'repo') => ({
    id, reason: 'mention', repository: { owner: { login: owner }, name: repo, full_name: `${owner}/${repo}` },
    subject: { type: 'Issue', title: id, url: `https://api.github.com/repos/${owner}/${repo}/issues/1` },
    updated_at: '2026-10-14T10:00:00Z', unread: true,
  });
  const client = {
    activity: { listNotificationsForAuthenticatedUser: async () => ({
      data: [notification('a', 'Alpha'), notification('b', 'beta'), notification('c', 'other'), notification('d', 'beta', 'ignored')],
    }) },
    request: async () => ({ data: { state: 'open' } }),
  };
  const result = await loadGitHub(client, { ignoredRepos: ['beta/ignored'] }).fetchNotifications();
  assert.deepEqual(result.map((n) => n.id), ['a', 'b']);
});

test('repository browsing and search paginate across all configured organizations', async () => {
  const calls = [];
  const client = {
    search: { repos: async (options) => {
      calls.push(options);
      return { data: { total_count: 10, items: [
        { name: 'repo', full_name: 'alpha/repo' },
        { name: 'repo', full_name: 'beta/repo' },
      ] } };
    } },
    repos: { listForOrg: async (options) => {
      calls.push(options);
      return { data: [] };
    } },
  };
  const github = loadGitHub(client);
  for (const query of [undefined, 'repo']) {
    const page = await github.fetchOrgRepos({ page: 2, perPage: 2, query });
    assert.deepEqual(page.repos.map((r) => r.fullName), ['alpha/repo', 'beta/repo']);
    assert.equal(page.hasMore, true);
  }
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.match(call.q, /org:alpha org:beta/);
    assert.equal(call.page, 2);
    assert.equal(call.per_page, 2);
  }
});

test('member autocomplete merges and deduplicates members from configured organizations', async () => {
  const fetched = [];
  const route = loadWithOrgs('src/app/api/org-members/route.ts', {
    '@/lib/github': { getOctokit: async () => ({
      orgs: { listMembers: async ({ org }) => {
        fetched.push(org);
        return { data: [
          { login: 'shared', avatar_url: 'https://example.invalid/shared' },
          { login: `${org}-member`, avatar_url: `https://example.invalid/${org}` },
        ] };
      } },
    }) },
  });

  const response = await route.GET({ nextUrl: new URL('http://localhost/api/org-members?q=member') });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).members.map((m) => m.login), ['alpha-member', 'beta-member']);
  const shared = await route.GET({ nextUrl: new URL('http://localhost/api/org-members?q=shared') });
  assert.equal((await shared.json()).members.length, 1);
  assert.deepEqual(fetched, ['alpha', 'beta']);
});

test('repository browsing preserves single-organization pagination without search', async () => {
  let options;
  const github = loadGitHub({
    repos: { listForOrg: async (args) => {
      options = args;
      return { data: [{ name: 'repo', full_name: 'alpha/repo' }] };
    } },
  }, {}, ' Alpha ');
  assert.deepEqual(await github.fetchOrgRepos({ page: 2, perPage: 1 }), {
    repos: [{ name: 'repo', fullName: 'alpha/repo' }], hasMore: true,
  });
  assert.equal(options.org, 'alpha');
  assert.equal(options.page, 2);
});

test('an empty organization configuration never triggers an unscoped repository search', async () => {
  const github = loadGitHub({}, {}, ' , ');
  await assert.rejects(github.fetchOrgRepos(), /No GitHub organizations configured/);
});

test('finds older Copilot PRs from GitHub and checks known agent PRs outside the search', async () => {
  const renamed = { event: 'renamed', created_at: '2026-11-25T18:00:00Z', actor: { login: 'me' } };
  const client = {
    users: { getAuthenticated: async () => ({ data: { login: 'me' } }) },
    request: async (route, args) => {
      if (route === 'GET /search/issues') {
        return { data: { items: [searchItem(1), searchItem(2)] } };
      }
      const events = {
        1: [renamed, { event: 'committed', message: 'Change\n\nCo-authored-by: Copilot App <copilot@example.com>' }],
        2: [renamed, { event: 'copilot_work_started', performed_via_github_app: { slug: 'copilot-pull-request-reviewer' } }],
        3: [renamed],
      };
      return { data: events[args.issue_number] };
    },
  };
  const github = loadGitHub(client, {}, 'alpha');
  const result = await github.findAgentPRsActiveOn([{ repoFullName: 'other/repo', number: 3 }], '2026-11-25');
  assert.deepEqual(result.map((p) => `${p.repoFullName}#${p.number}`).sort(), ['alpha/repo#1', 'other/repo#3']);
});
