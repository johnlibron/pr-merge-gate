# pr-merge-gate

A local, read-only merge gate for pull requests written by AI coding agents (Claude Code, Copilot, Cursor, Codex, Devin and others).

It scans your open PRs on GitHub, keeps the ones an AI wrote, and puts each into one lane:

| Lane | When |
|---|---|
| **Blocked** | CI is failing, still running or never ran; changes were requested; the PR is a draft; it conflicts with its base; or an added line looks like a secret |
| **Destructive** | it deletes, overwrites or bulk-changes stored records, or adds a one-off script that writes them. A person runs it, dry run first |
| **Needs human** | it waits on a product, finance or scope decision, a deploy order, or someone running something |
| **Senior review** | the risk score (0 low to 2 high) reaches the cut: money, auth, schema changes, large diffs |
| **Safe to merge** | everything else. An unapproved PR still needs one review |

The checks run top to bottom and the first lane that matches wins. Each row lists every reason that fired. A page on `127.0.0.1` has sliders for each cut, so you can see which PRs change lanes.

**Nothing here merges, approves, comments or writes to GitHub.** The GitHub client only sends `GET` requests.

## Quick start

```bash
npm install
npm start               # http://127.0.0.1:8787
```

On the page, under **What to scan**:

- **My repos**: list your repositories, one per line (`owner/name` or a github.com link). You can also add GitHub searches, such as `org:your-org author:app/copilot-swe-agent`. Your list is saved in `data/settings.json`, so it is there next time.
- **Public sample**: Copilot coding-agent PRs in `dotnet/runtime` and Claude Code PRs in `microsoft/vscode`. Use it to try the gate without your own repos. Switching to it keeps your own list.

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
| `--all` | score every open PR, not only AI-written ones |
| `--llm` | also score each PR with Claude (see below) |
| `--out file` | where to write the scan (default `data/gate.json`) |

Defaults for detection patterns, thresholds and Claude settings live in `gate.config.example.json`. To change them, copy it to `gate.config.json`, which git ignores.

## How it decides a PR is AI-written

Any one of these counts. Each is a list of patterns in `gate.config.json` under `detect`:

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

A code backstop also sends a PR to Destructive when it adds a one-off task that writes records, or makes a destructive schema change, even if the score is under the cut. You can turn it off on the page.

### Claude settings

The default model is `claude-opus-5-5` at `low` effort. The API option also turns on the API's server-side refusal fallback. You can change `engine`, `model`, `effort`, `runs`, `concurrency` and `maxDiffChars` under `llm` in `gate.config.json`. With `runs` above 1, each run lists the answer options in a different order and the page shows the average, which cancels any lean toward the first option. When a diff is larger than `maxDiffChars`, the remaining patches are left out but their file names are still sent, and the page marks the PR.

## Tests

```bash
npm test
```
