import { COPILOT_AGENT_LOGIN, getGitHubOrgs, isCopilotLogin } from "./constants";
import { Octokit } from "@octokit/rest";
import { execFileSync } from "child_process";
import { readConfig } from "./files";

function orgSearchQuery(): string {
  const orgs = getGitHubOrgs();
  if (orgs.length === 0) throw new Error("No GitHub organizations configured");
  return orgs.map((org) => `org:${org}`).join(" ");
}

function isIgnoredRepo(fullName: string, ignoredRepos: string[]): boolean {
  const normalized = fullName.toLowerCase();
  const name = normalized.split("/").pop();
  return ignoredRepos.some((repo) => repo.toLowerCase() === normalized || repo.toLowerCase() === name);
}

// --- Token retrieval (cached per process) ---

let cachedToken: string | null = null;

export async function getGitHubToken(): Promise<string> {
  if (cachedToken) return cachedToken;
  // Prefer explicit read-only token, then GH_TOKEN, then gh CLI
  const envToken = process.env.GITHUB_READ_TOKEN || process.env.GH_TOKEN;
  if (envToken) {
    cachedToken = envToken.trim();
    return cachedToken;
  }
  try {
    cachedToken = execFileSync("gh", ["auth", "token"], {
      encoding: "utf-8",
    }).trim();
  } catch {
    throw new Error(
      "Failed to retrieve GitHub token. Set GITHUB_READ_TOKEN env var or ensure `gh` CLI is installed and authenticated.",
    );
  }
  if (!cachedToken) {
    throw new Error("GitHub token is empty.");
  }
  return cachedToken;
}

// --- Octokit client ---

let cachedOctokit: Octokit | null = null;

export async function getOctokit(): Promise<Octokit> {
  if (cachedOctokit) return cachedOctokit;
  const token = await getGitHubToken();
  cachedOctokit = new Octokit({ auth: token });
  return cachedOctokit;
}

// Retry a Search API call once if it returns total_count: 0. GitHub Search has
// known incidents where the lexical backend returns spurious zeros; a single
// retry after a short delay materially improves reliability without making the
// genuinely-empty case much slower.
async function searchWithRetryOnZero<
  T extends { data: { total_count: number; items: unknown[] } },
>(label: string, fn: () => Promise<T>): Promise<T> {
  const first = await fn();
  if (first.data.total_count > 0) return first;
  await new Promise((r) => setTimeout(r, 500));
  const retry = await fn();
  if (retry.data.total_count > 0) {
    console.log(
      `[github] ${label}: retry returned`,
      retry.data.total_count,
      "(first was 0)",
    );
    return retry;
  }
  return first;
}

// --- Issue / PR detail fetching ---

export type GitHubLinkInfo = {
  url: string;
  owner: string;
  repo: string;
  number: number;
  type: "issue" | "pull";
  title: string;
  state: string;
  labels: string[];
};

const GITHUB_URL_RE =
  /https:\/\/github\.com\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)/;

const GITHUB_URL_RE_GLOBAL =
  /https:\/\/github\.com\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)/g;

export function parseGitHubUrl(url: string): {
  owner: string;
  repo: string;
  number: number;
  type: "issue" | "pull";
} | null {
  const match = url.match(GITHUB_URL_RE);
  if (!match) return null;
  return {
    owner: match[1],
    repo: match[2],
    type: match[3] === "pull" ? "pull" : "issue",
    number: parseInt(match[4], 10),
  };
}

export async function fetchLinkInfo(
  url: string,
): Promise<GitHubLinkInfo | null> {
  const parsed = parseGitHubUrl(url);
  if (!parsed) return null;

  const octokit = await getOctokit();
  const { owner, repo, number, type } = parsed;

  try {
    if (type === "pull") {
      const { data } = await octokit.pulls.get({
        owner,
        repo,
        pull_number: number,
      });
      return {
        url,
        owner,
        repo,
        number,
        type,
        title: data.title,
        state: data.state,
        labels: data.labels.map((l) =>
          typeof l === "string" ? l : (l.name ?? ""),
        ),
      };
    }

    const { data } = await octokit.issues.get({
      owner,
      repo,
      issue_number: number,
    });
    return {
      url,
      owner,
      repo,
      number,
      type,
      title: data.title,
      state: data.state,
      labels: data.labels.map((l) =>
        typeof l === "string" ? l : (l.name ?? ""),
      ),
    };
  } catch {
    return null;
  }
}

export async function extractGitHubUrls(markdown: string): Promise<string[]> {
  const matches = markdown.match(GITHUB_URL_RE_GLOBAL);
  if (!matches) return [];
  const config = await readConfig();
  return Array.from(new Set(matches)).filter((url) => {
    const parsed = parseGitHubUrl(url);
    return (
      parsed &&
      getGitHubOrgs().includes(parsed.owner.toLowerCase()) &&
      !isIgnoredRepo(`${parsed.owner}/${parsed.repo}`, config.ignoredRepos)
    );
  });
}

// --- My PRs ---

export type MyPullRequest = {
  id: number;
  number: number;
  title: string;
  url: string;
  repoFullName: string;
  state: string;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  reviewDecision: string | null;
  ciStatus: "success" | "failure" | "pending" | null;
  unresolvedThreads: number;
  mergeQueueState: "queued" | "merging" | null;
  authorLogin: string;
  isAssignee: boolean;
  branchName: string;
};

export async function fetchMyPRs(): Promise<MyPullRequest[]> {
  console.log("[github] fetchMyPRs: Starting fetch");
  const octokit = await getOctokit();
  const config = await readConfig();
  const { data: userData } = await octokit.users.getAuthenticated();
  const user = userData.login;
  const orgQuery = orgSearchQuery();
  console.log("[github] fetchMyPRs: User =", user, "Orgs =", getGitHubOrgs());

  // Fetch PRs authored by and assigned to the user (two queries, deduplicated).
  // Run sequentially: GitHub's Search API silently returns 0 results when hit
  // with concurrent calls from the same token. Retry-on-zero compensates for
  // GitHub Search incidents that yield spurious empty responses.
  const authoredRes = await searchWithRetryOnZero("fetchMyPRs authored", () =>
    octokit.search.issuesAndPullRequests({
      q: `is:pr is:open author:${user} ${orgQuery}`,
      sort: "updated",
      order: "desc",
      per_page: 30,
    }),
  );
  const assignedRes = await searchWithRetryOnZero("fetchMyPRs assigned", () =>
    octokit.search.issuesAndPullRequests({
      q: `is:pr is:open assignee:${user} ${orgQuery}`,
      sort: "updated",
      order: "desc",
      per_page: 30,
    }),
  );
  console.log(
    "[github] fetchMyPRs: Authored =",
    authoredRes.data.items.length,
    "Assigned =",
    assignedRes.data.items.length,
  );

  // Deduplicate by ID and sort by updatedAt
  const seenIds = new Set<number>();
  const allItems = [...authoredRes.data.items, ...assignedRes.data.items]
    .filter((item) => {
      if (seenIds.has(item.id)) return false;
      seenIds.add(item.id);
      return true;
    })
    .sort(
      (a, b) =>
        new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
    )
    .slice(0, 30);

  const prs: MyPullRequest[] = allItems
    .filter((item) => {
      const fullName = item.repository_url.split("/").slice(-2).join("/");
      return !isIgnoredRepo(fullName, config.ignoredRepos);
    })
    .map((item) => ({
      id: item.id,
      number: item.number,
      title: item.title,
      url: item.html_url,
      repoFullName: item.repository_url.split("/").slice(-2).join("/"),
      state: item.state,
      draft: item.draft ?? false,
      createdAt: item.created_at,
      updatedAt: item.updated_at,
      additions: 0,
      deletions: 0,
      reviewDecision: null,
      ciStatus: null,
      unresolvedThreads: 0,
      mergeQueueState: null,
      authorLogin: item.user?.login ?? "",
      isAssignee: item.assignees?.some((a) => a.login === user) ?? false,
      branchName: "",
    }));

  // Sequential batches bound both concurrency and the nested review-thread query cost.
  const batchSize = 5;
  for (let offset = 0; offset < prs.length; offset += batchSize) {
    const batch = prs.slice(offset, offset + batchSize);
    try {
      const fragments = batch.map((pr, index) => {
        const [owner, repo] = pr.repoFullName.split("/");
        const num = pr.number;
        return `pr${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) {
          pullRequest(number: ${num}) {
            additions deletions isDraft headRefName isInMergeQueue
            mergeQueueEntry { state }
            reviewDecision
            commits(last: 1) { nodes { commit { statusCheckRollup {
              contexts(first: 100) { nodes {
                __typename
                ... on CheckRun { conclusion isRequired(pullRequestNumber: ${num}) }
                ... on StatusContext { state isRequired(pullRequestNumber: ${num}) }
              } }
            } } } }
            reviewThreads(first: 100) { nodes {
              isResolved isOutdated
              comments(first: 100) { nodes { author { login } } }
            } }
          }
        }`;
      });
      const query = `query { ${fragments.join("\n")} }`;
      type CheckContext = {
        __typename: "CheckRun" | "StatusContext";
        conclusion?: string | null;
        state?: string;
        isRequired: boolean;
      };
      type ReviewThread = {
        isResolved: boolean;
        isOutdated: boolean;
        comments: { nodes: { author: { login: string } | null }[] };
      };
      type GraphQLPR = {
        pullRequest: {
          additions: number;
          deletions: number;
          isDraft: boolean;
          headRefName: string;
          isInMergeQueue: boolean;
          mergeQueueEntry: { state: string } | null;
          reviewDecision: string | null;
          commits: {
            nodes: {
              commit: {
                statusCheckRollup: {
                  contexts: { nodes: CheckContext[] };
                } | null;
              };
            }[];
          };
          reviewThreads: { nodes: ReviewThread[] };
        } | null;
      };
      const result = await octokit.graphql<Record<string, GraphQLPR | null>>(query);

      for (const [index, pr] of batch.entries()) {
        const gql = result[`pr${index}`]?.pullRequest;
        if (!gql) {
          console.warn(`[github] fetchMyPRs: details unavailable for ${pr.repoFullName}#${pr.number}`);
          continue;
        }
        pr.additions = gql.additions;
        pr.deletions = gql.deletions;
        pr.draft = gql.isDraft;
        pr.branchName = gql.headRefName;

        if (gql.mergeQueueEntry) {
          const mqState = gql.mergeQueueEntry.state;
          pr.mergeQueueState =
            mqState === "LOCKED" || mqState === "MERGEABLE"
              ? "merging"
              : "queued";
        } else if (gql.isInMergeQueue) {
          pr.mergeQueueState = "queued";
        }
        pr.reviewDecision = gql.reviewDecision ?? null;

        // CI status — only consider required checks; fall back to all checks if none are required
        const contexts =
          gql.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ??
          [];
        if (contexts.length > 0) {
          const requiredChecks = contexts.filter((c) => c.isRequired);
          const checksToEvaluate =
            requiredChecks.length > 0 ? requiredChecks : contexts;

          const hasFailing = checksToEvaluate.some((c) => {
            if (c.__typename === "CheckRun") {
              return (
                c.conclusion === "FAILURE" ||
                c.conclusion === "TIMED_OUT" ||
                c.conclusion === "STARTUP_FAILURE"
              );
            }
            return c.state === "FAILURE" || c.state === "ERROR";
          });
          const hasPending = checksToEvaluate.some((c) => {
            if (c.__typename === "CheckRun") return c.conclusion === null;
            return c.state === "PENDING" || c.state === "EXPECTED";
          });

          if (hasFailing) pr.ciStatus = "failure";
          else if (hasPending) pr.ciStatus = "pending";
          else pr.ciStatus = "success";
        }

        // Count review threads with unanswered comments from human reviewers.
        // A thread counts only if a human reviewer (not the PR author, not a bot)
        // has commented AND the PR author hasn't replied after them.
        const isBot = (login: string) =>
          !login ||
          login.endsWith("[bot]") ||
          isCopilotLogin(login) ||
          login === "github-copilot";

        pr.unresolvedThreads = (gql.reviewThreads?.nodes ?? []).filter((t) => {
          if (t.isResolved) return false;
          if (t.isOutdated) return false;
          const comments = t.comments?.nodes ?? [];
          if (comments.length === 0) return false;

          // Check if any human reviewer (not the author, not a bot) participated
          const hasReviewerComment = comments.some((c) => {
            const login = c.author?.login ?? "";
            return !isBot(login) && login !== user;
          });
          if (!hasReviewerComment) return false;

          // Find the last non-bot comment — if it's from the author, they already replied
          const lastHumanComment = [...comments]
            .reverse()
            .find((c) => !isBot(c.author?.login ?? ""));
          if (!lastHumanComment) return false;
          return lastHumanComment.author?.login !== user;
        }).length;
      }
    } catch (err) {
      console.error(`[github] fetchMyPRs: GraphQL batch ${offset / batchSize + 1} failed:`, err);
    }
  }

  return prs;
}

// --- My Issues ---

export type MyIssue = {
  id: number;
  number: number;
  title: string;
  url: string;
  repoFullName: string;
  state: string;
  createdAt: string;
  updatedAt: string;
  labels: string[];
  commentCount: number;
  author: string;
  assignees: string[];
  linkedPRs: {
    number: number;
    title: string;
    url: string;
    state: string;
    isDraft: boolean;
    repoFullName: string;
  }[];
};

export async function fetchMyIssues(): Promise<MyIssue[]> {
  console.log("[github] fetchMyIssues: Starting fetch");
  const octokit = await getOctokit();
  const config = await readConfig();
  const { data: userData } = await octokit.users.getAuthenticated();
  const user = userData.login;
  console.log("[github] fetchMyIssues: User =", user, "Orgs =", getGitHubOrgs());

  const res = await searchWithRetryOnZero("fetchMyIssues", () =>
    octokit.search.issuesAndPullRequests({
      q: `is:issue is:open assignee:${user} ${orgSearchQuery()}`,
      sort: "updated",
      order: "desc",
      per_page: 30,
    }),
  );
  console.log("[github] fetchMyIssues: Found", res.data.items.length, "issues");

  const issues: MyIssue[] = res.data.items
    .filter((item) => {
      const fullName = item.repository_url.split("/").slice(-2).join("/");
      return !isIgnoredRepo(fullName, config.ignoredRepos);
    })
    .map((item) => {
      const urlParts = item.repository_url.split("/");
      const owner = urlParts[urlParts.length - 2];
      const repo = urlParts[urlParts.length - 1];
      return {
        id: item.id,
        number: item.number,
        title: item.title,
        url: item.html_url,
        repoFullName: `${owner}/${repo}`,
        state: item.state,
        createdAt: item.created_at,
        updatedAt: item.updated_at,
        labels: (item.labels as Array<{ name?: string }>)
          .map((l) => l.name ?? "")
          .filter(Boolean),
        commentCount: item.comments,
        author: item.user?.login ?? "",
        assignees: (item.assignees ?? []).map((a) => a.login),
        linkedPRs: [],
      };
    });

  // Batch-fetch linked PRs via GraphQL (timelineItems cross-references)
  try {
    const grouped = new Map<
      string,
      { owner: string; repo: string; numbers: number[] }
    >();
    for (const issue of issues) {
      const key = issue.repoFullName;
      if (!grouped.has(key)) {
        const [owner, repo] = key.split("/");
        grouped.set(key, { owner, repo, numbers: [] });
      }
      grouped.get(key)!.numbers.push(issue.number);
    }

    const fragments: string[] = [];
    const issueKeyMap: string[] = [];
    let idx = 0;
    for (const [, { owner, repo, numbers }] of grouped) {
      for (const num of numbers) {
        const alias = `issue${idx}`;
        fragments.push(
          `${alias}: repository(owner: "${owner}", name: "${repo}") { issue(number: ${num}) { timelineItems(itemTypes: [CROSS_REFERENCED_EVENT], last: 10) { nodes { ... on CrossReferencedEvent { source { __typename ... on PullRequest { number title url state isDraft repository { nameWithOwner } } } } } } } }`,
        );
        issueKeyMap.push(`${owner}/${repo}#${num}`);
        idx++;
      }
    }

    if (fragments.length > 0) {
      const query = `query { ${fragments.join("\n")} }`;
      type LinkedPR = {
        number: number;
        title: string;
        url: string;
        state: string;
        isDraft: boolean;
        repository?: {
          nameWithOwner: string;
        };
      };
      type GraphQLIssue = {
        issue: {
          timelineItems: {
            nodes: {
              source?: { __typename: string } & Partial<LinkedPR>;
            }[];
          };
        };
      };
      const result = await octokit.graphql<Record<string, GraphQLIssue>>(query);

      for (let i = 0; i < issueKeyMap.length; i++) {
        const alias = `issue${i}`;
        const key = issueKeyMap[i];
        const [repoFullName, numStr] = key.split("#");
        const num = parseInt(numStr, 10);
        const issueObj = issues.find(
          (iss) => iss.repoFullName === repoFullName && iss.number === num,
        );
        if (!issueObj) continue;
        const nodes = result[alias]?.issue?.timelineItems?.nodes ?? [];
        issueObj.linkedPRs = nodes
          .filter((n) => n.source?.__typename === "PullRequest")
          .map((n) => {
            const pr = n.source as LinkedPR;
            return {
              number: pr.number,
              title: pr.title,
              url: pr.url,
              state: pr.state,
              isDraft: pr.isDraft,
              repoFullName:
                pr.repository?.nameWithOwner ?? issueObj.repoFullName,
            };
          });
      }
    }
  } catch {
    /* degrade gracefully */
  }

  return issues;
}

// --- Notifications ---

export type GitHubNotification = {
  id: string;
  reason: string;
  title: string;
  url: string;
  repoFullName: string;
  type: string;
  updatedAt: string;
  unread: boolean;
  prState?: 'open' | 'draft';
};

const RELEVANT_REASONS = new Set([
  "review_requested",
  "mention",
  "assign",
  "author",
  "comment",
]);

export async function fetchNotifications(options?: {
  participating?: boolean;
}): Promise<GitHubNotification[]> {
  const octokit = await getOctokit();
  const participating = options?.participating ?? true;
  const config = await readConfig();

  const { data } = await octokit.activity.listNotificationsForAuthenticatedUser(
    {
      participating,
    },
  );

  const filtered = data
    .filter((n) => getGitHubOrgs().includes(n.repository.owner.login.toLowerCase()))
    .filter((n) => !isIgnoredRepo(n.repository.full_name, config.ignoredRepos))
    .filter(
      (n) => n.subject.type === "Issue" || n.subject.type === "PullRequest",
    )
    .filter((n) => RELEVANT_REASONS.has(n.reason));

  // Fetch subject state to filter to open items only
  const withState = await Promise.all(
    filtered.map(async (n) => {
      if (!n.subject.url) return null;
      let prState: 'open' | 'draft' | undefined;
      try {
        const { data: subject } = await octokit.request("GET {url}", {
          url: n.subject.url,
        });
        const s = subject as { state?: string; draft?: boolean };
        const state = s.state;
        if (state && state !== "open") return null;
        if (n.subject.type === "PullRequest") {
          prState = s.draft ? 'draft' : 'open';
        }
      } catch {
        // If we can't fetch state, include it anyway
      }
      return {
        id: n.id,
        reason: n.reason,
        title: n.subject.title,
        url: n.subject.url ?? "",
        repoFullName: n.repository.full_name,
        type: n.subject.type,
        updatedAt: n.updated_at,
        unread: n.unread,
        ...(prState !== undefined ? { prState } : {}),
      } as GitHubNotification;
    }),
  );

  return withState.filter((n): n is GitHubNotification => n !== null);
}

// --- Org Repos ---

export type OrgRepo = {
  name: string;
  fullName: string;
};

export type OrgReposPage = {
  repos: OrgRepo[];
  hasMore: boolean;
};

export async function fetchOrgRepos(opts?: {
  page?: number;
  perPage?: number;
  query?: string;
}): Promise<OrgReposPage> {
  const octokit = await getOctokit();
  const config = await readConfig();
  const page = opts?.page ?? 1;
  const perPage = opts?.perPage ?? 30;
  const query = opts?.query?.trim();

  const orgs = getGitHubOrgs();
  const orgQuery = orgSearchQuery();

  if (query || orgs.length > 1) {
    // Strip org prefix if user types "org/repo-name"
    const searchTerm = query?.includes("/") ? query.split("/").pop() : query;

    // Use search API for type-ahead
    const { data } = await octokit.search.repos({
      q: [searchTerm, orgQuery].filter(Boolean).join(" "),
      sort: "updated",
      order: "desc",
      per_page: perPage,
      page,
    });
    const repos = data.items
      .filter((r) => !isIgnoredRepo(r.full_name, config.ignoredRepos))
      .map((r) => ({ name: r.name, fullName: r.full_name }));
    return { repos, hasMore: data.total_count > page * perPage };
  }

  const { data } = await octokit.repos.listForOrg({
    org: orgs[0],
    sort: "pushed",
    direction: "desc",
    per_page: perPage,
    page,
  });
  const repos = data
    .filter((r) => !isIgnoredRepo(r.full_name, config.ignoredRepos))
    .map((r) => ({ name: r.name, fullName: r.full_name }));
  return { repos, hasMore: data.length === perPage };
}

// --- Copilot Agent Assignment ---

export type CopilotAssignResult = {
  success: boolean;
  error?: string;
};

export async function assignCopilotToIssue(opts: {
  owner: string;
  repo: string;
  issueNumber: number;
  targetRepo: string;
  model: string;
  instructions: string;
}): Promise<CopilotAssignResult> {
  const octokit = await getOctokit();
  const { data: userData } = await octokit.users.getAuthenticated();
  const user = userData.login;

  // Build custom_instructions with system-level directives prepended
  const issueRef = `${opts.owner}/${opts.repo}#${opts.issueNumber}`;
  const systemDirectives = [
    `After completing your work, comment on the original issue (${issueRef}) with a summary of the root cause and the fix you applied.`,
    `Assign the pull request you create to both yourself and @${user}.`,
  ];
  const fullInstructions = opts.instructions
    ? [...systemDirectives, "", opts.instructions].join("\n")
    : systemDirectives.join("\n");

  // Assign Copilot coding agent with agent_assignment params
  try {
    await octokit.request(
      "POST /repos/{owner}/{repo}/issues/{issue_number}/assignees",
      {
        owner: opts.owner,
        repo: opts.repo,
        issue_number: opts.issueNumber,
        assignees: [COPILOT_AGENT_LOGIN],
        agent_assignment: {
          target_repo: opts.targetRepo,
          model: opts.model || "",
          custom_instructions: fullInstructions,
        },
        headers: {
          "X-GitHub-Api-Version": "2022-11-28",
        },
      },
    );
  } catch (err) {
    const msg = (err as Error).message || "Unknown error";
    console.error(`[copilot-assign] GitHub API error: ${msg}`);
    return { success: false, error: msg };
  }

  // Assign the current user to the issue separately
  try {
    await octokit.issues.addAssignees({
      owner: opts.owner,
      repo: opts.repo,
      issue_number: opts.issueNumber,
      assignees: [user],
    });
  } catch {
    // best-effort — user may already be assigned
  }

  return { success: true };
}

// --- Daily activity ---

export type ActivityItem = {
  number: number;
  title: string;
  url: string;
  repoFullName: string;
};

export type ReviewItem = {
  number: number;
  title: string;
  url: string;
  repoFullName: string;
  state: string;
  body: string;
};

export type CommentItem = {
  number: number;
  title: string;
  url: string;
  repoFullName: string;
  targetType: "issue" | "pr";
  body: string;
};

export type CommitItem = {
  sha: string;
  shortSha: string;
  message: string;
  url: string;
  repoFullName: string;
};

export type GitHubActivity = {
  issuesOpened: ActivityItem[];
  issuesClosed: ActivityItem[];
  prsOpened: ActivityItem[];
  prsMerged: ActivityItem[];
  prsClosedUnmerged: ActivityItem[];
  reviews: ReviewItem[];
  comments: CommentItem[];
  commits: CommitItem[];
  /** True if pagination stopped due to GitHub's event-history caps before confirming we'd covered the full day for at least one org — the returned activity for that org may be incomplete. */
  truncated: boolean;
};

type GitHubEventRepo = {
  name: string;
};

type GitHubEventIssue = {
  number: number;
  title: string;
  html_url: string;
  pull_request?: unknown;
};

type GitHubEventPullRequest = {
  number: number;
  title: string;
  html_url: string;
  merged?: boolean | null;
};

type GitHubEventReview = {
  state: string;
  body?: string | null;
  html_url: string;
};

type GitHubEventComment = {
  body?: string | null;
  html_url: string;
};

type GitHubPushCommit = {
  sha: string;
  message: string;
  distinct?: boolean;
};

type GitHubBaseEvent = {
  type: string;
  created_at: string;
  repo: GitHubEventRepo;
};

type GitHubPushEvent = GitHubBaseEvent & {
  type: "PushEvent";
  payload: {
    commits?: GitHubPushCommit[];
  };
};

type GitHubIssuesEvent = GitHubBaseEvent & {
  type: "IssuesEvent";
  payload: {
    action: string;
    issue?: GitHubEventIssue;
  };
};

type GitHubPullRequestEvent = GitHubBaseEvent & {
  type: "PullRequestEvent";
  payload: {
    action: string;
    pull_request?: GitHubEventPullRequest;
  };
};

type GitHubPullRequestReviewEvent = GitHubBaseEvent & {
  type: "PullRequestReviewEvent";
  payload: {
    action: string;
    review?: GitHubEventReview;
    pull_request?: GitHubEventPullRequest;
  };
};

type GitHubIssueCommentEvent = GitHubBaseEvent & {
  type: "IssueCommentEvent";
  payload: {
    action: string;
    issue?: GitHubEventIssue;
    comment?: GitHubEventComment;
  };
};

type GitHubPullRequestReviewCommentEvent = GitHubBaseEvent & {
  type: "PullRequestReviewCommentEvent";
  payload: {
    action: string;
    pull_request?: GitHubEventPullRequest;
    comment?: GitHubEventComment;
  };
};

type GitHubOrgEvent =
  | GitHubPushEvent
  | GitHubIssuesEvent
  | GitHubPullRequestEvent
  | GitHubPullRequestReviewEvent
  | GitHubIssueCommentEvent
  | GitHubPullRequestReviewCommentEvent
  | GitHubBaseEvent;

function isPushEvent(event: GitHubOrgEvent): event is GitHubPushEvent {
  return event.type === "PushEvent";
}

function isIssuesEvent(event: GitHubOrgEvent): event is GitHubIssuesEvent {
  return event.type === "IssuesEvent";
}

function isPullRequestEvent(event: GitHubOrgEvent): event is GitHubPullRequestEvent {
  return event.type === "PullRequestEvent";
}

function isPullRequestReviewEvent(event: GitHubOrgEvent): event is GitHubPullRequestReviewEvent {
  return event.type === "PullRequestReviewEvent";
}

function isIssueCommentEvent(event: GitHubOrgEvent): event is GitHubIssueCommentEvent {
  return event.type === "IssueCommentEvent";
}

function isPullRequestReviewCommentEvent(
  event: GitHubOrgEvent,
): event is GitHubPullRequestReviewCommentEvent {
  return event.type === "PullRequestReviewCommentEvent";
}

/** UTC offset (in minutes to ADD to UTC to get local time) for `timeZone` at a given instant. */
function tzOffsetMinutes(atUtcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(
    new Date(atUtcMs),
  );
  const tzName = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT+0";
  const m = tzName.match(/GMT([+-]\d{1,2})(?::(\d{2}))?/);
  if (!m) return 0;
  const hours = parseInt(m[1], 10);
  const mins = m[2] ? parseInt(m[2], 10) : 0;
  return hours * 60 + (hours < 0 ? -mins : mins);
}

/**
 * GitHub event timestamps are always UTC, but `date` here is a calendar day in
 * America/Los_Angeles (see getTodayDate in files.ts). Compute the explicit
 * UTC instant range [startMs, endMs] for the PT calendar day so callers can
 * numerically filter events without missing late-evening local activity once
 * UTC has already rolled over to the next date.
 */
function utcBoundsForLocalDay(date: string, timeZone = "America/Los_Angeles"): {
  startMs: number;
  endMs: number;
} {
  const [y, mo, d] = date.split("-").map(Number);
  const noonUtcGuess = Date.UTC(y, mo - 1, d, 12, 0, 0);
  const offsetMin = tzOffsetMinutes(noonUtcGuess, timeZone);
  const startMs = Date.UTC(y, mo - 1, d, 0, 0, 0) - offsetMin * 60_000;
  const endMs = startMs + 24 * 60 * 60 * 1000 - 1000;
  return { startMs, endMs };
}

export type PRRef = { repoFullName: string; number: number };

/**
 * Find Copilot agent PRs worked on during `date` (PT). Candidates are every PR
 * in `knownAgentPRs` (from agent sessions, checked as-is), plus PRs involving
 * me that existed by the end of the day and were updated since its start.
 * Search candidates only count if they show a Copilot signal: Copilot authored
 * the PR, a commit is co-authored by Copilot, or the Copilot coding agent
 * worked on it. A PR is included if its timeline shows work that day: a
 * commit, a Copilot coding agent event, or an action by me. Timeline events
 * keep their original timestamps, unlike a PR's `updated_at` or an agent
 * session's dates, so this works for past days.
 */
export async function findAgentPRsActiveOn(knownAgentPRs: PRRef[], date: string): Promise<PRRef[]> {
  const octokit = await getOctokit();
  const { data: userData } = await octokit.users.getAuthenticated();
  const user = userData.login.toLowerCase();
  const { startMs, endMs } = utcBoundsForLocalDay(date);
  const toSearchDate = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
  const key = (p: PRRef) => `${p.repoFullName}#${p.number}`;

  type Candidate = PRRef & { knownAgent: boolean; copilotAuthored: boolean };
  const candidates = new Map<string, Candidate>();
  for (const p of knownAgentPRs) {
    candidates.set(key(p), { ...p, knownAgent: true, copilotAuthored: false });
  }
  for (const org of getGitHubOrgs()) {
    try {
      for (let page = 1; page <= 10; page++) {
        const res = await octokit.request("GET /search/issues", {
          q: `is:pr involves:${userData.login} org:${org} created:<=${toSearchDate(endMs)} updated:>=${toSearchDate(startMs)}`,
          per_page: 100,
          page,
          advanced_search: "true",
        });
        const data = res.data as { items: { number: number; repository_url: string; user?: { login?: string } | null }[] };
        for (const item of data.items) {
          const repoFullName = item.repository_url.split("/repos/")[1] ?? "";
          const ref = { repoFullName, number: item.number };
          if (!repoFullName || candidates.has(key(ref))) continue;
          candidates.set(key(ref), {
            ...ref,
            knownAgent: false,
            copilotAuthored: isCopilotLogin(item.user?.login ?? ""),
          });
        }
        if (data.items.length < 100) break;
      }
    } catch (e) {
      console.warn(`[github] findAgentPRsActiveOn: search failed for ${org}:`, (e as Error)?.message);
    }
  }

  type TimelineEvent = {
    event?: string;
    created_at?: string;
    submitted_at?: string;
    message?: string;
    author?: { name?: string; email?: string; date?: string };
    committer?: { date?: string };
    actor?: { login?: string } | null;
    user?: { login?: string } | null;
    performed_via_github_app?: { slug?: string } | null;
  };
  // Notifications and cross-links aren't work on the PR itself.
  const passive = new Set([
    "mentioned",
    "subscribed",
    "unsubscribed",
    "connected",
    "disconnected",
    "cross-referenced",
    "referenced",
  ]);
  const isAgentEvent = (e: TimelineEvent) => e.performed_via_github_app?.slug === "copilot-swe-agent";
  const isCopilotCommit = (e: TimelineEvent) =>
    e.event === "committed" &&
    ((e.message ?? "").split("\n").some((l) => /^co-authored-by:.*copilot/i.test(l) && !/autofix/i.test(l)) ||
      /copilot@users\.noreply\.github\.com/i.test(e.author?.email ?? "") ||
      isCopilotLogin(e.author?.name ?? ""));
  const isWork = (e: TimelineEvent): boolean => {
    const ts = Date.parse(e.created_at ?? e.submitted_at ?? e.committer?.date ?? "");
    if (Number.isNaN(ts) || ts < startMs || ts > endMs) return false;
    if (e.event === "committed" || isAgentEvent(e)) return true;
    const actor = (e.actor?.login ?? e.user?.login ?? "").toLowerCase();
    return actor === user && !passive.has(e.event ?? "");
  };

  const active: PRRef[] = [];
  const check = async (c: Candidate) => {
    const [owner, repo] = c.repoFullName.split("/");
    let worked = false;
    let agent = c.knownAgent || c.copilotAuthored;
    try {
      for (let page = 1; page <= 10 && !(worked && agent); page++) {
        const res = await octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}/timeline", {
          owner,
          repo,
          issue_number: c.number,
          per_page: 100,
          page,
        });
        const events = res.data as TimelineEvent[];
        worked ||= events.some(isWork);
        agent ||= events.some((e) => isAgentEvent(e) || isCopilotCommit(e));
        if (events.length < 100) break;
      }
    } catch (e) {
      console.warn(`[github] findAgentPRsActiveOn: timeline failed for ${key(c)}:`, (e as Error)?.message);
    }
    if (worked && agent) active.push({ repoFullName: c.repoFullName, number: c.number });
  };

  const queue = [...candidates.values()];
  await Promise.all(
    Array.from({ length: Math.min(6, queue.length) }, async () => {
      for (let c = queue.shift(); c; c = queue.shift()) await check(c);
    }),
  );
  return active;
}

export async function fetchGitHubActivity(date: string): Promise<GitHubActivity> {
  const octokit = await getOctokit();
  const config = await readConfig();
  const { data: userData } = await octokit.users.getAuthenticated();
  const user = userData.login;
  const orgs = new Set(getGitHubOrgs());
  const { startMs, endMs } = utcBoundsForLocalDay(date);
  const inConfiguredOrg = (repoFullName: string) => orgs.has(repoFullName.split("/")[0]?.toLowerCase() ?? "");
  const ignored = (repoFullName: string) =>
    isIgnoredRepo(repoFullName, config.ignoredRepos);
  const truncateBody = (text: string | null | undefined) => {
    const normalized = (text ?? "").replace(/\s+/g, " ").trim();
    return normalized.length > 150 ? `${normalized.slice(0, 150)}…` : normalized;
  };

  const PAGE_SIZE = 100;
  const PAGE_CAP = 10;

  /**
   * Paginate the authenticated user's own events (NOT the org-scoped
   * `/users/{username}/events/orgs/{org}` endpoint, which is the user's
   * *org dashboard* — i.e. a feed of OTHER members' activity in that org,
   * not events performed by this user; verified empirically, 0/100 events
   * from that endpoint had `actor.login === user` in testing). This plain
   * endpoint correctly returns only events actually performed by `user`,
   * across all repos/orgs they have activity in (including private repos,
   * since we're authenticated as that user), with full payload detail.
   *
   * Stops paginating once results fall before the requested day (events are
   * newest-first). Reports `truncated: true` if pagination stopped without
   * ever confirming we reached activity older than the target day (i.e. we
   * hit GitHub's hard ~300-event cap or our own page cap first) — the target
   * day's activity could then be incomplete, which callers should surface
   * rather than silently treating as "no activity that day".
   */
  async function paginateMyEvents(): Promise<{ events: GitHubOrgEvent[]; truncated: boolean }> {
    const collected: GitHubOrgEvent[] = [];
    let truncated = false;
    for (let page = 1; page <= PAGE_CAP; page++) {
      let events: GitHubOrgEvent[];
      try {
        const res = await octokit.request("GET /users/{username}/events", {
          username: user,
          per_page: PAGE_SIZE,
          page,
        });
        events = res.data as GitHubOrgEvent[];
      } catch (e) {
        // GitHub hard-caps this endpoint at ~300 events regardless of
        // PAGE_CAP, returning a 422 once a page's start offset exceeds that
        // ring buffer (with PAGE_SIZE=100 that's requesting page 4+). That's
        // an expected condition on a very active day, not a real failure —
        // stop and return what was already collected rather than discarding
        // it by letting the error propagate to the caller's catch block. Any
        // other error (auth, etc.), or a 422 before we've actually reached
        // that ~300-event boundary, should still propagate so the caller can
        // correctly treat this as a hard failure.
        const status = (e as { status?: number })?.status;
        const eventsAlreadyFetched = (page - 1) * PAGE_SIZE;
        if (status === 422 && eventsAlreadyFetched >= 300) {
          console.warn(`[github] fetchGitHubActivity: hit GitHub's pagination limit at page ${page}, results may be truncated`);
          truncated = true;
          break;
        }
        throw e;
      }
      let reachedBeforeStart = false;
      for (const event of events) {
        const createdAtMs = Date.parse(event.created_at);
        if (Number.isNaN(createdAtMs)) continue;
        if (createdAtMs > endMs) continue;
        if (createdAtMs < startMs) {
          reachedBeforeStart = true;
          break;
        }
        collected.push(event);
      }
      if (reachedBeforeStart) break;
      if (events.length < PAGE_SIZE) break;
      if (page === PAGE_CAP) {
        console.warn(`[github] fetchGitHubActivity: safety cap of ${PAGE_CAP} pages reached, results may be truncated`);
        truncated = true;
      }
    }
    return { events: collected, truncated };
  }

  const issuesOpened: ActivityItem[] = [];
  const issuesClosed: ActivityItem[] = [];
  const prsOpened: ActivityItem[] = [];
  const prsMerged: ActivityItem[] = [];
  const prsClosedUnmerged: ActivityItem[] = [];
  const reviews: ReviewItem[] = [];
  const comments: CommentItem[] = [];
  const commits: CommitItem[] = [];
  const seenCommitShas = new Set<string>();
  let truncated = false;

  if (orgs.size > 0) {
    const { events, truncated: fetchTruncated } = await paginateMyEvents();
    // Only surface a truncation warning when the events feed actually cut off
    // mid-day (busy recent day where we saw in-window events but hit the ~300
    // cap). When 0 in-window events were collected but the feed truncated, the
    // day is simply older than the feed reaches — the Search API supplement
    // below authoritatively covers issues/PRs for that day, so don't nag.
    truncated = fetchTruncated && events.length > 0;
    for (const event of events) {
      const repoFullName = event.repo.name;
      if (!inConfiguredOrg(repoFullName) || ignored(repoFullName)) continue;
      if (isPushEvent(event)) {
        for (const commit of event.payload.commits ?? []) {
          if (!commit.distinct || seenCommitShas.has(commit.sha)) continue;
          seenCommitShas.add(commit.sha);
          commits.push({
            sha: commit.sha,
            shortSha: commit.sha.slice(0, 7),
            message: commit.message.split("\n")[0],
            url: `https://github.com/${repoFullName}/commit/${commit.sha}`,
            repoFullName,
          });
        }
        continue;
      }

      if (isIssuesEvent(event)) {
        if (!event.payload.issue) continue;
        if (event.payload.action === "opened") {
          issuesOpened.push({
            number: event.payload.issue.number,
            title: event.payload.issue.title,
            url: event.payload.issue.html_url,
            repoFullName,
          });
        } else if (event.payload.action === "closed") {
          issuesClosed.push({
            number: event.payload.issue.number,
            title: event.payload.issue.title,
            url: event.payload.issue.html_url,
            repoFullName,
          });
        }
        continue;
      }

      if (isPullRequestEvent(event)) {
        if (!event.payload.pull_request) continue;
        const number = event.payload.pull_request.number;
        const title = event.payload.pull_request.title;
        const url = event.payload.pull_request.html_url ?? `https://github.com/${repoFullName}/pull/${number}`;
        if (event.payload.action === "opened") {
          prsOpened.push({ number, title, url, repoFullName });
        } else if (event.payload.action === "closed") {
          const item = { number, title, url, repoFullName };
          if (event.payload.pull_request.merged) {
            prsMerged.push(item);
          } else {
            prsClosedUnmerged.push(item);
          }
        }
        continue;
      }

      if (isPullRequestReviewEvent(event)) {
        if (
          event.payload.action !== "submitted" ||
          !event.payload.review ||
          !event.payload.pull_request
        ) {
          continue;
        }
        reviews.push({
          number: event.payload.pull_request.number,
          title: event.payload.pull_request.title,
          url: event.payload.review.html_url,
          repoFullName,
          state: event.payload.review.state,
          body: truncateBody(event.payload.review.body),
        });
        continue;
      }

      if (isIssueCommentEvent(event)) {
        if (
          event.payload.action !== "created" ||
          !event.payload.issue ||
          !event.payload.comment
        ) {
          continue;
        }
        comments.push({
          number: event.payload.issue.number,
          title: event.payload.issue.title,
          url: event.payload.comment.html_url,
          repoFullName,
          targetType: event.payload.issue.pull_request ? "pr" : "issue",
          body: truncateBody(event.payload.comment.body),
        });
        continue;
      }

      if (isPullRequestReviewCommentEvent(event)) {
        if (
          event.payload.action !== "created" ||
          !event.payload.pull_request ||
          !event.payload.comment
        ) {
          continue;
        }
        comments.push({
          number: event.payload.pull_request.number,
          title: event.payload.pull_request.title,
          url: event.payload.comment.html_url,
          repoFullName,
          targetType: "pr",
          body: truncateBody(event.payload.comment.body),
        });
      }
    }

    // The events feed above is a ~300-most-recent-events ring buffer, so a
    // day older than that window ages out entirely and would show "no GitHub
    // activity" on regeneration. Supplement it with the Search API, which can
    // query issues/PRs by author + org + an explicit date range for ANY past
    // day. This recovers the countable issue/PR activity (opened/merged/
    // closed) for historical days and fills any title gaps for recent ones.
    // (Reviews, comments, and commits aren't reliably reconstructable via
    // Search and remain events-only, i.e. best-effort for old days.)
    try {
      const toSearchDate = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
      const range = `${toSearchDate(startMs)}..${toSearchDate(endMs)}`;

      const runSearch = async (q: string): Promise<ActivityItem[]> => {
        const out: ActivityItem[] = [];
        for (let page = 1; page <= 5; page++) {
          // advanced_search opts into GitHub's current search backend (the
          // legacy one is deprecated). Built as a const first so the extra
          // query param isn't rejected by an excess-property check.
          const params = { q, per_page: 100, page, advanced_search: "true" };
          const res = await octokit.request("GET /search/issues", params);
          const data = res.data as {
            total_count: number;
            items: { number: number; title: string; html_url: string; repository_url: string }[];
          };
          for (const item of data.items) {
            const repoFullName = item.repository_url.split("/repos/")[1] ?? "";
            if (!repoFullName || !inConfiguredOrg(repoFullName) || ignored(repoFullName)) continue;
            out.push({ number: item.number, title: item.title, url: item.html_url, repoFullName });
          }
          if (out.length >= data.total_count || data.items.length < 100) break;
        }
        return out;
      };

      const mergeByUrl = (target: ActivityItem[], additions: ActivityItem[]) => {
        const seen = new Set(target.map((i) => i.url));
        for (const a of additions) {
          if (seen.has(a.url)) continue;
          seen.add(a.url);
          target.push(a);
        }
      };

      for (const org of orgs) {
        const [
          searchPrsOpened,
          searchPrsMerged,
          searchPrsClosedUnmerged,
          searchIssuesOpened,
          searchIssuesClosed,
        ] = await Promise.all([
          runSearch(`is:pr author:${user} org:${org} created:${range}`),
          runSearch(`is:pr author:${user} org:${org} merged:${range}`),
          runSearch(`is:pr author:${user} org:${org} closed:${range} is:unmerged`),
          runSearch(`is:issue author:${user} org:${org} created:${range}`),
          runSearch(`is:issue author:${user} org:${org} closed:${range}`),
        ]);
        mergeByUrl(prsOpened, searchPrsOpened);
        mergeByUrl(prsMerged, searchPrsMerged);
        mergeByUrl(prsClosedUnmerged, searchPrsClosedUnmerged);
        mergeByUrl(issuesOpened, searchIssuesOpened);
        mergeByUrl(issuesClosed, searchIssuesClosed);
      }
    } catch (e) {
      // Search is a best-effort supplement — if it fails (rate limit, etc.),
      // fall back to whatever the events feed provided rather than failing the
      // whole daily-activity generation.
      console.warn(`[github] fetchGitHubActivity: Search API supplement failed, using events only:`, (e as Error)?.message);
    }
  }

  // GitHub's events API occasionally omits `title` on the embedded issue/PR
  // object (seen for some Copilot-agent-authored PRs and large monorepo PRs),
  // returning `null`/`undefined` — or, defensively, a stringified "undefined"/
  // "null" from an upstream serialization — which would otherwise render as a
  // literal "undefined"/"null" in the activity log. Patch any such items by
  // fetching the real title directly, since fetchLinkInfo already exists for
  // exactly this purpose.
  const isUnusableTitle = (t: unknown): boolean => {
    if (typeof t !== "string") return true;
    const trimmed = t.trim();
    return trimmed === "" || trimmed === "undefined" || trimmed === "null";
  };
  const allItems: { title: string; url: string; set: (title: string) => void }[] = [];
  for (const arr of [issuesOpened, issuesClosed, prsOpened, prsMerged, prsClosedUnmerged, reviews, comments]) {
    for (const item of arr) {
      allItems.push({ title: item.title, url: item.url, set: (t) => { item.title = t; } });
    }
  }
  const broken = allItems.filter((i) => isUnusableTitle(i.title));
  if (broken.length > 0) {
    const uniqueUrls = Array.from(new Set(broken.map((i) => i.url)));
    const infos = await Promise.all(uniqueUrls.map((u) => fetchLinkInfo(u)));
    const titleByUrl = new Map<string, string>();
    infos.forEach((info, i) => {
      if (info && !isUnusableTitle(info.title)) titleByUrl.set(uniqueUrls[i], info.title);
    });
    for (const item of broken) {
      item.set(titleByUrl.get(item.url) ?? "(untitled)");
    }
  }

  console.log(
    `[github] fetchGitHubActivity ${date}: ${issuesOpened.length} issues opened, ${issuesClosed.length} issues closed, ${prsOpened.length} PRs opened, ${prsMerged.length} PRs merged, ${prsClosedUnmerged.length} PRs closed, ${reviews.length} reviews, ${comments.length} comments, ${commits.length} commits`,
  );
  return {
    issuesOpened,
    issuesClosed,
    prsOpened,
    prsMerged,
    prsClosedUnmerged,
    reviews,
    comments,
    commits,
    truncated,
  };
}
