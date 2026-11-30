import { loadTypeScript } from './load-typescript.mjs';

export function loadWithOrgs(filename, mocks = {}, orgs = ' Alpha, beta, ALPHA, ') {
  const previous = process.env.GITHUB_ORG;
  process.env.GITHUB_ORG = orgs;
  try {
    return loadTypeScript(filename, mocks);
  } finally {
    if (previous === undefined) delete process.env.GITHUB_ORG;
    else process.env.GITHUB_ORG = previous;
  }
}

export function loadGitHub(client, config = {}, orgs) {
  return loadWithOrgs('src/lib/github.ts', {
    '@octokit/rest': { Octokit: class { constructor() { return client; } } },
    child_process: { execFileSync: () => 'synthetic-test-token' },
    './files': { readConfig: async () => ({ ignoredRepos: [], ...config }) },
  }, orgs);
}

export function searchItem(number, owner = 'alpha') {
  return {
    id: number,
    number,
    title: `PR ${number}`,
    repository_url: `https://api.github.com/repos/${owner}/repo`,
    html_url: `https://github.com/${owner}/repo/pull/${number}`,
    state: 'open',
    draft: false,
    created_at: '2026-10-13T10:00:00Z',
    updated_at: new Date(Date.UTC(2026, 9, 14, 0, number)).toISOString(),
    user: { login: 'me' },
    assignees: [{ login: 'me' }],
    labels: [],
    comments: 0,
  };
}
