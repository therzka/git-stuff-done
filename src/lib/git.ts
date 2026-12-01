import { execFileSync } from "child_process";
import { getTodayDate, getDataRoot } from "./files";

export type CommitResult = {
  committed: boolean;
  pushed: boolean;
  message: string;
  pushError?: string;
  /** True when GIT_STUFF_DONE_PUSH=false keeps commits local. */
  pushSkipped?: boolean;
};

export function isPushEnabled(): boolean {
  return process.env.GIT_STUFF_DONE_PUSH?.trim().toLowerCase() !== "false";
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
  if (!isPushEnabled()) return { ...result, pushed: false, pushSkipped: true };
  // Retry earlier unpushed commits even when this run has no new data changes.
  try {
    execFileSync("git", ["push"], { cwd, timeout: 60_000 });
    return { ...result, pushed: true };
  } catch (error) {
    const pushError = error instanceof Error ? error.message : String(error);
    console.error("[git] Push failed; local commits are preserved:", pushError);
    return { ...result, pushed: false, pushError };
  }
}

export function isNewDay(lastDate: string): boolean {
  return getTodayDate() !== lastDate;
}
