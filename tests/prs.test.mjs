import assert from 'node:assert/strict';
import test from 'node:test';
import { loadGitHub, searchItem } from './helpers/github-fixture.mjs';

function fixture({ failBatch = -1 } = {}) {
  const calls = [];
  const restCalls = [];
  const queries = [];
  let active = 0;
  let maxActive = 0;
  const items = Array.from({ length: 12 }, (_, i) => searchItem(i + 1, i % 2 ? 'beta' : 'alpha'));
  const client = {
    users: { getAuthenticated: async () => ({ data: { login: 'me' } }) },
    search: { issuesAndPullRequests: async ({ q }) => {
      queries.push(q);
      return { data: { total_count: items.length, items } };
    } },
    pulls: { get: async (options) => {
      restCalls.push(options);
      return { data: { additions: 99, deletions: 7, draft: true, head: { ref: 'old-rest' } } };
    } },
    graphql: async (query) => {
      const batch = [...query.matchAll(/(pr\d+):\s*repository\([^)]*\)\s*\{\s*pullRequest\(number:\s*(\d+)\)/g)];
      const index = calls.length;
      calls.push({ query, numbers: batch.map((m) => Number(m[2])) });
      active++;
      maxActive = Math.max(active, maxActive);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      if (index === failBatch) throw new Error('Synthetic batch failure');
      return Object.fromEntries(batch.map(([, alias, num]) => [alias, { pullRequest: {
        number: Number(num), additions: Number(num) * 10, deletions: Number(num),
        isDraft: true, headRefName: `branch-${num}`, isInMergeQueue: false,
        mergeQueueEntry: { position: 1, state: 'LOCKED' }, reviewDecision: 'APPROVED',
        commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [
          { __typename: 'CheckRun', conclusion: 'SUCCESS', isRequired: true },
          { __typename: 'StatusContext', state: 'FAILURE', isRequired: false },
        ] } } } }] },
        reviewThreads: { nodes: [
          { isResolved: false, isOutdated: false, comments: { nodes: [{ author: { login: 'reviewer' } }] } },
          { isResolved: true, isOutdated: false, comments: { nodes: [{ author: { login: 'reviewer' } }] } },
          { isResolved: false, isOutdated: false, comments: { nodes: [{ author: { login: 'reviewer' } }, { author: { login: 'me' } }] } },
        ] },
      } }]));
    },
  };
  return { github: loadGitHub(client), calls, restCalls, queries, maxActive: () => maxActive };
}

test('loads PR details in sequential batches of at most five without per-PR REST calls', async () => {
  const f = fixture();
  const prs = await f.github.fetchMyPRs();
  assert.equal(f.restCalls.length, 0);
  assert.deepEqual(f.calls.map((c) => c.numbers.length), [5, 5, 2]);
  assert.equal(f.maxActive(), 1);
  assert.equal(prs.length, 12);
  assert.deepEqual(prs.map((pr) => pr.number), Array.from({ length: 12 }, (_, i) => 12 - i));
  for (const pr of prs) {
    assert.equal(pr.additions, pr.number * 10);
    assert.equal(pr.deletions, pr.number);
    assert.equal(pr.draft, true);
    assert.equal(pr.branchName, `branch-${pr.number}`);
    assert.equal(pr.reviewDecision, 'APPROVED');
    assert.equal(pr.mergeQueueState, 'merging');
    assert.equal(pr.ciStatus, 'success');
    assert.equal(pr.unresolvedThreads, 1);
  }
  for (const query of f.queries) assert.match(query, /org:alpha org:beta/);
  for (const call of f.calls) {
    for (const field of ['additions', 'deletions', 'isDraft', 'headRefName']) assert.ok(call.query.includes(field));
  }
});

test('a failed PR batch is logged without discarding details from other batches', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const f = fixture({ failBatch: 1 });
  const prs = await f.github.fetchMyPRs();
  assert.equal(f.calls.length, 3);
  assert.equal(prs.find((pr) => pr.number === 12).branchName, 'branch-12');
  assert.equal(prs.find((pr) => pr.number === 7).branchName, '');
  assert.equal(prs.find((pr) => pr.number === 1).branchName, 'branch-1');
  assert.equal(errors.mock.calls.length, 1);
});
