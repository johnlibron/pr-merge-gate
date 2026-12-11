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
npm run demo            # made-up sample PRs, no token needed -> http://127.0.0.1:8787
```

On your own repos:

```bash
cp gate.config.example.json gate.config.json   # list your repos under "repos"
npm run scan                                   # or: node bin/pr-merge-gate.js scan --repo owner/name
npm run serve                                  # http://127.0.0.1:8787, with a Rescan button
```

The GitHub token comes from `GITHUB_TOKEN`, `GH_TOKEN` or `gh auth token`.

| Option | What it does |
|---|---|
| `--repo owner/name` | scan a repository (repeatable) |
| `--search "org:acme"` | also scan PRs found by a GitHub search (repeatable) |
| `--all` | score every open PR, not only AI-written ones |
| `--llm` | also score each PR with Claude (see below) |
| `--out file` | where to write the scan (default `data/gate.json`) |
| `--fixtures file` | score saved PR JSON instead of calling GitHub |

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

By default a transparent heuristic answers them from the code signals and the PR description. With `--llm` (or `"llm": { "enabled": true }`), Claude answers them too. It reads the description and the diff, is told to trust the diff over the description, and returns a probability for each answer. If Claude fails on a PR, that PR keeps its heuristic score and the page says so.

A code backstop also sends a PR to Destructive when it adds a one-off task that writes records, or makes a destructive schema change, even if the score is under the cut. You can turn it off on the page.

### Claude setup

```bash
ant auth login   # or set ANTHROPIC_API_KEY
node bin/pr-merge-gate.js scan --llm
```

The default model is `claude-opus-5-5` at `low` effort, with the API's server-side refusal fallback turned on. You can change `model`, `effort`, `runs` and `maxDiffChars` under `llm`. With `runs` above 1, each run lists the answer options in a different order and the page shows the average, which cancels any lean toward the first option. When a diff is larger than `maxDiffChars`, the remaining patches are left out but their file names are still sent, and the page marks the PR. Each scored PR is one billed API call per run.

## Tests

```bash
npm test
```
