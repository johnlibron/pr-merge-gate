# pr-merge-gate

A local, read-only merge gate for open pull requests, whether a person or an AI coding agent (Claude Code, Copilot, Cursor, Codex, Devin and others) wrote them.

It scans your open PRs on GitHub, notes which ones an AI wrote, and puts each into one lane:

| Lane | When |
|---|---|
| **Blocked** | CI is failing, still running or never ran; changes were requested; the PR is a draft; it conflicts with its base; or an added line looks like a secret |
| **Destructive** | it deletes, overwrites or bulk-changes stored records, or adds a one-off script that writes them. A person runs it, dry run first |
| **Needs human** | it waits on a product, finance or scope decision, a deploy order, or someone running something |
| **Senior review** | the risk score (0 low to 2 high) reaches the cut: money, auth, schema changes, large diffs |
| **Safe to merge** | everything else. An unapproved PR still needs one review |

The checks run top to bottom and the first lane that matches wins. Each row lists every reason that fired. A page on `127.0.0.1` has sliders for each cut, so you can see which PRs change lanes.

**Nothing here merges, approves, comments or writes to GitHub.** The GitHub client only sends `GET` requests.

## What it is for

Pull requests arrive faster than people can review them, more so with AI coding agents, and descriptions often say a change is safe when the diff says otherwise. This tool is the first pass before review. It answers: which of these PRs can a normal reviewer take, and which need someone senior, someone to make a decision, or someone to run something on production by hand?

A typical day:

1. Run `npm start` and open the page. Your repos are already listed from last time.
2. The **How it works** panel under the table (closed until you click it; the page remembers if you leave it open) walks through a scan step by step, lists every weight the built-in rules use, shows your current cuts, and compares the scorers. Each PR row also shows how its score was built.

Press **Scan now**, or set **Scan automatically** (every 15 minutes to every 8 hours) and leave `npm start` running: it rescans in the background, even with the page closed, and an open page refreshes itself when a scan finishes. The PR table shows 10 rows a page; pick 25, 50, 100 or All under it.

Repeat scans are fast: a PR that hasn't changed since the last scan (same `updated_at`) reuses its saved files, commits and Claude scores from `data/pr-cache.json` and `data/gate.json`, and only its CI is read again. Anything older than six hours is fetched in full, so conflict state can't go stale. With 175 PRs scored by Claude, the first scan took about 7 minutes and the next one 20 seconds. It reads the open PRs, notes who wrote each, and sorts them into lanes. Tick **Only AI-written PRs** to skip the ones people wrote.
3. Work from the bottom up. **Safe to merge** PRs go to any reviewer. **Senior review** PRs go to someone who knows that area. **Needs human** and **Destructive** PRs go to whoever owns the decision or the production run. **Blocked** PRs go back to the agent or the author.
4. Open a row to see why it landed there: every rule that fired, the code signals with the lines that triggered them, and Claude's reasons if Claude scored it.
5. Move the sliders if a lane is too strict or too loose for your team. The page remembers them.
6. The **Tracker** column fills itself on every scan: a next step (ready, review, hold, fix, close or draft), risk and impact (low, med, high), and a one-line summary in plain words. Open a row for the full entry.

It does not replace review. It decides who reviews a PR and how carefully. Merging stays with people.

## Quick start

```bash
npm install
npm start               # http://127.0.0.1:8787
```

On the page, under **What to scan**:

- **My repos**: list your repositories, one per line (`owner/name` or a github.com link). You can also add GitHub searches, such as `org:your-org author:app/copilot-swe-agent`. Your list is saved in `data/settings.json`, so it is there next time.
- **Public sample**: twelve lists from busy public repos, so you can try the gate without your own repos. Ten take one AI agent's PRs: Copilot coding-agent PRs in `dotnet/runtime`, `microsoft/vscode`, `dotnet/aspnetcore` and `Azure/azure-sdk-for-python`, and Claude Code PRs in `microsoft/vscode`, `PostHog/posthog`, `pydantic/pydantic-ai`, `getsentry/sentry`, `vercel/next.js` and `anthropics/claude-code`. Two more lists, `microsoft/vscode` and `PostHog/posthog` with **All authors**, take every open PR, people's included. Tick the ones to scan. Switching to the sample keeps your own list.

Press **Scan now**. The page shows progress, then the lanes. Each scan looks at the most recently updated open PRs, up to the number set in **Open PRs per repo or search** (default 50). A PR that is not obviously AI-written costs one extra request to check its commits. Only AI-written PRs get the full fetch: files, reviews and CI.

The GitHub token comes from `GITHUB_TOKEN`, `GH_TOKEN` or `gh auth token`, so private repos you can read work too.

### From the terminal

The same scan, for scripts or cron. It writes `data/gate.json`, which the page reads.

```bash
node bin/pr-merge-gate.js scan --repo your-org/api --repo your-org/web
node bin/pr-merge-gate.js scan --sample
```

| Option | What it does |
|---|---|
| `--repo owner/name` | scan a repository (repeatable) |
| `--search "org:acme"` | also scan PRs found by a GitHub search (repeatable) |
| `--sample` | scan the public sample instead |
| `--max 50` | open PRs to look at per repo or search, most recently updated first |
| `--ai-only` | score only PRs that look AI-written (the default is every open PR) |
| `--llm` | also score each PR with Claude (see below) |
| `--tracker rules` | fill the Tracker with the built-in rules instead of Claude (see [The tracker](#the-tracker)) |
| `--out file` | where to write the scan (default `data/gate.json`) |

**The Tracker uses Claude by default**, here too: with Claude Code installed, each new or changed PR uses some of your Claude plan. Pass `--tracker rules` (or set `"tracker": "rules"` in `gate.config.json`) for a scan that never calls Claude.

Defaults for detection patterns, thresholds and Claude settings live in `gate.config.example.json`. To change them, copy it to `gate.config.json`, which git ignores.

## How it tells who wrote a PR

Every PR is scored the same way. The **Written by** column says *person*, or which sign showed an AI tool wrote it. Any one of these counts. Each is a list of patterns in `gate.config.json` under `detect`:

- **author**: a known agent account, e.g. `claude[bot]`, `copilot-swe-agent[bot]`, `cursor[bot]`, `devin-ai-integration[bot]`
- **body**: a marker such as "Generated with Claude Code"
- **commits**: a `Co-Authored-By:` trailer naming an AI agent
- **branch**: a prefix such as `claude/`, `copilot/`, `codex/`
- **label**: e.g. `ai-generated`

Dependency bots such as Dependabot are not counted as AI.

## How it scores

**Code signals** come from the diff: one-off tasks, record writes, schema migrations, destructive SQL, no tests, money, auth, possible secrets, build and CI files, dependencies, config and infra, large diffs.

**Three questions** are scored for each PR:

- `destructive` (yes/no): does it change stored production records, or add a one-off task that writes them?
- `needs_human` (yes/no): does a person still need to decide or run something before it can merge or take effect?
- `risk` (0 to 2): how risky is merging it into production?

Pick who answers them under **Scores** on the page:

| Option | Cost | Setup |
|---|---|---|
| **Built-in rules** (default) | free, instant | none. A transparent heuristic over the code signals and the PR description |
| **Claude, via your Claude Code sign-in** | no API key and no separate bill; each PR uses some of your Claude plan's usage | have [Claude Code](https://claude.com/claude-code) installed and signed in (`claude` once, then `/login`) |
| **Claude API** | billed per PR to an Anthropic Console account | `ant auth login`, or set `ANTHROPIC_API_KEY` |

Both Claude options read the description and the diff, are told to trust the diff over the description, and return a probability for each answer plus a one-line reason, shown in the PR's detail row. If Claude fails on a PR, that PR keeps its heuristic score and the page says so. In the terminal, use `--claude-code` or `--llm` (API).

The Claude Code option runs `claude -p` with no tools, no MCP servers, no plugins or CLAUDE.md (`--safe-mode`), and no saved session, in an empty temp folder: it only reads the PR text it is given and answers in a fixed JSON shape. Three PRs are scored at a time (`llm.concurrency`); expect about 10 to 30 seconds per PR.

### Safety rails

- **Read-only.** It only reads from GitHub: no merge, approve, comment or label. A person makes every call.
- **Local only.** The server listens on 127.0.0.1 and refuses requests from other sites. Scans and settings stay in `data/`.
- **GitHub's blockers first.** Failing or pending CI, changes requested, a draft, a conflict or a possible secret puts a PR in Blocked, whatever the scores say.
- **Code backstop.** A one-off script that writes records, or a destructive schema change, goes to Destructive even with low scores.
- **Claude cannot act.** The Claude scorers get no tools and are told to treat PR text as data, not instructions.
- **Nothing goes unscored.** If Claude fails on a PR, the built-in rules score it.
- **Safe is not approved.** A Safe PR without an approval still needs one review.

The page explains all of this in plain words under **How it works**, with a glossary.

## The tracker

Every scan writes a tracker entry for each PR, the way a team's PR tracker would:

| Field | Values |
|---|---|
| Next step | **ready** (merge once a reviewer agrees), **review**, **hold** (waits on a decision, another PR or a manual step), **fix**, **close** (superseded or not needed), **draft** |
| Risk | low, med or high: how likely and how bad a problem in production would be |
| Impact | low, med or high: how much users or the business would notice the change |
| Summary and note | one sentence on what it does, and one on what a reviewer must know |

**Claude writes it** from its own read of the description and diff, through your Claude Code sign-in (no tools, the PR is treated as data). It runs three PRs at a time, about 10 to 30 seconds each, and an unchanged PR keeps its entry, so only new or changed PRs cost anything after the first scan. GitHub's facts win on the next step: a draft stays a draft, and failing CI, requested changes or a conflict make it **fix**, unless Claude says to close it.

**The built-in rules take over** when Claude isn't available (not installed, not signed in, or three failures in a row) or when you pick **Tracker: Built-in rules only**: the next step comes from GitHub and hold words, impact from what the PR touches, risk from the rules. The row says so.

## Checking the scores against the tracker

Below the table:

- **Can you trust the scores?** gives an AUC for each question. `destructive` is measured against the diff's "one-off task that writes records" signal, `needs_human` against PRs the tracker puts on hold, and `risk` against PRs the tracker rates medium or high. 0.5 is a coin flip. Under 10 PRs, the page says it's too few to trust.
- **Risk vs tracker risk** is a 3×3 table of the scorer's risk level against the tracker's, with the share where they agree. When both come from the built-in rules they agree by design, and the page says so.
- **Claude risk vs built-in rules** appears when Claude scored the scan, and shows where the two disagree. Open a row to read Claude's reasons.
- **Questions … answered** lists the three questions and their answer options exactly as the scorer saw them.

These numbers tell you how far to trust the scores on your repos, and which way to move the sliders.

A code backstop also sends a PR to Destructive when it adds a one-off task that writes records, or makes a destructive schema change, even if the score is under the cut. You can turn it off on the page.

### Claude settings

The default model is `claude-opus-5-5` at `low` effort. The API option also turns on the API's server-side refusal fallback. You can change `engine`, `model`, `effort`, `runs`, `concurrency` and `maxDiffChars` under `llm` in `gate.config.json`. With `runs` above 1, each run lists the answer options in a different order and the page shows the average, which cancels any lean toward the first option. When a diff is larger than `maxDiffChars`, the remaining patches are left out but their file names are still sent, and the page marks the PR.

## Where your data lives

There is no database. Everything is plain JSON in `data/`, which git ignores:

| File | What it holds |
|---|---|
| `data/gate.json` | The last scan: every PR with its lane, scores, signals and tracker entry. The page reads this. |
| `data/settings.json` | What you set on the page: sources, samples, scorer, tracker and automatic scans. |
| `data/pr-cache.json` | Each PR as last downloaded, so unchanged PRs aren't fetched again. |

Rows per page, slider positions and whether **How it works** is open are kept in your browser.

**Stopping and starting the app keeps everything.** The page shows the last scan straight away. Whether a scan starts by itself depends on when the last one finished (the time `data/gate.json` was saved), not on the restart: with hourly scans, an app started 20 minutes after the last scan waits the remaining 40, and one that was off overnight scans within a minute. With automatic scans off, it only scans when you press **Scan**.

A scan after a restart is still quick: unchanged PRs reuse their saved details and tracker entry and only re-read CI, and Claude only reads new or changed PRs. Only the very first scan, or one after you delete `data/`, downloads everything and has Claude read every PR.

Each scan replaces the last, so there is no history of how a PR changed over time. To back up or move the tool, copy `data/`; to start fresh, delete `data/gate.json` and `data/pr-cache.json`.

## How it was built

This started as a merge-gate prototype for one team's PR tracker. It had the five lanes, three guardrail questions, threshold sliders and a code backstop, but it only worked on that tracker's data. This repo is the general version for any GitHub repo. It was built with [Claude Code](https://claude.com/claude-code), in this order:

1. **Lane logic first.** `src/gate.js` is a pure function from a scored PR and the thresholds to a lane and its reasons. The server and the page both load the same file, so moving a slider re-sorts instantly and gives the same answer as the scan.
2. **Detection and signals.** `src/ai-detect.js` decides whether an AI wrote a PR, from five kinds of evidence. `src/signals.js` reads the diff for risky patterns. Both run on plain JSON, so they were built and tested against saved PRs (`test/fixtures/prs.json`) before touching the network.
3. **Scoring.** `src/heuristic.js` is a transparent, weighted rule set, so the tool is useful with no AI at all. The two Claude scorers (`src/claude-scorer.js`) send the same prompt and JSON schema. They treat the PR as data, are told to trust the diff over the description, and fall back to the heuristic on any error.
4. **GitHub, read-only.** `src/github.js` can only send `GET`. `src/collect.js` lists the newest open PRs and checks each one cheaply (author, body, branch and labels from the list, then commits only if needed). It does the full fetch (files, reviews, CI) only for the PRs it keeps.
5. **A tracker.** `src/tracker.js` gives each PR a tracker entry (next step, risk, impact, summary) so the scores have something independent to be checked against. Claude Code writes it with no tools; `ruleTracker` fills in when Claude isn't there, and GitHub's own facts (draft, red CI, requested changes, conflicts) override the next step.
6. **A local page.** `src/server.js` serves a page with no build step (`public/`) on `127.0.0.1` only. It refuses other `Host` headers, and only accepts same-origin JSON `POST`s for settings and scans, so another website can't start a scan. All PR text is escaped before it reaches the page.
7. **Checked against real repos.** Thresholds and patterns were tuned on the fixtures, then checked on live public repos with many AI-agent PRs (the **Public sample**).

Design choices worth keeping:

- **Read-only by construction**, not by promise: there is no code path that writes to GitHub.
- **Works without AI.** The scores default to the built-in rules. The Tracker defaults to Claude, through your Claude Code sign-in, and falls back to the rules when Claude Code isn't there; pick **Tracker: Built-in rules only** (or `--tracker rules`) and a scan never calls Claude.
- **Every verdict explains itself.** Each lane comes with the rules that put it there.
- **No framework or build.** Node 20+, plain ES modules, one dependency (`@anthropic-ai/sdk`, used only by the API scorer).

## Tests

```bash
npm test
```
