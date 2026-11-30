import { NextRequest, NextResponse } from "next/server";
import { getOctokit } from "@/lib/github";
import { getGitHubOrgs } from "@/lib/constants";

type CachedMember = {
  login: string;
  avatarUrl: string;
};

type OrgCache = {
  members: CachedMember[];
  fetchedAt: number;
  loading: Promise<CachedMember[]> | null;
};

const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const cache = new Map<string, OrgCache>();

async function loadAllMembers(org: string): Promise<CachedMember[]> {
  const octokit = await getOctokit();
  const members: CachedMember[] = [];
  for (let page = 1; ; page++) {
    const { data } = await octokit.orgs.listMembers({ org, per_page: 100, page });
    for (const m of data) {
      members.push({ login: m.login, avatarUrl: m.avatar_url });
    }
    if (data.length < 100) break;
  }
  return members;
}

function getOrgCache(org: string): OrgCache {
  let entry = cache.get(org);
  if (!entry) {
    entry = { members: [], fetchedAt: 0, loading: null };
    cache.set(org, entry);
  }
  return entry;
}

function ensureFresh(org: string): Promise<CachedMember[]> {
  const entry = getOrgCache(org);
  if (entry.loading) return entry.loading;
  if (entry.fetchedAt && Date.now() - entry.fetchedAt < CACHE_TTL_MS) return Promise.resolve(entry.members);

  entry.loading = loadAllMembers(org)
    .then((members) => {
      entry.members = members;
      entry.fetchedAt = Date.now();
      return members;
    })
    .finally(() => { entry.loading = null; });
  return entry.loading;
}

export async function GET(request: NextRequest) {
  const query = (request.nextUrl.searchParams.get("q") ?? "").trim().toLowerCase();
  const orgs = getGitHubOrgs(request.nextUrl.searchParams.get("org") ?? undefined);
  const preload = request.nextUrl.searchParams.has("preload");

  if (orgs.length === 0) {
    return NextResponse.json({ error: "No org configured" }, { status: 400 });
  }

  // Preload: kick off fetch and return immediately
  if (preload) {
    void Promise.all(orgs.map(ensureFresh)).catch((error) => console.error("[org-members] Preload failed:", error));
    const entries = orgs.map(getOrgCache);
    const status = entries.every((entry) => entry.fetchedAt > 0) ? "ready" : "loading";
    return NextResponse.json({ status, count: entries.reduce((sum, entry) => sum + entry.members.length, 0) });
  }

  try {
    const groups = await Promise.all(orgs.map(async (org) => {
      const entry = getOrgCache(org);
      if (!entry.fetchedAt) {
        await ensureFresh(org);
      } else {
        void ensureFresh(org).catch((error) => console.error(`[org-members] Refresh failed for ${org}:`, error));
      }
      return entry.members;
    }));

    if (!query) return NextResponse.json({ members: [] });
    const members = new Map(groups.flat().map((member) => [member.login.toLowerCase(), member]));
    const filtered = [...members.values()]
      .filter((m) => m.login.toLowerCase().includes(query))
      .slice(0, 20)
      .map((m) => ({
        login: m.login,
        avatarUrl: m.avatarUrl,
        profileUrl: `https://github.com/${m.login}`,
      }));

    return NextResponse.json({ members: filtered });
  } catch (error) {
    console.error("[org-members] Failed to load members:", error);
    return NextResponse.json({ error: "Failed to load organization members" }, { status: 500 });
  }
}
