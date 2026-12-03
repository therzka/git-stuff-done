import { CopilotClient, type SessionEvent } from "@github/copilot-sdk";
import { pacificDayWindow } from "./meetings";

type Artifact = { kind: "Noodle" | "Gist"; action: "Created" | "Edited"; title: string; url: string };
type Mutation = Pick<Artifact, "kind" | "action">;
type ArtifactMetadata = Omit<Artifact, "action">;
type HistoryCall = { mutation?: Mutation; documentId?: string; readUrl?: string };
export type ArtifactsResult =
  | { status: "ok"; artifacts: Artifact[]; partial: boolean }
  | { status: "unavailable" };
type ToolStart = Extract<SessionEvent, { type: "tool.execution_start" }>["data"];
type ToolResult = Extract<SessionEvent, { type: "tool.execution_complete" }>["data"]["result"];

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function mutationKind(start: ToolStart): Mutation | undefined {
  if (start.readOnly) return;
  const tool = start.mcpToolName ?? start.toolName.split(".").at(-1)!;
  const noodle = tool.match(/(?:^|[-_])noodle_(create|edit|update|replace)_[a-z_]+$/);
  if (noodle) return { kind: "Noodle", action: noodle[1] === "create" ? "Created" : "Edited" };
  if (tool !== "invoke_canvas_action") return;
  const action = record(start.arguments)?.actionName;
  if (action === "create_gist" || action === "update_gist") {
    return { kind: "Gist", action: action === "create_gist" ? "Created" : "Edited" };
  }
}

function historyCall(start: ToolStart): HistoryCall {
  const mutation = mutationKind(start);
  const args = record(start.arguments);
  const tool = start.mcpToolName ?? start.toolName;
  const documentId = mutation?.kind === "Noodle" && typeof args?.document_id === "string"
    ? args.document_id : undefined;
  let readUrl: string | undefined;
  if (/(?:^|[-_.])noodle_(?:get|list)_[a-z_]+$/.test(tool) &&
      typeof args?.url === "string" && isArtifactUrl(args.url, "Noodle")) {
    if (new URL(args.url).hostname === "noodles.github.com") readUrl = args.url;
  }
  return { mutation, documentId, readUrl };
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    // Plain-text confirmations cannot establish artifact metadata.
    return undefined;
  }
}

/**
 * Inspect result envelopes only, never document bodies, prompts, or gist file
 * contents. Unknown result formats remain incomplete rather than guessed links.
 */
function resultMetadata(result: ToolResult, kind: Artifact["kind"]): {
  artifacts: ArtifactMetadata[]; documents: Array<{ id: string; title: string }>; failed: boolean;
} {
  const artifacts: ArtifactMetadata[] = [];
  const documents: Array<{ id: string; title: string }> = [];
  const queue: unknown[] = [result?.structuredContent, parseJson(result?.content ?? "")];
  if (result?.detailedContent) queue.push(parseJson(result.detailedContent));
  for (const block of result?.contents ?? []) {
    if (block.type === "text") queue.push(parseJson(block.text));
  }
  for (let i = 0; i < queue.length && i < 100; i++) {
    const obj = record(queue[i]);
    if (!obj) continue;
    if (obj.isError === true || obj.success === false || obj.ok === false ||
        ["failed", "error", "cancelled", "canceled", "rejected", "denied", "unavailable"].includes(String(obj.status))) {
      return { artifacts: [], documents: [], failed: true };
    }
    const title = [obj.title, obj.name, kind === "Gist" ? obj.description : undefined]
      .find((value): value is string => typeof value === "string" && !!value.trim());
    const url = [obj.htmlUrl, obj.html_url, obj.canonicalUrl, obj.webUrl, obj.url]
      .find((value): value is string => typeof value === "string" && isArtifactUrl(value, kind));
    if (title && url) artifacts.push({ kind, title: title.trim(), url });
    if (typeof obj.id === "string") {
      documents.push({ id: obj.id, title: typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : "Noodle doc" });
    }
    for (const key of ["structuredContent", "result", "data", "document", "doc", "noodle", "gist", "artifact"]) {
      if (obj[key] !== undefined) queue.push(obj[key]);
    }
    if (typeof obj.content === "string") queue.push(parseJson(obj.content));
    if (Array.isArray(obj.content)) {
      for (const block of obj.content) {
        const text = record(block);
        if (text?.type === "text" && typeof text.text === "string") queue.push(parseJson(text.text));
      }
    }
  }
  return { artifacts, documents, failed: false };
}

function isArtifactUrl(value: string, kind: Artifact["kind"]): boolean {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return false;
    return kind !== "Gist" ||
      (url.hostname === "gist.github.com" && /^\/[^/]+\/[a-f0-9]+\/?$/.test(url.pathname));
  } catch {
    return false;
  }
}

async function bounded<T>(promise: Promise<T>, ms = 15_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Artifact history timeout")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Collect only successful mutations from retained history visible to this SDK client. */
export async function fetchCopilotArtifacts(date: string): Promise<ArtifactsResult> {
  let client: CopilotClient | undefined;
  const artifacts = new Map<string, Artifact & { completedAt: number }>();
  const remember = (artifact: ArtifactMetadata, action: Artifact["action"], completedAt: number) => {
    const previous = artifacts.get(artifact.url);
    const latest = previous && (previous.completedAt > completedAt ||
      (previous.completedAt === completedAt && previous.title.localeCompare(artifact.title, "en") < 0))
      ? previous : { ...artifact, completedAt };
    artifacts.set(artifact.url, {
      ...latest,
      action: action === "Created" || previous?.action === "Created" ? "Created" : "Edited",
    });
  };
  let partial = false;
  let readable = 0;
  let candidates = 0;
  const { start, end } = pacificDayWindow(date);
  const deadline = Date.now() + 60_000;
  try {
    client = new CopilotClient();
    await bounded(client.start());
    const sessions = await bounded(client.listSessions());
    for (const metadata of sessions) {
      const from = metadata.startTime.getTime();
      const to = metadata.modifiedTime.getTime();
      if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) {
        partial = true;
        continue;
      }
      if (from >= end.getTime() || to < start.getTime()) continue;
      candidates++;
      if (metadata.isRemote) {
        partial = true;
        continue;
      }
      if (Date.now() >= deadline) {
        partial = true;
        break;
      }
      const calls = new Map<string, HistoryCall>();
      const documents = new Map<string, ArtifactMetadata>();
      const pending: Array<{ documentId: string; mutation: Mutation; time: number }> = [];
      try {
        let cursor: string | undefined;
        do {
          if (Date.now() >= deadline) {
            partial = true;
            break;
          }
          // Unlike resumeSession, this SDK API neither activates sessions nor
          // restores or interrupts pending tools, even when a session is active.
          const page = await bounded(client.rpc.sessions.readPersistedEvents({
            sessionId: metadata.sessionId, cursor, max: 1000,
          }));
          if (cursor === undefined) {
            readable++;
            if (page.events.length === 0) partial = true;
          }
          if (page.cursorStatus !== "ok") {
            partial = true;
            break;
          }
          for (const event of page.events) {
            if (event.type === "session.truncation") partial = true;
            if (event.type === "tool.execution_start") {
              calls.set(event.data.toolCallId, historyCall(event.data));
              continue;
            }
            if (event.type !== "tool.execution_complete" || event.data.success !== true || event.data.error) continue;
            const call = calls.get(event.data.toolCallId);
            const time = Date.parse(event.timestamp);
            const onDate = time >= start.getTime() && time < end.getTime();
            if (!Number.isFinite(time) || (!call && onDate)) partial = true;
            if (!call || (!call.readUrl && !call.mutation)) continue;
            const parsed = resultMetadata(event.data.result, call.mutation?.kind ?? "Noodle");
            if (parsed.failed) continue;
            if (call.readUrl) {
              for (const doc of parsed.documents) documents.set(doc.id, { kind: "Noodle", title: doc.title, url: call.readUrl });
            }
            if (!call.mutation || !onDate) continue;
            if (parsed.artifacts.length === 0) {
              if (call.documentId) pending.push({ documentId: call.documentId, mutation: call.mutation, time });
              else partial = true;
            }
            for (const artifact of parsed.artifacts) remember(artifact, call.mutation.action, time);
          }
          cursor = page.hasMore ? page.cursor : undefined;
        } while (cursor !== undefined);
      } catch {
        // Do not log SDK errors: they can contain transcript or tool contents.
        partial = true;
      } finally {
        for (const item of pending) {
          const document = documents.get(item.documentId);
          if (document) remember(document, item.mutation.action, item.time);
          else partial = true;
        }
      }
    }
    if (candidates > 0 && readable === 0) return { status: "unavailable" };
    return {
      status: "ok",
      artifacts: [...artifacts.values()]
        .sort((a, b) => a.title.localeCompare(b.title, "en") || a.url.localeCompare(b.url, "en"))
        .map(({ kind, action, title, url }) => ({ kind, action, title, url })),
      partial,
    };
  } catch {
    return { status: "unavailable" };
  } finally {
    if (client) {
      try {
        await bounded(client.stop(), 5_000);
      } catch {
        try {
          await bounded(client.forceStop(), 5_000);
        } catch {
          console.warn("[copilotArtifacts] Could not stop artifact history client.");
        }
      }
    }
  }
}

/** Render the body of the Artifacts section without saving any tool contents. */
export function renderArtifactsSection(result: ArtifactsResult): string {
  if (result.status === "unavailable") return "_Artifacts unavailable: Copilot session history could not be read._";
  const lines = result.artifacts.map((artifact) => {
    const title = artifact.title.replace(/[\\[\]`*_<>]/g, "\\$&").replace(/\s+/g, " ");
    const url = artifact.url.replace(/[()<>\s\\]/g, (char) => encodeURIComponent(char)
      .replace(/\(/g, "%28").replace(/\)/g, "%29"));
    return `- ${artifact.action} ${artifact.kind}: [${title}](${url})`;
  });
  if (lines.length === 0) {
    lines.push(result.partial ? "_No artifacts confirmed._" : "_No Noodle or Gist artifacts found in available Copilot history._");
  }
  if (result.partial) lines.push("", "_Artifact history was incomplete; some artifacts may be missing._");
  return lines.join("\n");
}
