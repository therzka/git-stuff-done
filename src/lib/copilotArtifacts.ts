import { CopilotClient, type SessionEvent } from "@github/copilot-sdk";
import { pacificDayWindow } from "./meetings";

type Artifact = { kind: "Noodle" | "Gist"; title: string; url: string };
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

function mutationKind(start: ToolStart): Artifact["kind"] | undefined {
  if (start.readOnly) return;
  const tool = start.mcpToolName ?? start.toolName.split(".").at(-1)!;
  if (/(?:^|[-_])noodle_(?:create|edit|update|replace)_[a-z_]+$/.test(tool)) return "Noodle";
  if (tool !== "invoke_canvas_action") return;
  const action = record(start.arguments)?.actionName;
  if (action === "create_gist" || action === "update_gist") return "Gist";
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
  artifacts: Artifact[]; failed: boolean;
} {
  const artifacts: Artifact[] = [];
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
      return { artifacts: [], failed: true };
    }
    const title = [obj.title, obj.name, kind === "Gist" ? obj.description : undefined]
      .find((value): value is string => typeof value === "string" && !!value.trim());
    const url = [obj.html_url, obj.canonicalUrl, obj.webUrl, obj.url]
      .find((value): value is string => typeof value === "string" && isArtifactUrl(value, kind));
    if (title && url) artifacts.push({ kind, title: title.trim(), url });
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
  return { artifacts, failed: false };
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
  const artifacts = new Map<string, Artifact>();
  let partial = false;
  let readable = 0;
  let candidates = 0;
  const { start, end } = pacificDayWindow(date);
  const deadline = Date.now() + 60_000;
  try {
    client = new CopilotClient();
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
      if (Date.now() >= deadline) {
        partial = true;
        break;
      }
      let session: Awaited<ReturnType<CopilotClient["resumeSession"]>> | undefined;
      try {
        session = await bounded(client.resumeSession(metadata.sessionId, {
          suppressResumeEvent: true,
          allowTranscriptRecovery: false,
          continuePendingWork: true,
          onPermissionRequest: async () => ({ kind: "denied-interactively-by-user" }),
        }));
        const events = await bounded(session.getEvents());
        readable++;
        if (events.length === 0 || events.some((event) => event.type === "session.truncation")) partial = true;
        const starts = new Map<string, ToolStart>();
        for (const event of events) {
          if (event.type === "tool.execution_start") starts.set(event.data.toolCallId, event.data);
        }
        for (const event of events) {
          if (event.type !== "tool.execution_complete" || event.data.success !== true || event.data.error) continue;
          const time = Date.parse(event.timestamp);
          if (!Number.isFinite(time)) {
            partial = true;
            continue;
          }
          if (time < start.getTime() || time >= end.getTime()) continue;
          const call = starts.get(event.data.toolCallId);
          if (!call) {
            partial = true;
            continue;
          }
          const kind = mutationKind(call);
          if (!kind) continue;
          const parsed = resultMetadata(event.data.result, kind);
          if (parsed.failed) continue;
          if (parsed.artifacts.length === 0) partial = true;
          for (const artifact of parsed.artifacts) artifacts.set(artifact.url, artifact);
        }
      } catch {
        // Do not log SDK errors: they can contain transcript or tool contents.
        partial = true;
      } finally {
        if (session) {
          try {
            await bounded(session.disconnect(), 5_000);
          } catch {
            partial = true;
          }
        }
      }
    }
    if (candidates > 0 && readable === 0) return { status: "unavailable" };
    return { status: "ok", artifacts: [...artifacts.values()], partial };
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
    return `- ${artifact.kind}: [${title}](${url})`;
  });
  if (lines.length === 0) {
    lines.push(result.partial ? "_No artifacts confirmed._" : "_No Noodle or Gist artifacts found in available Copilot history._");
  }
  if (result.partial) lines.push("", "_Artifact history was incomplete; some artifacts may be missing._");
  return lines.join("\n");
}
