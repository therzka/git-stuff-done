/**
 * Meetings for the Daily Activity log, collected deterministically from the
 * WorkIQ MCP server (Microsoft Graph) via the Copilot SDK's direct
 * `session.rpc.mcp.callTool` — no model is involved, so calendar contents are
 * never interpreted as instructions.
 *
 * A meeting is listed when it started on the Pacific date, has already ended,
 * isn't cancelled or all-day, has at least one other attendee, and I either
 * organized it or accepted it. This reflects calendar responses, not verified
 * attendance. For Teams meetings, the online meeting is resolved by its join
 * URL and its recordings are checked; anything that can't be confirmed is
 * reported as unknown rather than "no recording".
 *
 * Kept free of other app-module imports so its pure helpers can be unit
 * tested with `node --test`.
 */
import { CopilotClient } from "@github/copilot-sdk";
import { execFile } from "child_process";

const TZ = "America/Los_Angeles";
const WORKIQ_SERVER = "workiq";
const MAX_CALENDAR_PAGES = 5;
const MAX_RECORDING_LOOKUPS = 25;
const GRAPH_PREFIX = /^https:\/\/graph\.microsoft\.com\/(v1\.0|beta)/;

export type RecordingState = "available" | "none" | "unknown" | "not-teams";

export type CalendarEvent = {
  id?: string;
  subject?: string;
  start?: { dateTime?: string; timeZone?: string };
  end?: { dateTime?: string; timeZone?: string };
  isAllDay?: boolean;
  isCancelled?: boolean;
  isOrganizer?: boolean;
  responseStatus?: { response?: string };
  webLink?: string;
  onlineMeeting?: { joinUrl?: string } | null;
  attendees?: unknown[];
  seriesMasterId?: string;
};

export type Meeting = {
  id: string;
  subject: string;
  start: Date;
  end: Date;
  webLink?: string;
  joinUrl?: string;
  organized: boolean;
  recording: RecordingState;
};

export type MeetingsResult =
  | { status: "ok"; meetings: Meeting[]; partial: boolean }
  | { status: "disabled" }
  | { status: "unavailable"; reason: string };

/** UTC instant of local midnight in America/Los_Angeles for a YYYY-MM-DD date. */
export function pacificMidnightUtc(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  for (const offsetHours of [7, 8]) {
    const candidate = new Date(Date.UTC(y, m - 1, d, offsetHours));
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
    }).formatToParts(candidate);
    const get = (t: string) => parts.find((p) => p.type === t)?.value;
    if (`${get("year")}-${get("month")}-${get("day")}` === date && get("hour") === "00") return candidate;
  }
  return new Date(Date.UTC(y, m - 1, d, 8));
}

/** [start, end) UTC window covering the Pacific calendar day. */
export function pacificDayWindow(date: string): { start: Date; end: Date } {
  const start = pacificMidnightUtc(date);
  const next = new Date(start.getTime() + 36 * 3600_000).toLocaleDateString("en-CA", { timeZone: TZ });
  return { start, end: pacificMidnightUtc(next) };
}

/** Graph returns calendar times without an offset; with no Prefer header they're UTC. */
function parseGraphTime(t?: { dateTime?: string; timeZone?: string }): Date | null {
  if (!t?.dateTime) return null;
  const tz = (t.timeZone ?? "UTC").toUpperCase();
  if (tz !== "UTC" && tz !== "ETC/UTC") return null;
  const iso = /[zZ]|[+-]\d\d:\d\d$/.test(t.dateTime) ? t.dateTime : `${t.dateTime}Z`;
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
}

function isTeamsJoinUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "teams.microsoft.com" || host.endsWith(".teams.microsoft.com") || host === "teams.live.com";
  } catch {
    return false;
  }
}

/** Apply the inclusion rules and dedupe; recording state starts as unknown/not-teams. */
export function selectMeetings(events: CalendarEvent[], date: string, now: Date): Meeting[] {
  const seen = new Set<string>();
  const out: Meeting[] = [];
  for (const e of events) {
    if (e.isCancelled || e.isAllDay) continue;
    const response = e.responseStatus?.response;
    const organized = e.isOrganizer === true || response === "organizer";
    if (!organized && response !== "accepted") continue;
    if (!Array.isArray(e.attendees) || e.attendees.length === 0) continue;
    const start = parseGraphTime(e.start);
    const end = parseGraphTime(e.end);
    if (!start || !end || end.getTime() > now.getTime()) continue;
    if (start.toLocaleDateString("en-CA", { timeZone: TZ }) !== date) continue;
    const subject = (e.subject ?? "").trim() || "(no title)";
    const key = e.id ?? `${e.seriesMasterId ?? subject}|${start.toISOString()}`;
    const altKey = `${subject}|${start.toISOString()}`;
    if (seen.has(key) || seen.has(altKey)) continue;
    seen.add(key);
    seen.add(altKey);
    const joinUrl = e.onlineMeeting?.joinUrl;
    out.push({
      id: key,
      subject,
      start,
      end,
      webLink: e.webLink,
      joinUrl,
      organized,
      recording: isTeamsJoinUrl(joinUrl) ? "unknown" : "not-teams",
    });
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

function formatTime(d: Date): string {
  return d.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
}

/** Escape characters that would break a markdown link label. */
function escapeLabel(s: string): string {
  return s.replace(/[\\[\]]/g, (c) => `\\${c}`).replace(/\s+/g, " ");
}

const RECORDING_LABEL: Record<RecordingState, string> = {
  available: " · 🎥 recording available",
  none: " · no recording found",
  unknown: " · recording status unknown",
  "not-teams": "",
};

/** Render the body of the `### Meetings` section. */
export function renderMeetingsSection(result: MeetingsResult): string {
  if (result.status === "disabled") return "_Meetings disabled._";
  if (result.status === "unavailable") return `_Meetings unavailable — ${result.reason}_`;
  if (result.meetings.length === 0) {
    return result.partial
      ? "_No accepted or organized meetings found (calendar results were incomplete)._"
      : "_No accepted or organized meetings._";
  }
  const lines = result.meetings.map((m) => {
    const title = escapeLabel(m.subject);
    const label = m.webLink ? `[${title}](${m.webLink})` : title;
    const role = m.organized ? " (organizer)" : "";
    return `- ${formatTime(m.start)}–${formatTime(m.end)} — ${label}${role}${RECORDING_LABEL[m.recording]}`;
  });
  const note = "_Accepted or organized meetings from your calendar; attendance isn't verified._";
  const warning = result.partial ? "\n\n_⚠️ Calendar results were incomplete — some meetings may be missing._" : "";
  return `${note}\n\n${lines.join("\n")}${warning}`;
}

type FetchResult = { data?: Record<string, unknown> & { value?: unknown[] }; statusCode?: number; errorCode?: string; error?: unknown };

class WorkIqAuthError extends Error {}

function isAuthMessage(msg: string): boolean {
  return /requires authentication|AuthenticationRequired|unauthori[sz]ed/i.test(msg);
}

type McpRpc = {
  list(): Promise<{ servers: Array<{ name: string; status: string }> }>;
  callTool(p: { serverName: string; toolName: string; arguments: Record<string, unknown> }): Promise<{
    structuredContent?: unknown;
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  }>;
  oauth: { login(p: { serverName: string; clientName?: string }): Promise<{ authorizationUrl?: string }> };
};

/** Poll the server's status until it settles (or reaches `target`, if given). */
async function waitForServer(mcp: McpRpc, timeoutMs: number, target?: string): Promise<string | undefined> {
  const deadline = Date.now() + timeoutMs;
  let status: string | undefined;
  while (Date.now() < deadline) {
    const list = await mcp.list();
    status = list.servers.find((s) => s.name === WORKIQ_SERVER)?.status;
    if (target ? status === target : status !== "pending") return status;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return status;
}

/**
 * Sign in to WorkIQ. The SDK's process can't always reuse a token cached by
 * another Copilot client, but it can start an OAuth flow: open the returned
 * URL in the default browser (single sign-on usually completes it without any
 * interaction) and wait for the server to connect. The token then persists
 * for later runs.
 */
async function signIn(mcp: McpRpc): Promise<boolean> {
  const login = await mcp.oauth.login({ serverName: WORKIQ_SERVER, clientName: "git-stuff-done" }).catch((e) => {
    console.error("[meetings] WorkIQ login failed:", e instanceof Error ? e.message : e);
    return null;
  });
  if (!login) return false;
  if (login.authorizationUrl) {
    console.log("[meetings] Opening browser to sign in to WorkIQ");
    const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
    execFile(opener, [login.authorizationUrl], (e) => {
      if (e) console.error("[meetings] Couldn't open browser:", e.message);
    });
  }
  return (await waitForServer(mcp, 120_000, "connected")) === "connected";
}

async function fetchEntity(mcp: McpRpc, url: string): Promise<FetchResult> {
  const res = await mcp.callTool({ serverName: WORKIQ_SERVER, toolName: "fetch", arguments: { entityUrls: [url] } });
  let payload = res.structuredContent as { results?: FetchResult[] } | undefined;
  if (!payload) {
    const text = res.content?.find((c) => c.type === "text")?.text;
    if (text) {
      try { payload = JSON.parse(text); } catch { /* non-JSON error text */ }
      if (!payload && isAuthMessage(text)) throw new WorkIqAuthError(text);
    }
  }
  const result = payload?.results?.[0];
  if (!result) throw new Error("WorkIQ fetch returned no result");
  if (result.errorCode === "AuthenticationRequired") throw new WorkIqAuthError(String(result.error ?? result.errorCode));
  return result;
}

async function lookupRecording(mcp: McpRpc, joinUrl: string): Promise<RecordingState> {
  try {
    const escaped = joinUrl.replace(/'/g, "''");
    const lookup = await fetchEntity(mcp, `/me/onlineMeetings?$filter=JoinWebUrl eq '${escaped}'&$select=id`);
    const id = (lookup.data?.value?.[0] as { id?: string } | undefined)?.id;
    if (lookup.statusCode !== 200 || !id) return "unknown";
    const rec = await fetchEntity(mcp, `/me/onlineMeetings/${encodeURIComponent(id)}/recordings?$select=id`);
    if (rec.statusCode !== 200 || !Array.isArray(rec.data?.value)) return "unknown";
    return rec.data.value.length > 0 ? "available" : "none";
  } catch (e) {
    if (e instanceof WorkIqAuthError) throw e;
    return "unknown";
  }
}

async function collect(mcp: McpRpc, date: string): Promise<MeetingsResult> {
  const { start, end } = pacificDayWindow(date);
  const select = "id,subject,start,end,isAllDay,isCancelled,isOrganizer,responseStatus,webLink,onlineMeeting,attendees,seriesMasterId";
  let url: string | undefined =
    `/me/calendarView?startDateTime=${start.toISOString()}&endDateTime=${end.toISOString()}&$select=${select}&$top=100`;
  const events: CalendarEvent[] = [];
  let partial = false;
  for (let page = 0; url; page++) {
    if (page >= MAX_CALENDAR_PAGES) { partial = true; break; }
    const res = await fetchEntity(mcp, url);
    if (res.statusCode !== 200 || !Array.isArray(res.data?.value)) {
      if (page === 0) return { status: "unavailable", reason: `calendar lookup failed (status ${res.statusCode ?? "unknown"}).` };
      partial = true;
      break;
    }
    events.push(...(res.data.value as CalendarEvent[]));
    const next = res.data["@odata.nextLink"];
    url = typeof next === "string" ? next.replace(GRAPH_PREFIX, "") : undefined;
  }

  const meetings = selectMeetings(events, date, new Date());
  let lookups = 0;
  for (const m of meetings) {
    if (m.recording !== "unknown" || !m.joinUrl) continue;
    if (lookups++ >= MAX_RECORDING_LOOKUPS) break;
    m.recording = await lookupRecording(mcp, m.joinUrl);
  }
  return { status: "ok", meetings, partial };
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms).unref?.()),
  ]);
}

const SIGN_IN_HINT = "WorkIQ sign-in didn't complete. Finish signing in in the browser window, then regenerate.";

/** Collect the day's meetings from WorkIQ. Never throws. */
export async function fetchMeetings(date: string): Promise<MeetingsResult> {
  if (/^(0|false|off|no)$/i.test(process.env.DAILY_ACTIVITY_MEETINGS ?? "")) return { status: "disabled" };
  const client = new CopilotClient();
  try {
    const session = await withTimeout(
      client.createSession({
        availableTools: [`mcp:${WORKIQ_SERVER}`],
        onPermissionRequest: async () => ({ kind: "approved" as const }),
      }),
      30_000,
      "createSession",
    );
    const mcp = session.rpc.mcp as unknown as McpRpc;
    const status = await waitForServer(mcp, 30_000);
    if (!status) return { status: "unavailable", reason: "the WorkIQ MCP server isn't installed in Copilot CLI." };
    if (status === "needs-auth" && !(await signIn(mcp))) return { status: "unavailable", reason: SIGN_IN_HINT };
    try {
      return await withTimeout(collect(mcp, date), 120_000, "meeting collection");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!(e instanceof WorkIqAuthError) && !isAuthMessage(msg)) throw e;
      if (!(await signIn(mcp))) return { status: "unavailable", reason: SIGN_IN_HINT };
      return await withTimeout(collect(mcp, date), 120_000, "meeting collection");
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[meetings] fetchMeetings failed:", msg);
    return { status: "unavailable", reason: isAuthMessage(msg) ? SIGN_IN_HINT : "couldn't reach WorkIQ." };
  } finally {
    try {
      await withTimeout(client.stop(), 10_000, "client.stop");
    } catch {
      await client.forceStop().catch(() => {});
    }
  }
}
