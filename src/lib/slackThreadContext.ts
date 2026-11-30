/**
 * Support for enriching a matched Slack message with its real surrounding
 * conversation (full thread, or a small before/after window for standalone
 * messages), so the Daily Activity Slack summarizer sees more than just the
 * one isolated line I sent. See docs/superpowers/specs/2026-07-07-slack-thread-context-design.md
 * for the full design.
 */
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

/**
 * Normalize Slack mrkdwn link syntax to a bare URL. Slack's raw message
 * `text` field renders links as `<url|label>` (link with a display label)
 * or `<url>` (bare autolink) rather than a plain URL — the `<url|label>`
 * form is NOT handled correctly by the app's existing linkification helpers
 * (`applyLinkification` in src/lib/copilot.ts only understands bare URLs and
 * label-less `<url>` autolinks), so any Slack text captured anywhere in this
 * app must be run through this first, before it reaches the model or any
 * linkify step.
 */
export function cleanSlackText(raw: string): string {
  return raw
    .replace(/<([^<>|]+)\|[^<>]*>/g, "$1") // <url|label> -> url
    .replace(/<([^<>]+)>/g, "$1"); // <url> -> url
}

/** One line in an enriched thread/context transcript, in chronological order. */
export type ContextLine = { author: string; text: string; ts: string; isMe: boolean };

/** Result of resolving context for one matched message. */
export type MessageContextResult = {
  /** The authoritative thread root `ts` (or the message's own `ts` if standalone). Used for dedup. */
  threadRootTs: string;
  /** True the first time this `threadRootTs` is resolved during this run; false for later messages found to share it (caller should skip re-rendering them — they're already represented in the first result's `lines`). */
  isNewGroup: boolean;
  /** Chronological transcript: the full thread (capped) or a small window around a standalone message. */
  lines: ContextLine[];
};

/** Per-run state: dedup cache, name-resolution cache, and the shared enrichment call budget. Create one via `createEnrichmentContext()` per `fetchMentionsSummary` run. */
export type EnrichmentContext = {
  /** Maps every `channel:ts` seen so far to the thread root `ts` it belongs to. */
  resolvedTs: Map<string, string>;
  /** Maps a `channel:rootTs` to its already-fetched transcript, so repeat matches in the same thread skip re-fetching. */
  resolvedGroups: Map<string, ContextLine[]>;
  /** Slack user ID -> resolved display name (or the ID itself if lookup failed). */
  names: Map<string, string>;
  /** Remaining enrichment API calls allowed this run (detection + thread-fetch + history-fetch combined; name-resolution calls don't count against this). */
  budget: number;
};

const MAX_ENRICHMENT_CALLS = 150;
const MAX_THREAD_MESSAGES = 40;
const MAX_REPLY_PAGES = 5;

/** Message timestamps are only unique within a channel, so every cache key is channel-scoped. */
function key(channelId: string, ts: string): string {
  return `${channelId}:${ts}`;
}

/**
 * Choose which messages of a long thread to keep, in chronological order,
 * with `{ omitted }` markers where messages were skipped. Always keeps the
 * root, every message `mustKeep` selects (my own lines and the matched
 * message — these are never dropped even if that exceeds `max`), and the
 * message just before each of them for context; then fills the remaining
 * room with the most recent replies.
 */
export function selectThreadMessages<T>(
  sorted: T[],
  mustKeep: (m: T) => boolean,
  max: number,
): Array<T | { omitted: number }> {
  if (sorted.length <= max) return [...sorted];
  const keep = new Set<number>([0]);
  sorted.forEach((m, i) => {
    if (mustKeep(m)) keep.add(i);
  });
  for (const i of [...keep]) {
    if (keep.size >= max) break;
    if (i > 0) keep.add(i - 1);
  }
  for (let i = sorted.length - 1; i >= 0 && keep.size < max; i--) keep.add(i);
  const out: Array<T | { omitted: number }> = [];
  let gap = 0;
  sorted.forEach((m, i) => {
    if (keep.has(i)) {
      if (gap > 0) out.push({ omitted: gap });
      gap = 0;
      out.push(m);
    } else {
      gap++;
    }
  });
  if (gap > 0) out.push({ omitted: gap });
  return out;
}

/** Create a fresh per-run enrichment context (call once per `fetchMentionsSummary` invocation). */
export function createEnrichmentContext(): EnrichmentContext {
  return {
    resolvedTs: new Map(),
    resolvedGroups: new Map(),
    names: new Map(),
    budget: MAX_ENRICHMENT_CALLS,
  };
}

/** Resolve a Slack user ID to a display name via `users.info`, cached per run. Falls back to the raw ID on any failure (name resolution failures shouldn't drop the transcript line, just show a less-friendly label). */
async function resolveUserName(ctx: EnrichmentContext, userId: string, team: string): Promise<string> {
  const cached = ctx.names.get(userId);
  if (cached) return cached;
  try {
    const { stdout } = await execFileAsync(
      "gh",
      ["slack", "api", "get", "users.info", "-t", team, "-f", `user=${userId}`],
      { env: { ...process.env, NO_COLOR: "1" }, maxBuffer: 1024 * 1024 },
    );
    const data = JSON.parse(stdout) as { ok?: boolean; user?: { real_name?: string; name?: string } };
    const name = data.ok ? data.user?.real_name || data.user?.name || userId : userId;
    ctx.names.set(userId, name);
    return name;
  } catch (e) {
    console.error("[slackThreadContext] resolveUserName failed:", e instanceof Error ? e.message : e);
    ctx.names.set(userId, userId);
    return userId;
  }
}

type RawSlackMessage = { user?: string; text?: string; ts?: string; thread_ts?: string };

/**
 * Call `conversations.replies` for one channel/ts pair, following cursors for
 * long threads (up to `MAX_REPLY_PAGES`). Returns the raw `messages` array, or
 * `null` if the first page fails or the enrichment budget is exhausted. Each
 * page consumes one unit of `ctx.budget`; a later page failing just returns
 * what was already read.
 */
async function callConversationsReplies(
  ctx: EnrichmentContext,
  team: string,
  channelId: string,
  ts: string,
): Promise<RawSlackMessage[] | null> {
  const all: RawSlackMessage[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_REPLY_PAGES; page++) {
    if (ctx.budget <= 0) return page === 0 ? null : all;
    ctx.budget--;
    try {
      const args = [
        "slack", "api", "get", "conversations.replies", "-t", team,
        "-f", `channel=${channelId}`, "-f", `ts=${ts}`, "-f", "limit=200",
      ];
      if (cursor) args.push("-f", `cursor=${cursor}`);
      const { stdout } = await execFileAsync("gh", args, {
        env: { ...process.env, NO_COLOR: "1" },
        maxBuffer: 10 * 1024 * 1024,
      });
      const data = JSON.parse(stdout) as {
        ok?: boolean;
        messages?: RawSlackMessage[];
        has_more?: boolean;
        response_metadata?: { next_cursor?: string };
      };
      if (!data.ok || !data.messages) return page === 0 ? null : all;
      all.push(...data.messages);
      cursor = data.response_metadata?.next_cursor || undefined;
      if (!data.has_more || !cursor) break;
    } catch (e) {
      console.error("[slackThreadContext] conversations.replies failed:", e instanceof Error ? e.message : e);
      return page === 0 ? null : all;
    }
  }
  // Every page repeats the root message; drop duplicates.
  const seen = new Set<string>();
  return all.filter((m) => (m.ts ? !seen.has(m.ts) && !!seen.add(m.ts) : true));
}

/** Call `conversations.history` for one channel, bounded before (`latest`) or after (`oldest`) a given `ts`. Returns the raw `messages` array, or `null` on failure or if the budget is exhausted. Consumes one unit of `ctx.budget`. */
async function callConversationsHistory(
  ctx: EnrichmentContext,
  team: string,
  channelId: string,
  bound: { latest: string } | { oldest: string },
  limit: number,
): Promise<RawSlackMessage[] | null> {
  if (ctx.budget <= 0) return null;
  ctx.budget--;
  try {
    const boundField = "latest" in bound ? `latest=${bound.latest}` : `oldest=${bound.oldest}`;
    const { stdout } = await execFileAsync(
      "gh",
      [
        "slack", "api", "get", "conversations.history", "-t", team,
        "-f", `channel=${channelId}`, "-f", boundField, "-f", `limit=${limit}`, "-f", "inclusive=false",
      ],
      { env: { ...process.env, NO_COLOR: "1" }, maxBuffer: 5 * 1024 * 1024 },
    );
    const data = JSON.parse(stdout) as { ok?: boolean; messages?: RawSlackMessage[] };
    if (!data.ok || !data.messages) return null;
    return data.messages;
  } catch (e) {
    console.error("[slackThreadContext] conversations.history failed:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Convert raw Slack messages (any order) into chronological, name-resolved, cleaned `ContextLine`s. */
async function toContextLines(
  ctx: EnrichmentContext,
  raw: RawSlackMessage[],
  team: string,
  myUserId: string,
): Promise<ContextLine[]> {
  const sorted = [...raw].sort((a, b) => parseFloat(a.ts ?? "0") - parseFloat(b.ts ?? "0"));
  const lines: ContextLine[] = [];
  for (const m of sorted) {
    if (!m.ts || !m.user) continue;
    const isMe = m.user === myUserId;
    const author = isMe ? "You" : await resolveUserName(ctx, m.user, team);
    lines.push({ author, text: cleanSlackText(m.text ?? ""), ts: m.ts, isMe });
  }
  return lines;
}

/**
 * Cap a resolved thread to `MAX_THREAD_MESSAGES` without ever dropping my own
 * messages or the matched one (see `selectThreadMessages`), resolve names, and
 * populate the dedup cache for every message it contains so later matches in
 * the same thread are skipped.
 */
async function finalizeThread(
  ctx: EnrichmentContext,
  raw: RawSlackMessage[],
  channelId: string,
  rootTs: string,
  matchedTs: string,
  team: string,
  myUserId: string,
): Promise<MessageContextResult> {
  const sorted = [...raw].sort((a, b) => parseFloat(a.ts ?? "0") - parseFloat(b.ts ?? "0"));
  const selected = selectThreadMessages(
    sorted,
    (m) => m.user === myUserId || m.ts === matchedTs,
    MAX_THREAD_MESSAGES,
  );
  const lines: ContextLine[] = [];
  for (const item of selected) {
    if ("omitted" in item) {
      lines.push({ author: "", text: `…(${item.omitted} replies omitted)…`, ts: "", isMe: false });
    } else {
      lines.push(...(await toContextLines(ctx, [item], team, myUserId)));
    }
  }
  for (const m of sorted) {
    if (m.ts) ctx.resolvedTs.set(key(channelId, m.ts), rootTs);
  }
  ctx.resolvedGroups.set(key(channelId, rootTs), lines);
  return { threadRootTs: rootTs, isNewGroup: true, lines };
}

/**
 * Resolve context (the full thread, or a small before/after window) for one
 * matched message.
 *
 * Returns `null` if enrichment couldn't be attempted (API failure or the
 * per-run call budget is exhausted) — the caller should fall back to
 * rendering today's plain single-line fact for just this message.
 *
 * Returns `{ isNewGroup: false, ... }` if this message's thread was already
 * fully resolved by an earlier call in this run (e.g. two of my own
 * messages landed in the same thread) — the caller should skip rendering a
 * duplicate bullet for it, since it's already represented in the earlier
 * result's `lines`.
 */
export async function getMessageContext(
  ctx: EnrichmentContext,
  team: string,
  channelId: string,
  ts: string,
  myUserId: string,
): Promise<MessageContextResult | null> {
  const knownRoot = ctx.resolvedTs.get(key(channelId, ts));
  if (knownRoot) {
    return { threadRootTs: knownRoot, isNewGroup: false, lines: ctx.resolvedGroups.get(key(channelId, knownRoot)) ?? [] };
  }

  const detected = await callConversationsReplies(ctx, team, channelId, ts);
  if (detected === null) return null;

  if (detected.length > 1 || (detected[0]?.ts === ts && detected[0]?.thread_ts === ts)) {
    // `ts` was itself the thread root — this response IS the full thread already.
    return finalizeThread(ctx, detected, channelId, ts, ts, team, myUserId);
  }

  const single = detected[0];
  const threadTs = single?.thread_ts;
  if (!threadTs || threadTs === ts) {
    // Standalone message (not part of any thread): fetch a small window of
    // surrounding channel history for context instead.
    const [before, after] = await Promise.all([
      callConversationsHistory(ctx, team, channelId, { latest: ts }, 3),
      callConversationsHistory(ctx, team, channelId, { oldest: ts }, 3),
    ]);
    if (before === null || after === null) return null;
    const raw = [...before, ...(single ? [single] : []), ...after];
    const lines = await toContextLines(ctx, raw, team, myUserId);
    ctx.resolvedTs.set(key(channelId, ts), ts);
    ctx.resolvedGroups.set(key(channelId, ts), lines);
    return { threadRootTs: ts, isNewGroup: true, lines };
  }

  // A reply to a real thread whose root wasn't returned directly — fetch the
  // whole thread from its actual root.
  const full = await callConversationsReplies(ctx, team, channelId, threadTs);
  if (full === null) return null;
  return finalizeThread(ctx, full, channelId, threadTs, ts, team, myUserId);
}
