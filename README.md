# ✨ git-stuff-done

**git-stuff-done** is your personal developer dashboard designed to keep you in the flow. It combines a distraction-free markdown editor for your daily work logs with AI superpowers. Track your work, manage your PRs and GitHub notifications, and generate work summaries all in one place.

### 👉 [check out the demo](https://therzka.github.io/git-stuff-done/) 👈

(or see [screenshots](#screenshots) below)

## Features

- **📝 Work Log Editor** — Hybrid markdown editor with inline rendering. Supports drag-and-drop images, `@mention` autocomplete for GitHub org members, and Slack thread previews with optional AI summarization.
- **✨ AI Assistant** — Summarize your work logs for standups or weekly reports with built-in prompt templates plus saveable, reusable custom prompts. Also includes **Export Raw Logs** — download all work log entries for any date range as a single combined markdown file. Generate AI summaries of Slack threads with model selection and a preview/reject/steer feedback loop.
- **🔎 Search** — Search across all logs with natural language queries from the dedicated search modal.
- **✅ TODO List** — Manual TODOs and AI-suggested action items based on your work log.
- **🔀 My PRs** — Live feed of your open PRs with status badges and filter pills (Approved, Merging, Draft, Needs Review, Changes Requested, CI Failing, Copilot).
- **🐛 My Issues** — Open issues assigned to you with linked PR status and one-click Copilot agent assignment.
- **🔔 Notifications** — Filtered GitHub notifications for reviews, mentions, and assignments.
- **🤖 Agent Sessions** — Browse recent Copilot Cloud Agent sessions with summaries and PR/commit links.
- **📝 Scratchpad** — Persistent free-form markdown editor that lives across all days, with a built-in linkify action for turning bare GitHub and Slack links into richer markdown links.
- **🚀 Auto-commit & Push** — Hourly auto-commit of your logs, summaries, attachments, and app data without including unrelated staged code. Failed pushes preserve local commits and are retried hourly or with **Commit & Push**; manual commit and summary actions show push errors rather than reporting success.
- **📊 Daily Activity** — Auto-generated end-of-day log appended to your work log: a factual list of all your GitHub activity that day (issues/PRs opened, closed, and merged; PR reviews given; comments on issues and PRs; commits pushed — including Copilot agent PRs), a `### Meetings` list of the meetings you accepted or organized that day (via the WorkIQ MCP server, with whether a Teams recording exists), a bullet-point summary of Slack messages you sent (grouped by channel and thread, reasoning about the context of each thread, optionally restricted to a **Slack Channels** allowlist in Settings), and a `### Mentions` section summarizing Slack messages where others `@mention` you across **every** channel and DM (bot-authored mentions are filtered out). The Slack summary includes the real surrounding conversation for each thread (not just the message you sent), so the summary better reflects what was actually being discussed. Each Slack thread bullet focuses on what you contributed plus any outcome, decision, or follow-up, only credits you with your own messages, and warns when Slack returned more results than could be read. Mentions note whether you've already responded. Any GitHub PR/issue links mentioned in Slack are linkified using the same convention as elsewhere in the app. Runs automatically each evening and on demand via the **Daily activity** button. A standalone copy is also saved to `summaries/` later each evening.


## Prerequisites

- **Node.js** 20+
- **GitHub Copilot CLI** (`copilot`) in your PATH — [installation guide](https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli)
- **GitHub Personal Access Token** with Issues, PRs, Notifications, Actions, and Contents scopes (write access required for Copilot agent assignment)
- **GitHub CLI** (`gh`) — optional fallback for GitHub API access
- **WorkIQ** — optional, enables the Daily Activity Meetings section. Install the WorkIQ plugin for Copilot CLI. The first run opens a browser window to sign in to WorkIQ, which usually finishes on its own via single sign-on. Set `DAILY_ACTIVITY_MEETINGS=off` to disable meetings.
- **gh-slack extension** — optional, enables Slack thread viewing and the Daily Activity Slack summary: `gh extension install https://github.com/rneatherway/gh-slack`, then run `eval $(gh-slack auth -t <your-slack-team>)` once to authenticate.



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

The evening hour Daily Activity generation runs at is configurable via `dailyActivityHour` in `data/config.json` (default `18`, local Pacific time). A standalone summary file copy is saved later via `dailySummaryFileHour` (default `20`). By default, the Slack summary checks every public channel you posted in; to restrict it to specific channels, add them to the **Slack Channels** allowlist in the Settings panel (or `slackChannels` in `data/config.json`).

Organization names are trimmed, deduplicated, and matched case-insensitively. In **Ignored Repos**, use `owner/repo-name` to exclude a repository in just one organization, or `repo-name` to exclude that name across all configured organizations. PR details are fetched in sequential GraphQL batches of at most five PRs, rather than one REST detail request per PR; a failed batch does not discard details from successful batches.

Auto-commit only includes `logs/`, `summaries/`, `attachments/`, and `data/` under `GIT_STUFF_DONE_DATA_DIR`. Unrelated staged and unstaged changes remain untouched. Configure a writable Git remote and upstream branch in that repository; push failures (including a missing upstream) are reported separately from successful local commits. Retrying **Commit & Push** does not require another edit.

## Development checks

```bash
npm test         # Focused Git, multi-org, and PR batching regression tests
npm run lint    # ESLint
npm run build   # Production build and TypeScript checks
```

The tests use disposable local Git repositories and mocked GitHub responses; they do not call live GitHub, Slack, or Copilot services.

## Screenshots

|                     Light Mode                      |                     Dark Mode                      |
| :-------------------------------------------------: | :------------------------------------------------: |
| <img src="screenshots/lightmode.png" width="400" /> | <img src="screenshots/darkmode.png" width="400" /> |
