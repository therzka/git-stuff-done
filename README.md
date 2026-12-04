# ✨ git-stuff-done

**git-stuff-done** is your personal developer dashboard designed to keep you in the flow. It combines a distraction-free markdown editor for your daily work logs with AI superpowers. Track your work, manage your PRs and GitHub notifications, and generate work summaries all in one place.

### 👉 [check out the demo](https://therzka.github.io/git-stuff-done/) 👈

(or see [screenshots](#screenshots) below)

## Features

- **📝 Work Log Editor** — Hybrid markdown editor with inline rendering. Supports drag-and-drop images that also render in committed logs on GitHub, `@mention` autocomplete for GitHub org members, and Slack thread previews with optional AI summarization.
- **✨ AI Assistant** — Summarize your work logs for standups or weekly reports with built-in prompt templates plus saveable, reusable custom prompts. Also includes **Export Raw Logs** — download all work log entries for any date range as a single combined markdown file. Generate AI summaries of Slack threads with all models available to your Copilot account, plus a preview/reject/steer feedback loop.
- **🔎 Search** — Search across all logs with natural language queries from the dedicated search modal.
- **✅ TODO List** — Manual TODOs and AI-suggested action items based on your work log.
- **🔀 My PRs** — Live feed of your open PRs with status badges and filter pills (Approved, Merging, Draft, Needs Review, Changes Requested, CI Failing, Copilot).
- **🐛 My Issues** — Open issues assigned to you with linked PR status and one-click Copilot agent assignment.
- **🔔 Notifications** — Filtered GitHub notifications for reviews, mentions, and assignments.
- **🤖 Agent Sessions** — Browse recent Copilot Cloud Agent sessions with summaries and PR/commit links.
- **📝 Scratchpad** — Persistent free-form markdown editor that lives across all days, with a built-in linkify action for turning bare GitHub and Slack links into richer markdown links.
- **🚀 Auto-commit & Sync** — Hourly auto-commit of your logs, summaries, attachments, and app data without including unrelated staged code. Each sync (hourly, on server start, and with **Commit & Push**) first pulls changes made directly in the remote repository, so edits made on GitHub show up in the dashboard. Failed pushes preserve local commits and are retried hourly or with **Commit & Push**; manual commit and summary actions show push errors rather than reporting success.
- **📊 Daily Activity** — Auto-generated end-of-day log appended to your work log: a factual list of your GitHub activity (including Copilot agent PRs), a `### Meetings` list of meetings you accepted or organized (via WorkIQ, with Teams recording availability), and a `### Slack Mentions` section when there are mentions in selected channels and DMs. Mentions include surrounding conversation and response status; warnings appear if activity couldn't be read. Runs automatically each evening and on demand via the **Daily activity** button. A standalone copy is also saved to `summaries/` later each evening. Turn off **Run automatically each evening** in Settings to run it only from the button.


## Prerequisites

- **Node.js** 20+
- **GitHub Copilot CLI authentication** — sign in to the Copilot CLI once so the bundled CLI runtime can use your account — [installation guide](https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli)
- **GitHub Personal Access Token** with Issues, PRs, Notifications, Actions, and Contents scopes (write access required for Copilot agent assignment)
- **GitHub CLI** (`gh`) — optional fallback for GitHub API access
- **WorkIQ** — optional, enables the Daily Activity Meetings section. Install the WorkIQ plugin for Copilot CLI. The first run opens a browser window to sign in to WorkIQ, which usually finishes on its own via single sign-on. Recap links require WorkIQ meeting retrieval; unavailable retrieval or incomplete results show a warning. A missing link does not mean no recap exists. Set `DAILY_ACTIVITY_MEETINGS=off` to disable meetings.
- **gh-slack extension** — optional, enables Slack thread viewing and Daily Activity Slack mentions: `gh extension install https://github.com/rneatherway/gh-slack`, then run `eval $(gh-slack auth -t <your-slack-team>)` once to authenticate.



## Setup

1. **Fork, then clone your fork:**

   ```bash
   git clone https://github.com/<your-username>/git-stuff-done git-stuff-done
   cd git-stuff-done
   npm install
   ```

   > ⚠️ Do not clone this repo directly — auto-commit pushes to your git remote.

2. **Create a GitHub PAT** at https://github.com/settings/personal-access-tokens/new with Issues, Pull requests, Notifications, Actions, and Contents permissions. If your org requires SSO, authorize the token for your org.

3. **Configure environment:**

   ```bash
   cp .env.example .env.local
   ```

   Edit `.env.local`:
   - `GITHUB_READ_TOKEN` — the PAT from step 2
   - `GITHUB_ORG` — one GitHub org name or a comma-separated list, such as `my-org,another-org`
   - `SLACK_TEAM` — your Slack team name, such as `github-grid.enterprise`
   - `GIT_STUFF_DONE_DATA_DIR` — (recommended) path to a separate git repo for logs/TODOs

4. **Run the dashboard:**
   ```bash
   npm run dev
   ```
   Open http://localhost:3000

## Environment Variables

| Variable                  | Default                           | Description                                                             |
| ------------------------- | --------------------------------- | ----------------------------------------------------------------------- |
| `GITHUB_ORG`              | _(none)_                          | Comma-separated GitHub orgs for PRs, issues, notifications, links, repository selection, member autocomplete, and daily activity |
| `GITHUB_READ_TOKEN`       | _(falls back to `gh auth token`)_ | GitHub PAT with Issues, PRs, Notifications, Actions, Contents scopes    |
| `GIT_STUFF_DONE_DATA_DIR` | `./` (app dir)                    | Path to a git repo where `logs/` and `data/` will be stored             |
| `DAILY_ACTIVITY_MODEL`    | `gpt-4.1`                         | Model used to summarize Slack activity for the daily log                |
| `SLACK_TEAM`              | _(falls back to first `GITHUB_ORG` value)_ | Slack team name passed to `gh slack`, used to search your Slack activity for the daily log |

The evening hour Daily Activity generation runs at is configurable via `dailyActivityHour` in `data/config.json` (default `18`, local Pacific time). A standalone summary file copy is saved later via `dailySummaryFileHour` (default `20`). To stop both automatic runs, turn off **Run automatically each evening** under **Daily Activity** in Settings (stored as `dailyActivityAutoRun` in `data/config.json`, default `true`); the **Daily activity** button keeps working.

In Settings, use the Slack channel allowlist and blocklist to filter Daily Activity mentions. An empty allowlist includes all channels; the blocklist always takes precedence. Direct and group messages are always included.

Organization names are trimmed, deduplicated, and matched case-insensitively. In **Ignored Repos**, use `owner/repo-name` to exclude a repository in just one organization, or `repo-name` to exclude that name across all configured organizations. PR details are fetched in sequential GraphQL batches of at most five PRs, rather than one REST detail request per PR; a failed batch does not discard details from successful batches.

Auto-commit only includes `logs/`, `summaries/`, `attachments/`, and `data/` under `GIT_STUFF_DONE_DATA_DIR`. Unrelated staged and unstaged changes remain untouched. Configure a writable Git remote and upstream branch in that repository; push failures (including a missing upstream) are reported separately from successful local commits. Retrying **Commit & Push** does not require another edit.

Before pushing, each sync rebases local commits onto the upstream branch, so remote edits are pulled in without merge commits and appear in the open editor within a few seconds. If the same lines of a file were changed both locally and on the remote, the sync stops: nothing is pushed, local files are left exactly as they were, and the dashboard shows which file conflicted (within a minute when it happens during a background sync). Resolve it in the data repository (`git pull --rebase`), then retry.

## Local work-log integrations

Use the running dashboard's `POST /api/log` endpoint to append a link without replacing the day's notes:

```bash
curl --fail-with-body http://127.0.0.1:3000/api/log \
  -H 'Content-Type: application/json' \
  --data '{"date":"2026-12-01","title":"Meeting recap","url":"https://example.com/recap"}'
```

The date is `YYYY-MM-DD` in Pacific time. The endpoint writes to the server's `GIT_STUFF_DONE_DATA_DIR`, ignores a URL already present in that day's log, and returns `{ success, added, content, date }`. It does not commit or push, but the dashboard's existing hourly auto-commit **still commits and pushes** these edits. This endpoint alone does not make the application local-only. Keep the server on a trusted local interface.

The editor checks for external updates every five seconds while visible and on tab focus. External appends are merged with pending typing. Incompatible edits show an error instead of overwriting either version; keep the draft open and copy it before reloading to reconcile it with the saved file. Full replacements using `PUT /api/log` must include `baseContent`, the exact content previously returned by `GET /api/log?date=YYYY-MM-DD`; a stale replacement returns HTTP 409 with the current saved `content`.

Integrations must use the API rather than editing files directly to participate in serialized, atomic writes. A competing writer causes a retryable error after five seconds. If an app crash leaves a `logs/YYYY-MM-DD.md.lock` directory, stop all app instances and confirm no writer is running before removing that specific empty directory.

## Development checks

```bash
npm test        # Focused storage, editor synchronization, Git, and GitHub regression tests
npm run lint    # ESLint
npm run build   # Production build and TypeScript checks
```

The tests use disposable local Git repositories and mocked GitHub responses; they do not call live GitHub, Slack, or Copilot services.

## Screenshots

|                     Light Mode                      |                     Dark Mode                      |
| :-------------------------------------------------: | :------------------------------------------------: |
| <img src="screenshots/lightmode.png" width="400" /> | <img src="screenshots/darkmode.png" width="400" /> |
