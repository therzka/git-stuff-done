import { execFileSync } from "child_process";
import { getTodayDate, getDataRoot } from "./files";

const GIT_TIMEOUT_MS = 60_000;

export type CommitResult = {
  committed: boolean;
  pushed: boolean;
  message: string;
  pushError?: string;
};

export type SyncStatus = CommitResult & { at: string };

// Kept on globalThis because Next.js can load this module more than once per
// server process (scheduler vs. route handlers); all copies must share it.
const syncState = globalThis as typeof globalThis & { __gsdLastSync?: SyncStatus };

/** Result of the most recent sync (hourly, startup, or manual), or null if none has run. */
export function getLastSyncResult(): SyncStatus | null {
  return syncState.__gsdLastSync ?? null;
}

function recordSync(result: CommitResult): CommitResult {
  syncState.__gsdLastSync = { ...result, at: new Date().toISOString() };
  return result;
}

export function commitWorkLog(
  message?: string,
): CommitResult {
  const cwd = getDataRoot();
  const dirs = ["logs", "data", "summaries", "attachments"];
  for (const dir of dirs) {
    const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", dir], {
      cwd, encoding: "utf-8",
    });
    if (files.length > 0) {
      execFileSync("git", ["add", "--all", "--", dir], { cwd });
    }
  }

  const changedDirs = dirs.filter((dir) =>
    execFileSync("git", ["diff", "--cached", "--name-only", "--", dir], {
      cwd, encoding: "utf-8",
    }).length > 0,
  );

  const now = new Date();
  const timestamp = now.toISOString().slice(0, 16).replace("T", " ");
  const commitMessage = message ?? `Update work log ${timestamp}`;
  const committed = changedDirs.length > 0;

  if (committed) {
    // --only commits these working-tree paths while preserving the rest of the index.
    execFileSync("git", ["commit", "--only", "-m", commitMessage, "--", ...changedDirs], { cwd });
  }

  const result = { committed, message: committed ? commitMessage : "Nothing to commit" };
  // Retry earlier unpushed commits even when this run has no new data changes.
  try {
    const conflictError = pullRemoteChanges(cwd);
    if (conflictError) {
      console.error("[git] Sync stopped; local files are unchanged:", conflictError);
      return recordSync({ ...result, pushed: false, pushError: conflictError });
    }
    execFileSync("git", ["push"], { cwd, timeout: GIT_TIMEOUT_MS });
    return recordSync({ ...result, pushed: true });
  } catch (error) {
    const pushError = error instanceof Error ? error.message : String(error);
    console.error("[git] Push failed; local commits are preserved:", pushError);
    return recordSync({ ...result, pushed: false, pushError });
  }
}

/**
 * Rebase local commits onto the upstream branch so edits made directly on the
 * remote reach this copy and the following push isn't rejected. On a conflict
 * the rebase is aborted, leaving local files and commits exactly as they were,
 * and an error message is returned. Returns null when there was nothing to
 * reconcile or no upstream is configured (the push then reports that itself).
 */
function pullRemoteChanges(cwd: string): string | null {
  try {
    execFileSync("git", ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], {
      cwd, encoding: "utf-8",
    });
  } catch {
    return null;
  }

  execFileSync("git", ["fetch", "--quiet"], { cwd, timeout: GIT_TIMEOUT_MS });
  const behind = execFileSync("git", ["rev-list", "--count", "HEAD..@{u}"], {
    cwd, encoding: "utf-8",
  }).trim();
  if (behind === "0") return null;

  try {
    // --autostash keeps unrelated uncommitted changes in the data repo intact.
    execFileSync("git", ["rebase", "--autostash", "@{u}"], { cwd, encoding: "utf-8" });
    return null;
  } catch (error) {
    const conflicted = execFileSync("git", ["diff", "--name-only", "--diff-filter=U"], {
      cwd, encoding: "utf-8",
    }).trim().split("\n").filter(Boolean);
    try {
      execFileSync("git", ["rebase", "--abort"], { cwd });
    } catch (abortError) {
      console.error("[git] rebase --abort failed:", abortError);
    }
    if (conflicted.length === 0) {
      const detail = error instanceof Error ? error.message : String(error);
      return `Couldn't apply remote changes, so nothing was pushed: ${detail}`;
    }
    return `${conflicted.join(", ")} changed both locally and on the remote, so nothing was pushed and local files are unchanged. Resolve it in ${cwd} (git pull --rebase), then retry Commit & Push.`;
  }
}

export function isNewDay(lastDate: string): boolean {
  return getTodayDate() !== lastDate;
}
