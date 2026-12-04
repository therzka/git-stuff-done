# Changelog

All notable changes to git-stuff-done are documented here.

## 2026-12-03

### Added

- **Turn off automatic Daily Activity** — a new **Run automatically each evening** setting under **Daily Activity** in Settings stops the evening Daily Activity log and summary file from being created on their own. The **Daily activity** button keeps working either way. It's on by default, so nothing changes unless you turn it off.

## 2026-12-02

### Fixed

- **Edits made directly in your work-log repository now sync back to the dashboard** — the hourly sync, **Commit & Push**, and server start now pull remote changes before pushing, so edits made on GitHub appear locally and no longer cause every later push to be rejected. If the same part of a log was changed in both places, nothing is pushed or overwritten and the dashboard shows which file needs attention, including when this happens during the hourly sync.
### Added

- **Artifacts in Daily Activity** — Noodles and Gists created or edited during the Pacific calendar day now appear with confirmed links, Created/Edited labels, and title sorting in the work log and saved summary. Retained history is read without resuming sessions; unavailable or incomplete history is noted while keeping confirmed artifacts visible.

### Changed

- Daily Activity meetings now link to source-provided Teams recaps instead of showing recording statuses. Meetings without a returned recap link have no extra status text; failed or incomplete recap lookups show a warning.

## 2026-12-01

### Added

- Local integrations can append links to a day's work log without duplicating an existing link or replacing notes.

### Fixed

- Work logs refresh after external additions and preserve pending typing when links are appended. Conflicting replacements and failed saves now show an error instead of silently losing notes or reporting a successful save.

## 2026-11-30

### Added

- **Meetings in Daily Activity** — the end-of-day log now lists the meetings you accepted or organized (title, time, and a link to the calendar event), with whether a Teams recording is available. If you're not signed in to WorkIQ yet, a browser window opens to sign you in.
- **Slack mention channel filters** — choose which channels to include or exclude in Daily Activity mentions. Direct and group messages remain included.

### Changed

- **Better Slack mentions in Daily Activity** — the Mentions section is now titled **Slack Mentions**, searches additional pages of messages, includes the surrounding conversation, and notes whether you've responded. A warning appears if some Slack activity couldn't be read.
- **Cleaner Daily Activity output** — meetings no longer include an attendance disclaimer, and the Slack Mentions section is omitted when there are no mentions to show.
- **More Copilot agent PRs in Daily Activity** — PRs can now be found using GitHub activity as well as recent agent sessions, including when regenerating past days.

### Removed

- **Slack summary in Daily Activity** — the summary of Slack messages you sent has been removed. Daily Activity no longer shows "Slack summary unavailable."

## 2026-10-14

### Fixed

- Automatic and manual work-log commits no longer include unrelated staged code. Push failures are reported without losing local commits, and pending pushes can be retried without making another edit.
- Comma-separated GitHub organizations now work consistently across PRs, issues, notifications, link titles, repository selection, member autocomplete, and daily activity. Ignored repositories can be scoped to one organization while existing name-only exclusions still apply across organizations.

### Changed

- PR refreshes fetch details in smaller sequential batches, reducing request fan-out while keeping successful results if another batch fails.

## 2026-07-30

### Added

- **Daily Activity** — the work log now gets an automatic end-of-day section summarizing your day, generated each evening (with a standalone copy also saved to `summaries/` a couple hours later) or any time via the **Daily activity** button. Re-running it never clobbers an entry that's already there.
  - **GitHub** — issues and PRs you opened, merged, or closed, commits you authored (including Copilot agent work), reviews you gave, and comments you left, each linked back to the original page with its real title. Historical days are looked up directly so they show correctly even though the underlying activity feed only keeps recent events.
  - **Slack** — a concise summary broken out by channel and thread (optionally scoped to a Slack Channels allowlist in Settings), reasoning about the full conversation context rather than just your own message, ignoring emoji reactions, giving jokes/banter minimal weight, and leaving out threads or channels with nothing substantive to report.
  - **Mentions** — a separate section listing Slack messages where you're `@mentioned`, across every channel and DM you're in (not limited by the allowlist), grouped by channel/thread with reasoning about why you were mentioned, filtering out bot messages.

## 2026-07-09

### Fixed

- **AI work-log summaries now show real titles for linked GitHub issues/PRs** — instead of a bare URL, referenced issues and pull requests are now rendered as proper links with their actual title, matching the linkification already used elsewhere in the app.

## 2026-07-07

### Fixed

- **The work log editor now supports turning text into links** — you can select existing text and paste a URL over it to turn that text into a link (keeping your original words as the label), and you can type markdown link syntax like `[label](url)` directly and it will convert into a real link as soon as you finish typing it.

---

## 2026-06-24

### Added

- **Scratchpad linkify** — the Scratchpad panel now includes a Linkify button that converts bare GitHub and Slack URLs in your scratchpad into richer markdown links.

---

## 2026-05-21

### Added

- **Scratchpad panel** — a persistent markdown editor that lives across all days, stored in a single file and auto-committed with the rest of your data

---

## 2026-05-18

### Added

- **PR filter pills** — the My PRs panel now shows filter pills (Approved, Merging, Draft, Needs Review, Changes Requested, CI Failing, Copilot) to quickly narrow the list; pills show match counts and auto-hide when empty

---

## 2026-05-01

### Added

- **Branch name copy** — clicking the branch pill in My PRs copies the branch name to clipboard; a copy icon appears on hover and swaps to a green checkmark for 2 seconds after copying

---

## 2026-04-29

### Added

- **Fuzzy log text search** — new Search tab in the AI modal lets you search across all work log files using keyword matching, with results highlighted inline
- **AI search keyword pre-filter** — AI search mode can optionally narrow logs by keyword before sending them to the AI model, reducing token usage on large corpora
- **Unified search modal** — text search, AI search, and AI+keywords modes combined into a single interface; previous separate modals merged
- **Saveable custom prompts** — summary prompts can be saved, renamed, and deleted from a new Prompts tab in the AI modal; built-in prompts (Daily Standup, Weekly Report, etc.) are always available
- **Export Raw Logs** — new button in the AI modal footer downloads all work log entries for the selected date range as a single combined markdown file (inline base64 images stripped for clean output)
- **PR state badge on review notifications** — Notifications panel now shows a PR state badge on review-requested notifications

### Fixed

- AI modal footer buttons no longer crowd when a summary result is present — Copy / Download .md / Save & Commit appear in a dedicated row above the main action buttons
- Summary generation timeout increased to 5 minutes to handle large date ranges

---

## 2026-04-28

### Added

- My PRs now shows explicit review-decision indicators for approved and changes-requested states
- Reference pills (linked PRs on issues, PR metadata) use a unified `ReferencePill` component for consistent styling across My PRs and My Issues

## 2026-04-27

### Added

- **PR branch name** displayed in the My PRs panel as a pill badge alongside the repo, PR number, and line change counts

### Fixed

- Stabilized refresh callbacks in My PRs and My Issues panels using `isDemoRef` pattern to prevent duplicate fetches on remount
- Coalesced concurrent `/api/prs` and `/api/issues` requests server-side so rapid panel switches share one in-flight request instead of firing multiple
- Serialized authored/assigned GitHub Search API calls and added retry-on-zero to handle spurious empty responses during GitHub Search incidents
- Preserved cached PR/issue data when the API returns an empty result set, preventing panels from incorrectly clearing while GitHub Search is degraded

### Changed

- My Issues panel: open PR pills now use GitHub's green (`#1F883D`), merged PR pills use GitHub's purple (`#8250DF`)
- Copilot badge on issues renamed to "Assigned to Copilot" and restyled to neutral gray

---

## 2026-04-17

### Added

- **Widescreen row layout mode** — panels arrange horizontally in a single row on wide displays; toggle via layout menu

### Changed

- **Facelift** — replaced purple theme with a cool blue-teal color palette across the entire dashboard
- Pointer cursor on interactive buttons; bolder date header typography

---

## 2026-04-16

### Added

- **Drag-to-reorder todos** — grab any TODO item and drag it to reorder within the list

### Fixed

- Used `CSS.Translate` instead of `CSS.Transform` during drag to prevent text scaling artifacts

---

## 2026-04-15

### Added

- Bare Slack URLs pasted into the log editor are automatically linkified as `[Slack link](url)`

---

## 2026-04-08

### Fixed

- Pressing Space at the end of a link no longer stays inside the link mark; cursor correctly escapes to plain text

---

## 2026-04-07

### Added

- **Image support** — drag-and-drop or paste images directly into the Work Log editor; images are stored in `attachments/YYYY-MM-DD/`
- **Code fencing** — triple-backtick code blocks rendered in the editor with monospace styling

---

## 2026-04-03

### Added

- **Drag-and-drop panel reordering** — grab any panel by its title bar and drag it to a new position; order persists to `localStorage`
- Infinite scroll height in column layout mode

### Fixed

- Grip icon replaces invisible drag overlay for clearer affordance
- Single `SortableContext` for cross-column drag; reset button restores default panel order
- Drag handle restricted to title bar only; grab cursor removed from panel card body

---

## 2026-04-01

### Added

- **Slack thread viewer** — click a Slack link in the log to open a rich-text modal preview of the thread; available in demo mode
- `@mention` autocomplete for GitHub org members in the Work Log editor

### Changed

- PR/issue cross-references unified to `Title (owner/repo#number)` format

---

## 2026-03-25

### Added

- AI search results can be saved and downloaded; saved results visible in the Summaries modal

---

## 2026-03-24

### Changed

- Agent Sessions panel now only shows sessions with a linked PR
- Agent Sessions: PR state pills (open/merged/closed), title links to Copilot agent task page; merged PRs filtered out by default
- Neutral color used for open/draft PR pills

### Fixed

- Draft PR sessions now visible; fixed null `pullRequestUrl` crash

---

## 2026-03-23

### Added

- **Agent Sessions panel** — shows Copilot coding agent tasks from GitHub via `gh agent-task list`; sessions grouped by date with PR badges (open/merged/closed), state indicators (running/timed out), and hover-to-insert into Work Log; hidden by default, enabled via panel menu
- New `GET /api/sessions` route backed by `gh agent-task list` (requires gh CLI ≥ 2.80.0)

### Fixed

- Linkify button remained permanently disabled when starting a new empty log and typing — `content` state was never updated from editor input, only from the API fetch on load
- Trailing space now inserted after links pasted or inserted into the log editor, so the cursor escapes the link node and typing continues naturally

### Changed

- Cross-panel link inserts (from MyPRs, MyIssues, Notifications) now append a trailing space
- Direct paste (Ctrl+V) of URLs/markdown links now appends a trailing space via a new Tiptap extension

---

## 2026-03-12

### Fixed

- Commit button now correctly distinguishes server errors from no-changes response (#15)

### Performance

- AI search optimized: single LLM round-trip, fast classifier, incremental recent-first accumulation (#12)

---

## 2026-03-11

### Added

- Configurable font size setting persisted to `config.json`; font size and config supported in demo mode

### Fixed

- Commit button size instability and jarring color flash on state change

---

## 2026-03-10

### Added

- Stop button to cancel in-progress AI searches, with server-side abort support
- Auto-PR feature (#11)
- Copilot assign button and modal in AiModal

### Fixed

- Stream error when aborting an in-progress search
- Recent-first regression: restored log accumulation across search iterations
- Classifier prompt improved to avoid exhaustive misclassification

---

## 2026-03-09

### Added

- Saved Summaries modal: browse, preview, and delete saved summaries (#10)
- AI Usage preset and smart date auto-fill for summary templates
- Rich text AI results with markdown-on-copy; streaming search progress; dynamic model selection (#8)
- `MarkdownViewer` component with prose styles

### Fixed

- Strip issue/PR sub-paths and fragments before linkifying to avoid broken links
- Badge colors; MarkdownViewer spacing, line-height, and code block contrast
- Capitalize AI and other acronyms in summary labels

---

## 2026-03-08

### Added

- Combined AI modal replacing separate Search and Summary modals — single modal with tabs
- Stream search progress via NDJSON for real-time feedback
- Save filename slug derived from prompt text

### Changed

- Consolidated to single demo deployment workflow

---

## 2026-02-22

### Added

- Calendar date picker with per-day content indicators
- Summary model picker
- Demo mode for public deployment
- Save AI summaries to the repository
- Configurable ignored repos for GitHub org filtering

### Changed

- Rebranded project from LogPilot to **git-stuff-done**
- Major layout overhaul: dark mode, resizable panels, merged log view
- External data directory support; general cleanup and documentation pass

---

## 2026-02-21

### Added

- Initial dashboard implementation (LogPilot): Work Log editor, TODO list, My PRs, GitHub Notifications panels
- Rich markdown editor with auto-enrichment on save and date-aware TODOs
- Inline TODO editing and AI suggestion improvements
- GitHub notifications filtered to open issues and PRs only
- Hourly auto-commit and push to GitHub
- Motivational quote header
- Server-side logging for all API routes
