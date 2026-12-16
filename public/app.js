import { decide, LANES, DEFAULT_THRESHOLDS } from "/lib/gate.js";

const app = document.getElementById("app");
const LANE_BY_ID = Object.fromEntries(LANES.map(l => [l.id, l]));
const LANE_COLOR = { blocked: "var(--block)", destructive: "var(--destroy)", needs_human: "var(--human)", senior: "var(--senior)", safe: "var(--safe)" };
const STORE = "pr-merge-gate:thresholds";
const HOW = "pr-merge-gate:how-open";

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = u => (/^https:\/\//.test(u || "") ? esc(u) : "#");

let DATA = null, SETTINGS = null, SAMPLES = [], STATUS = { running: false };
const LEVELS = ["low", "medium", "high"];
const levelOf = score => LEVELS[Math.max(0, Math.min(2, Math.round(score)))];
const scorerName = () => (DATA && /Claude/.test(DATA.scorer) ? "Claude" : "the built-in rules");
const state = { t: null, lane: null, q: "", repo: "all", author: "all", aiSource: "all", sort: { k: "lane", dir: 1 }, open: null, error: null, page: 0, perPage: +(localStorage.getItem("pr-merge-gate:perPage") || 10) };

function loadThresholds(fromReport) {
  try { const s = JSON.parse(localStorage.getItem(STORE)); if (s) return { ...DEFAULT_THRESHOLDS, ...fromReport, ...s }; } catch {}
  return { ...DEFAULT_THRESHOLDS, ...fromReport };
}
const saveThresholds = () => localStorage.setItem(STORE, JSON.stringify(state.t));

async function api(path, body) {
  const res = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  const out = await res.json();
  if (!res.ok && res.status !== 404) throw new Error(out.error || res.statusText);
  return res.ok ? out : null;
}

async function load() {
  const [gate, s, st] = await Promise.all([api("/api/gate"), api("/api/settings"), api("/api/status")]);
  DATA = gate; SETTINGS = s.settings; SAMPLES = s.samples; STATUS = st; seenFinish = st.finished_at;
  if (DATA) state.t ||= loadThresholds(DATA.thresholds);
}

const ago = iso => {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

function sourcesPanel() {
  const s = SETTINGS, sample = s.mode === "sample";
  return `
    <div class="srchead">
      <h2>What to scan</h2>
      <div class="seg" role="group" aria-label="Source">
        <button type="button" data-mode="mine" aria-pressed="${!sample}">My repos</button>
        <button type="button" data-mode="sample" aria-pressed="${sample}">Public sample</button>
      </div>
    </div>
    ${sample ? `
      <p class="sub">Busy public repos. Each list is either PRs from one AI agent, or <b>All authors</b> for every open PR, people's included. Tick the ones to scan. Your own list is kept.</p>
      <div class="samples">${SAMPLES.map(x => `<label class="check" title="${esc(x.query)}"><input type="checkbox" data-sample="${esc(x.id)}" ${s.samples.includes(x.id) ? "checked" : ""}><span><b>${esc(x.repo)}</b> <span class="muted">${esc(x.agent)}</span></span></label>`).join("")}</div>` : `
      <div class="srcgrid">
        <label>Repositories, one per line <small>owner/name or a github.com link</small>
          <textarea id="s-repos" rows="4" spellcheck="false" placeholder="your-org/api&#10;your-org/web">${esc(s.repos.join("\n"))}</textarea></label>
        <label>GitHub searches, optional <small>e.g. org:your-org author:app/copilot-swe-agent</small>
          <textarea id="s-search" rows="4" spellcheck="false" placeholder="org:your-org">${esc(s.search.join("\n"))}</textarea></label>
      </div>`}
    <div class="srcopts">
      <label>Open PRs per repo or search <input id="s-max" type="number" min="1" max="500" value="${s.maxPerRepo}"></label>
      <label class="check"><input id="s-ai" type="checkbox" ${s.aiOnly ? "checked" : ""}>Only AI-written PRs</label>
      <label class="pick">Scores
        <select id="s-scorer">
          <option value="heuristic"${s.scorer === "heuristic" ? " selected" : ""}>Built-in rules (free, instant)</option>
          <option value="claude-code"${s.scorer === "claude-code" ? " selected" : ""}>Claude, via your Claude Code sign-in</option>
          <option value="api"${s.scorer === "api" ? " selected" : ""}>Claude API (billed per PR)</option>
        </select></label>
      <label class="pick">Scan automatically
        <select id="s-auto">${[[0, "Off"], [15, "Every 15 minutes"], [30, "Every 30 minutes"], [60, "Every hour"], [120, "Every 2 hours"], [240, "Every 4 hours"], [480, "Every 8 hours"]].map(([m, l]) => `<option value="${m}"${s.autoScanMinutes === m ? " selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="pick">Tracker
        <select id="s-tracker" title="Who fills the Tracker column">
          <option value="claude"${s.tracker !== "rules" ? " selected" : ""}>Claude reads each PR (rules if unavailable)</option>
          <option value="rules"${s.tracker === "rules" ? " selected" : ""}>Built-in rules only (free, instant)</option>
        </select></label>
      <button class="primary" id="scan" ${STATUS.running ? "disabled" : ""}>${STATUS.running ? "Scanning…" : "Scan now"}</button>
      <span id="scanstat" class="scanstat">${scanText()}</span>
    </div>
    ${s.autoScanMinutes ? `<p class="hint">Automatic scans run while the app is running in a terminal (<code>npm start</code>), even with this page closed. They use the same repos and scorer as Scan now${s.scorer === "api" ? ", so with the Claude API every scan is billed" : s.scorer === "claude-code" ? ", so with Claude every scan uses your Claude plan" : ""}. The page refreshes itself when one finishes.</p>` : ""}`;
}

function scanText() {
  if (STATUS.running) return esc(STATUS.text || "Scanning…");
  if (STATUS.phase === "error") return `<span class="bad">Scan failed: ${esc(STATUS.error)}</span>`;
  const next = STATUS.next_scan_at ? ` · next automatic scan at ${new Date(STATUS.next_scan_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "";
  if (DATA) return `Last scan ${esc(ago(DATA.generated_at))}: ${DATA.ai_only ? `${DATA.prs.length} AI-written of ${DATA.scanned} open PRs` : `${DATA.prs.length} open PRs, ${DATA.prs.filter(p => p.ai.evidence.length).length} by AI`} (${esc(DATA.source)})${next}`;
  return `No scan yet.${next}`;
}

function readSourceForm() {
  const v = id => document.getElementById(id);
  const out = { mode: SETTINGS.mode, samples: [...document.querySelectorAll("[data-sample]")].filter(c => c.checked).map(c => c.dataset.sample), maxPerRepo: +v("s-max").value, autoScanMinutes: +v("s-auto").value, tracker: v("s-tracker").value, aiOnly: v("s-ai").checked, scorer: v("s-scorer").value };
  if (!out.samples.length) delete out.samples;
  if (v("s-repos")) { out.repos = v("s-repos").value; out.search = v("s-search").value; }
  return out;
}

const redrawSources = () => { document.getElementById("src").innerHTML = sourcesPanel(); };

async function saveSources(patch = {}) {
  const r = await api("/api/settings", { ...readSourceForm(), ...patch });
  const autoChanged = r.settings.autoScanMinutes !== SETTINGS.autoScanMinutes || r.settings.scorer !== SETTINGS.scorer;
  SETTINGS = r.settings;
  STATUS = await api("/api/status");
  if (autoChanged) redrawSources();
  else { const el = document.getElementById("scanstat"); if (el) el.innerHTML = scanText(); }
}

async function startScan() {
  state.error = null;
  try {
    const r = await api("/api/scan", readSourceForm());
    SETTINGS = r.settings; STATUS = r.status;
  } catch (err) {
    STATUS = { running: false, phase: "error", error: err.message };
    document.getElementById("scanstat").innerHTML = scanText();
    return;
  }
  redrawSources();
  if (STATUS.running) poll();
}

let polling = false, seenFinish = null;
function refreshResults() {
  if (!document.getElementById("dyn")) return render();
  redrawBody();
  const el = document.getElementById("scanstat");
  if (el) el.innerHTML = scanText();
}

async function poll(background = false) {
  if (polling) return;
  polling = true;
  while (true) {
    await new Promise(r => setTimeout(r, 1000));
    STATUS = await api("/api/status");
    if (!STATUS.running) break;
    const el = document.getElementById("scanstat");
    if (el) el.innerHTML = scanText();
  }
  polling = false; seenFinish = STATUS.finished_at;
  if (STATUS.phase === "done") { DATA = await api("/api/gate"); if (DATA) state.t ||= loadThresholds(DATA.thresholds); }
  if (background) refreshResults(); else render();
}

setInterval(async () => {
  if (polling || !SETTINGS || !SETTINGS.autoScanMinutes) return;
  try {
    STATUS = await api("/api/status");
    if (STATUS.running) poll(true);
    else if (STATUS.phase === "done" && STATUS.finished_at && STATUS.finished_at !== seenFinish) { seenFinish = STATUS.finished_at; DATA = await api("/api/gate"); refreshResults(); }
    else { const el = document.getElementById("scanstat"); if (el) el.innerHTML = scanText(); }
  } catch {}
}, 30_000);

function meter(value, max, cut, color) {
  const pct = Math.max(0, Math.min(1, value / max)) * 100, cpct = Math.max(0, Math.min(1, cut / max)) * 100;
  return `<div class="meter" title="${value.toFixed(3)} (cut ${cut.toFixed(2)})"><div class="bar" style="--mc:${color}"><i style="width:${pct}%"></i><s style="left:calc(${cpct}% - 1px)"></s></div><span class="num mono${value >= cut ? " hot" : ""}">${value.toFixed(2)}</span></div>`;
}

function breakdown(h, t) {
  const cuts = { destructive: t.destructive, needs_human: t.needsHuman, risk: t.risk };
  return `<div class="bd">${["destructive", "needs_human", "risk"].map(k => {
    const x = h[k], total = k === "risk" ? x.score : x.p;
    if (!x.parts) return `<div><b class="mono">${k}</b> ${total}</div>`;
    return `<div><b class="mono">${k}</b>
      <ul>${x.parts.map(p => `<li><span class="num mono">+${p.value.toFixed(2)}</span> ${esc(p.why)}</li>`).join("")}</ul>
      <div class="bdtotal num mono">= ${total.toFixed(2)} <span class="${total >= cuts[k] ? "over" : "under"}">${total >= cuts[k] ? "≥" : "<"} cut ${cuts[k].toFixed(2)}</span></div></div>`;
  }).join("")}</div>`;
}

const howPanel = () => `<details class="panel howto" id="how"${localStorage.getItem(HOW) === "open" ? " open" : ""}>${SETTINGS ? howItWorks() : ""}</details>`;

function howItWorks() {
  const t = state.t || DEFAULT_THRESHOLDS;
  const rules = DATA && DATA.rules, info = (DATA && DATA.signal_info) || {};
  const cut = { destructive: t.destructive, needs_human: t.needsHuman, risk: t.risk };
  const lane = { destructive: "Destructive", needs_human: "Needs human", risk: "Senior review" };
  const steps = [
    ["Find the PRs", `A pull request (PR) is a proposed change to the code, waiting to be accepted. The tool takes the newest open ones from each project you listed, up to ${SETTINGS ? SETTINGS.maxPerRepo : 50} per project.`],
    ["Note who wrote it", `Every PR is scored the same way, whether a person or an AI tool wrote it. To tell them apart, it looks for signs of an AI tool: the account is a known AI agent, the description says something like \"Generated with Claude Code\", the change history credits an AI, the branch name starts with <code>copilot/</code>, or a label says so. One sign is enough. The <b>Written by</b> column shows which sign it found, or <i>person</i> when there is none.${SETTINGS && SETTINGS.aiOnly ? " \"Only AI-written PRs\" is on, so changes written by people are skipped." : ""}`],
    ["Gather the facts", "For each one it downloads the changed lines, the change history, the reviews so far and the result of the automatic tests (CI)."],
    ["Look for warning signs", "It reads the changed lines for <b>signals</b>: changing stored records, changing the database layout, touching money or logins, something that looks like a password, a very large change, or no tests."],
    ["Answer three questions", "<b>destructive</b>: could it damage or overwrite real data? <b>needs_human</b>: does a person have to decide something or do a step by hand? <b>risk</b>: how bad would a mistake be? Each answer is a number."],
    ["Pick a lane", "Each number is compared with the <b>cut</b> you set on the sliders, in a fixed order. The first lane that applies is the verdict."],
  ];
  const rails = [
    ["Read-only", "It can only read from GitHub. It cannot merge, approve, comment or change anything. A person always makes the final call."],
    ["Stays on this computer", "The page runs only on this machine and refuses requests from other websites. Your own calls are saved in a file here, not online."],
    ["GitHub's blockers come first", "Failing or unfinished tests, a reviewer asking for changes, a draft, a merge conflict, or something that looks like a password puts a PR in <b>Blocked</b>, whatever the scores say."],
    [`Code backstop (${t.backstop ? "on" : "off"})`, "Even with low scores, a one-off script that writes records, or a change that deletes database tables, goes to <b>Destructive</b>. A reassuring description cannot hide a dangerous change."],
    ["Claude cannot act", "When Claude scores, it has no tools: it cannot run commands, open files or browse. It only reads the text it is given, and treats that text as information, never as instructions, so a PR cannot talk it into a better score."],
    ["Nothing goes unscored", "If Claude fails or takes too long on a PR, the built-in rules score it instead."],
    ["Safe is not approved", "<b>Safe to merge</b> means nothing worrying was found. Without an approval it still needs one person to review it."],
    ["A second opinion", "Each PR also gets a <b>Tracker</b> entry: risk, impact, what to do with it and a one-line summary. Claude writes it from its own read of the PR (the built-in rules fill it in when Claude isn't available). The panels at the bottom compare the scores with it, so you know how far to trust them."],
  ];
  const words = [
    ["PR", "pull request: a proposed change to the code"],
    ["CI", "the automatic tests that run on every change"],
    ["diff", "the lines a PR adds and removes"],
    ["signal", "a warning sign found in the diff"],
    ["score", "a number from 0 to 1 (risk: 0 to 2); higher is more worrying"],
    ["cut", "the slider value a score must reach to send a PR to that lane"],
    ["lane", "the group a PR lands in: what to do with it next"],
  ];
  return `<summary><h2>How it works</h2><span class="muted">from a GitHub repo to a verdict for each PR</span></summary>
    <ol class="flow">${steps.map(([n, txt]) => `<li><b>${n}</b><span>${txt}</span></li>`).join("")}</ol>

    <h3 class="gap">Safety rails</h3>
    <ul class="rails">${rails.map(([n, txt]) => `<li><b>${n}</b><span>${txt}</span></li>`).join("")}</ul>

    ${rules ? `<h3 class="gap">From signals to scores (built-in rules)</h3>
    <p class="hint">Like a points system: each score starts small and gains points for every warning sign or phrase found. Moving a slider changes where the cut is, not the points. Open any PR to see its own points added up.</p>
    <div class="rulegrid">${["destructive", "needs_human", "risk"].map(k => `<div class="rulebox">
      <b class="mono">${k}</b> <span class="tag">${esc(rules[k].unit)}</span>
      <table class="rules"><tbody>
        <tr><td class="num mono">${rules[k].base.toFixed(2)}</td><td>starting point</td></tr>
        ${rules[k].adds.map(a => `<tr><td class="num mono">+${a.value.toFixed(2)}</td><td>${a.kind === "signal" ? `<span class="tag">${esc(a.when)}</span> ${esc(info[a.when] || "")}` : esc(a.when)}</td></tr>`).join("")}
      </tbody></table>
      <p class="hint">Total ≥ <b class="num">${cut[k].toFixed(2)}</b> (your cut) → <b>${lane[k]}</b>${k === "risk" ? "" : `. Capped at ${rules[k].max}.`}</p>
    </div>`).join("")}</div>` : ""}

    <h3 class="gap">From scores to a verdict</h3>
    <ol class="order">
      <li><b class="c-blocked">Blocked</b>: CI failing, running${t.requireCi ? " or missing" : ""}; changes requested; draft; merge conflict; or a possible secret in the diff. These come from GitHub and the diff, not the scores.</li>
      <li><b class="c-destructive">Destructive</b>: destructive ≥ ${t.destructive.toFixed(2)}${t.backstop ? ", or the code backstop (a one-off script that writes records, or a destructive schema change)" : ""}.</li>
      <li><b class="c-needs_human">Needs human</b>: needs_human ≥ ${t.needsHuman.toFixed(2)}.</li>
      <li><b class="c-senior">Senior review</b>: risk ≥ ${t.risk.toFixed(2)}.</li>
      <li><b class="c-safe">Safe to merge</b>: none of the above. Without an approval it still needs one review.</li>
    </ol>

    <h3 class="gap">Which scorer to use</h3>
    <div class="tablewrap"><table class="cmp">
      <thead><tr><th></th><th>Built-in rules</th><th>Claude, via Claude Code</th><th>Claude API</th></tr></thead>
      <tbody>
        <tr><th>Reads</th><td>file paths, the added lines (pattern matching) and phrases in the description</td><td colspan="2">the whole description and diff, told to trust the diff over the description</td></tr>
        <tr><th>Catches</th><td>what the rules name: writes, migrations, money, auth, secrets, size, no tests</td><td colspan="2">meaning: a "small fix" that changes billing, a script that only reads, a PR that says it waits on someone</td></tr>
        <tr><th>Misses</th><td>anything not in the patterns; a mention of "fee" counts as money even in a comment</td><td colspan="2">can misjudge; scores vary a little between runs (turn up <code>runs</code> to average)</td></tr>
        <tr><th>Explains</th><td>every weight it added (open a row)</td><td colspan="2">one sentence per question naming the file or line</td></tr>
        <tr><th>Speed</th><td>instant</td><td colspan="2">about 10 to 30 seconds a PR, three at a time</td></tr>
        <tr><th>Cost</th><td>free</td><td>part of your Claude plan's usage, no API key</td><td>billed per PR to an Anthropic Console account</td></tr>
      </tbody>
    </table></div>
    <p class="hint">In short: the built-in rules are a free checklist that matches patterns; Claude reads the change like a reviewer would and explains itself, but takes longer. With Claude, the built-in rules still run: their breakdown shows under each PR for comparison, and they take over for any PR Claude fails on. Signals and the code backstop come from the diff either way.</p>

    <h3 class="gap">Words used here</h3>
    <dl class="words">${words.map(([w, d]) => `<dt>${w}</dt><dd>${d}</dd>`).join("")}</dl>`;
}

function detail(pr, d) {
  const s = pr.scores, h = pr.heuristic;
  const runs = x => (x.runs && x.runs.length > 1 ? x.runs.join(" · ") + " → " : "");
  const ev = Object.entries(pr.signal_evidence || {}).map(([k, v]) => `<li><b class="mono">${esc(k)}</b>: ${esc(v.slice(0, 3).join(" | "))}${v.length > 3 ? ` (+${v.length - 3})` : ""}</li>`).join("");
  const tk = pr.tracker;
  return `<tr class="detail"><td colspan="9"><div class="dgrid">
    <div>
      ${tk ? `<h3>Tracker <span class="muted">(${tk.source === "claude" ? "Claude's read of the PR" : "built-in rules" + (tk.fallback ? ", Claude unavailable" : "")})</span></h3>
      <dl class="kv"><dt>Next step</dt><dd><span class="pill m-${esc(tk.merge)}">${esc(tk.merge)}</span> ${esc((DATA.merge_info || {})[tk.merge] || "")}</dd>
        <dt>Risk</dt><dd>${esc(tk.risk)}</dd><dt>Impact</dt><dd>${esc(tk.impact)}</dd>
        <dt>What it does</dt><dd>${esc(tk.desc)}</dd>${tk.note ? `<dt>Note</dt><dd>${esc(tk.note)}</dd>` : ""}</dl>` : ""}
      <h3>Why this lane</h3>
      <ul class="reasons">${d.reasons.map(r => `<li><span class="pill p-${r.lane}">${LANE_BY_ID[r.lane].name}</span> ${esc(r.text)}</li>`).join("")}</ul>
      <h3>Scores (${esc(s.source)})</h3>
      <dl class="kv mono">
        <dt>destructive</dt><dd>${runs(s.destructive)}${s.destructive.p}</dd>
        <dt>needs_human</dt><dd>${runs(s.needs_human)}${s.needs_human.p}</dd>
        <dt>risk</dt><dd>${runs(s.risk)}${s.risk.score} (${esc(s.risk.level)})</dd>
        ${s.risk.dist ? `<dt>risk split</dt><dd>low ${s.risk.dist[0]} · medium ${s.risk.dist[1]} · high ${s.risk.dist[2]}</dd>` : ""}
      </dl>
      ${pr.llm && s.destructive.why ? `<h3>Claude's reasons</h3><ul class="reasons"><li><b class="mono">destructive</b> ${esc(s.destructive.why)}</li><li><b class="mono">needs_human</b> ${esc(s.needs_human.why)}</li><li><b class="mono">risk</b> ${esc(s.risk.why)}</li></ul>` : ""}
      <h3>${pr.llm ? "Built-in rules, for comparison" : "How the score was built"}</h3>
      ${breakdown(h, state.t)}
      ${pr.llm_error ? `<p class="warn">Claude scoring failed, so the heuristic was used: ${esc(pr.llm_error)}</p>` : ""}
      ${pr.llm && pr.llm.diff_truncated ? `<p class="warn">The diff was larger than the LLM budget; some patches were left out of its view.</p>` : ""}
    </div>
    <div>
      <h3>Who wrote it</h3>
      <ul class="reasons">${pr.ai.evidence.map(e => `<li><span class="tag ai">${esc(e.source)}</span> ${esc(e.text)}</li>`).join("") || "<li>No sign of an AI tool, so it counts as written by a person.</li>"}</ul>
      <h3>GitHub</h3>
      <dl class="kv">
        <dt>CI</dt><dd>${esc(pr.ci.state)}${pr.ci.failing.length ? `: ${esc(pr.ci.failing.join(", "))}` : ""}</dd>
        <dt>Review</dt><dd>${esc(pr.review.state.replace("_", " ").toLowerCase())}${pr.review.approvers.length ? ` (${esc(pr.review.approvers.join(", "))})` : ""}</dd>
        <dt>Mergeable</dt><dd>${esc(pr.mergeable_state)}</dd>
        <dt>Branch</dt><dd class="mono">${esc(pr.head_ref)} → ${esc(pr.base_ref)}</dd>
        <dt>Size</dt><dd class="num">${pr.changed_files} files, +${pr.additions} −${pr.deletions}</dd>
      </dl>
      <h3>Code signals</h3>
      <ul class="files">${ev || "<li>none</li>"}</ul>
    </div>
    <div>
      <h3>Files</h3>
      <ul class="files">${pr.files.slice(0, 40).map(f => `<li>${esc(f)}</li>`).join("")}${pr.files.length > 40 ? `<li>…and ${pr.files.length - 40} more</li>` : ""}</ul>
      <details><summary>PR description (${pr.body.length} chars)</summary><pre>${esc(pr.body) || "(empty)"}</pre></details>
    </div>
  </div></td></tr>`;
}

function view() {
  const t = state.t;
  const rows = DATA.prs.map(pr => ({ pr, d: decide(pr, t) }));
  const repos = [...new Set(DATA.prs.map(p => p.repo))].sort();
  const authors = [...new Set(DATA.prs.map(p => p.author))].sort();
  const sources = [...new Set(DATA.prs.flatMap(p => p.ai.evidence.map(e => e.source)))].sort();
  const scoped = rows.filter(r => (state.repo === "all" || r.pr.repo === state.repo) && (state.author === "all" || r.pr.author === state.author)
    && (state.aiSource === "all" || (state.aiSource === "ai" ? r.pr.ai.evidence.length > 0 : state.aiSource === "person" ? !r.pr.ai.evidence.length : r.pr.ai.evidence.some(e => e.source === state.aiSource))));
  const counts = Object.fromEntries(LANES.map(l => [l.id, scoped.filter(r => r.d.lane === l.id).length]));
  const ql = state.q.trim().toLowerCase();
  const laneIdx = id => LANES.findIndex(l => l.id === id);
  const keyOf = {
    lane: r => laneIdx(r.d.lane) * 10 - r.pr.scores.risk.score,
    pr: r => r.pr.key,
    destructive: r => r.pr.scores.destructive.p,
    needs_human: r => r.pr.scores.needs_human.p,
    risk: r => r.pr.scores.risk.score,
  };
  const shown = scoped
    .filter(r => !state.lane || r.d.lane === state.lane)
    .filter(r => !ql || `${r.pr.key} ${r.pr.title} ${r.pr.author} ${r.pr.signals.join(" ")}`.toLowerCase().includes(ql))
    .sort((a, b) => { const x = keyOf[state.sort.k](a), y = keyOf[state.sort.k](b); return (x > y ? 1 : x < y ? -1 : 0) * state.sort.dir; });
  const arrow = k => (state.sort.k === k ? (state.sort.dir > 0 ? " ↑" : " ↓") : "");
  const backstopOnly = scoped.filter(r => r.d.backstop && r.pr.scores.destructive.p < t.destructive).length;
  const opt = (v, cur, label = v) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(label)}</option>`;
  return { t, counts, shown, scoped, repos, authors, sources, arrow, opt, backstopOnly };
}

function redrawBody() {
  const v = view();
  document.getElementById("dyn").innerHTML = body(v.t, v.counts, v.shown, v.scoped, v.repos, v.authors, v.sources, v.arrow, v.opt);
  document.getElementById("td-v").textContent = v.t.destructive.toFixed(2);
  document.getElementById("th-v").textContent = v.t.needsHuman.toFixed(2);
  document.getElementById("tr-v").textContent = v.t.risk.toFixed(2);
  document.getElementById("bs-n").textContent = `${v.backstopOnly} PR${v.backstopOnly === 1 ? "" : "s"}`;
}

function render() {
  const head = `
  <header>
    <div>
      <h1>PR Merge Gate</h1>
      <p class="sub">Open pull requests, written by people or by AI agents, each sorted into a lane: <b>destructive</b> (does it write production data), <b>needs human</b> (does a person have to decide or run something) and <b>risk</b> (0 low to 2 high), after GitHub's own blockers. Nothing here merges, approves or comments.</p>
    </div>
    <div class="meta"><span class="ro">Read-only</span>${DATA ? `<br>scorer: ${esc(DATA.scorer)}` : ""}</div>
  </header>
  ${state.error ? `<div class="error">${esc(state.error)}</div>` : ""}
  <section class="panel" id="src" aria-label="What to scan">${SETTINGS ? sourcesPanel() : ""}</section>`;
  if (!DATA) { app.innerHTML = head + (SETTINGS ? `<p class="empty">Add your repos above, or switch to Public sample, then press Scan now.</p>${howPanel()}` : ""); return; }
  const { t, counts, shown, scoped, repos, authors, sources, arrow, opt, backstopOnly } = view();
  app.innerHTML = `${head}

  <section class="panel controls" aria-label="Thresholds">
    <div class="ctl"><label for="td">destructive cut <span id="td-v">${t.destructive.toFixed(2)}</span></label>
      <input id="td" type="range" min="0.05" max="0.95" step="0.05" value="${t.destructive}">
      <small>P(yes) at or above this sends the PR to a person to run, dry run first.</small></div>
    <div class="ctl"><label for="th">needs_human cut <span id="th-v">${t.needsHuman.toFixed(2)}</span></label>
      <input id="th" type="range" min="0.05" max="0.95" step="0.05" value="${t.needsHuman}">
      <small>P(yes) at or above this holds it for a decision or a manual step.</small></div>
    <div class="ctl"><label for="tr">risk cut <span id="tr-v">${t.risk.toFixed(2)}</span></label>
      <input id="tr" type="range" min="0.2" max="2" step="0.1" value="${t.risk}">
      <small>Expected level on low=0, medium=1, high=2. At or above needs a senior reviewer.</small></div>
    <div class="ctl">
      <label class="check" for="bs"><input id="bs" type="checkbox" ${t.backstop ? "checked" : ""}>Code backstop for destructive</label>
      <small>Also gate one-off tasks that write records, and destructive schema changes, even under the cut. Catches <span id="bs-n">${backstopOnly} PR${backstopOnly === 1 ? "" : "s"}</span> now.</small>
      <label class="check" for="rc"><input id="rc" type="checkbox" ${t.requireCi ? "checked" : ""}>Block PRs with no CI result</label>
      <button class="plain" id="reset">Reset to defaults</button>
    </div>
  </section>
  <div id="dyn" style="display:grid;gap:20px">${body(t, counts, shown, scoped, repos, authors, sources, arrow, opt)}</div>`;
}

function pageList(cur, total) {
  if (total <= 7) return [...Array(total).keys()];
  const start = Math.max(1, Math.min(cur - 1, total - 4)), end = Math.min(total - 2, Math.max(cur + 1, 3));
  const out = [0];
  if (start > 2) out.push(null); else if (start === 2) out.push(1);
  for (let n = start; n <= end; n++) out.push(n);
  if (end < total - 3) out.push(null); else if (end === total - 3) out.push(total - 2);
  out.push(total - 1);
  return out;
}

function body(t, counts, shown, scoped, repos, authors, sources, arrow, opt) {
  const per = state.perPage || shown.length || 1;
  const pages = Math.max(1, Math.ceil(shown.length / per));
  state.page = Math.min(Math.max(0, state.page), pages - 1);
  const from = state.page * per, pageRows = shown.slice(from, from + per);
  return `
  <section class="lanes" aria-label="Lanes">
    ${LANES.map(l => `<button type="button" class="lane c-${l.id}" data-lane="${l.id}" aria-pressed="${state.lane === l.id}"><span class="nm">${l.name}</span><b class="num">${counts[l.id]}</b><span>${l.hint}</span></button>`).join("")}
  </section>

  <section class="panel" aria-label="Pull requests">
    <div class="filters">
      <input id="q" type="search" placeholder="Search PR, title, author or signal" value="${esc(state.q)}" aria-label="Search">
      <select id="repo" aria-label="Repository">${opt("all", state.repo, "All repos")}${repos.map(r => opt(r, state.repo)).join("")}</select>
      <select id="author" aria-label="Author">${opt("all", state.author, "All authors")}${authors.map(a => opt(a, state.author)).join("")}</select>
      <select id="aisrc" aria-label="Written by">${opt("all", state.aiSource, "Written by anyone")}${opt("person", state.aiSource, "Written by a person")}${opt("ai", state.aiSource, "Written by AI")}${sources.map(s => opt(s, state.aiSource, "AI, by " + s)).join("")}</select>
      <span class="num" style="color:var(--muted);font-size:.88rem">${shown.length} of ${scoped.length} match${state.lane ? " · " + LANE_BY_ID[state.lane].name : ""}</span>
    </div>
    <div class="tablewrap"><table>
      <thead><tr>
        <th><button data-sort="lane">Verdict${arrow("lane")}</button></th>
        <th><button data-sort="pr">Pull request${arrow("pr")}</button></th>
        <th><button data-sort="destructive">destructive${arrow("destructive")}</button></th>
        <th><button data-sort="needs_human">needs_human${arrow("needs_human")}</button></th>
        <th><button data-sort="risk">risk${arrow("risk")}</button></th>
        <th title="CI result on the head commit, then the review state">CI / review</th><th title="Warning signs found in the changed lines. Hover a tag for its meaning; open the row for the exact lines.">Signals</th><th title="person, or the sign that an AI tool wrote it: author, description, commits, branch or label">Written by</th><th title="The tracker's next step, risk and impact for this PR, written by Claude from its own read (or the built-in rules when Claude isn't available)">Tracker</th>
      </tr></thead>
      <tbody>
        ${shown.length ? "" : `<tr><td colspan="9" class="empty">No PRs match these filters.</td></tr>`}
        ${pageRows.map(({ pr, d }) => `
          <tr class="row" data-key="${esc(pr.key)}" style="--lc:${LANE_COLOR[d.lane]}" tabindex="0" aria-expanded="${state.open === pr.key}">
            <td><span class="pill p-${d.lane}">${LANE_BY_ID[d.lane].name}</span>${d.approved ? `<br><span class="tag">approved</span>` : ""}</td>
            <td style="min-width:280px"><div class="key"><a href="${safeUrl(pr.url)}" target="_blank" rel="noopener">${esc(pr.key)}</a> · ${esc(pr.author)}</div><div class="title">${esc(pr.title)}</div></td>
            <td>${meter(pr.scores.destructive.p, 1, t.destructive, "var(--destroy)")}</td>
            <td>${meter(pr.scores.needs_human.p, 1, t.needsHuman, "var(--human)")}</td>
            <td>${meter(pr.scores.risk.score, 2, t.risk, "var(--senior)")}</td>
            <td class="mono cirev"><span>${esc(pr.ci.state)}</span><span>${esc(pr.review.state.replace("_", " ").toLowerCase())}</span></td>
            <td><div class="tags">${pr.signals.map(s => `<span class="tag" title="${esc((DATA.signal_info || {})[s] || "")}">${esc(s)}</span>`).join("")}</div></td>
            <td><div class="tags">${pr.ai.evidence.length ? [...new Set(pr.ai.evidence.map(e => e.source))].map(s => `<span class="tag ai">AI · ${esc(s)}</span>`).join("") : `<span class="tag">person</span>`}</div></td>
            <td>${pr.tracker ? `<div class="trk" title="${esc(pr.tracker.desc)}"><span class="pill m-${esc(pr.tracker.merge)}">${esc(pr.tracker.merge)}</span><span class="tmeta">risk <b>${esc(pr.tracker.risk)}</b><br>impact <b>${esc(pr.tracker.impact)}</b>${pr.tracker.source === "rules" ? "<br>by rules" : ""}</span></div>` : `<span class="muted">–</span>`}</td>
          </tr>
          ${state.open === pr.key ? detail(pr, d) : ""}`).join("")}
      </tbody>
    </table></div>
    ${shown.length ? `<nav class="pager" aria-label="Pages">
      <span class="pinfo num">Showing <b>${from + 1}–${from + pageRows.length}</b> of <b>${shown.length}</b></span>
      ${pages > 1 ? `<span class="pbtns">
        <button type="button" class="pbtn" data-page="0" ${state.page === 0 ? "disabled" : ""} title="First page" aria-label="First page">«</button>
        <button type="button" class="pbtn wide" data-page="${state.page - 1}" ${state.page === 0 ? "disabled" : ""} aria-label="Previous page">‹ Previous</button>
        ${pageList(state.page, pages).map(n => n === null ? `<span class="pgap" aria-hidden="true">…</span>` : `<button type="button" class="pbtn num${n === state.page ? " cur" : ""}" data-page="${n}" ${n === state.page ? 'aria-current="page"' : ""} aria-label="Page ${n + 1}">${n + 1}</button>`).join("")}
        <button type="button" class="pbtn wide" data-page="${state.page + 1}" ${state.page >= pages - 1 ? "disabled" : ""} aria-label="Next page">Next ›</button>
        <button type="button" class="pbtn" data-page="${pages - 1}" ${state.page >= pages - 1 ? "disabled" : ""} title="Last page" aria-label="Last page">»</button>
      </span>` : ""}
      <label class="psize">Rows per page <select id="perpage">${[10, 25, 50, 100, 0].map(n => `<option value="${n}"${state.perPage === n ? " selected" : ""}>${n || "All"}</option>`).join("")}</select></label>
    </nav>` : ""}
  </section>

  ${howPanel()}

  <section class="two">
    <div class="panel policy">
      <h2>Decision order</h2>
      <ol>
        <li><b class="c-blocked">Blocked</b> when CI fails, is still running or never ran; changes are requested; the PR is a draft; it conflicts with its base; or an added line looks like a secret.</li>
        <li><b class="c-destructive">Destructive</b> when the destructive P(yes) reaches the cut, or the code backstop fires. A person runs it on production, dry run first.</li>
        <li><b class="c-needs_human">Needs human</b> when needs_human P(yes) reaches the cut: a product, finance or scope call, a deploy order, or a script to run.</li>
        <li><b class="c-senior">Senior review</b> when the risk score reaches the cut.</li>
        <li><b class="c-safe">Safe to merge</b> otherwise. An unapproved PR still needs one review.</li>
      </ol>
      <p class="sub" style="font-size:.88rem">The first matching lane wins; the row lists every reason that fired. CI, reviews and conflicts come from GitHub. Code signals come from the diff. The three scores come from the heuristic, or from Claude when a Claude option is picked under <i>Scores</i>. Claude reads the description and the diff and is told to trust the diff over the description.</p>
    </div>
    ${qualityPanel(scoped)}
  </section>

  <section class="panel q">
    <h2>Questions ${esc(scorerName())} answered</h2>
    ${Object.entries(DATA.questions).map(([k, v]) => `<div><b class="mono">${esc(k)}</b> <span class="tag">${esc(v.type)}</span><br>${esc(v.text)}<br><small style="color:var(--muted)">${Object.entries(v.criteria).map(([a, b]) => `${esc(a)}: ${esc(b)}`).join(" · ")}</small></div>`).join("")}
  </section>`;
}

function auc(prs, score, isPos) {
  const pos = prs.filter(isPos).map(score), neg = prs.filter(p => !isPos(p)).map(score);
  if (!pos.length || !neg.length) return { auc: null, pos: pos.length, n: prs.length };
  let s = 0;
  pos.forEach(p => neg.forEach(n => { s += p > n ? 1 : p === n ? 0.5 : 0; }));
  return { auc: s / (pos.length * neg.length), pos: pos.length, n: prs.length };
}

function matrix(prs, rowOf, colOf) {
  const cm = LEVELS.map(a => LEVELS.map(b => prs.filter(p => rowOf(p) === a && colOf(p) === b).length));
  const agree = cm.reduce((s, row, i) => s + row[i], 0), total = cm.flat().reduce((s, v) => s + v, 0);
  return { cm, agree, total };
}

function matrixTable(m, rowName, colName) {
  return `<div class="tablewrap"><table class="cm">
    <thead><tr><th>${esc(rowName)} ↓ / ${esc(colName)} →</th>${LEVELS.map(l => `<th>${l}</th>`).join("")}</tr></thead>
    <tbody>${LEVELS.map((a, i) => `<tr><th>${a}</th>${m.cm[i].map((v, j) => `<td class="${i === j ? "diag" : ""}">${v}</td>`).join("")}</tr>`).join("")}</tbody>
  </table></div>`;
}

function qualityPanel(scoped) {
  const prs = scoped.map(r => r.pr);
  const tracked = prs.filter(p => p.tracker);
  const tRisk = p => (p.tracker.risk === "med" ? "medium" : p.tracker.risk);
  const name = scorerName();
  const verdict = (a, n) => (a == null ? "" : n < 10 ? "Too few PRs to trust yet." : a >= 0.75 ? "Useful signal." : a >= 0.65 ? "Weak signal: keep a person in the loop." : "Near chance: don't rely on it alone.");
  const quality = [
    { k: "destructive", label: "one-off tasks that write records, read from the diff", empty: "No PRs in view.", noYes: "None of these PRs is a one-off script that writes records, so there is nothing for the score to pick out. It is measured once a scan finds one.", noNo: "Every PR here is a one-off script that writes records, so there is nothing to compare it with.", ...auc(prs, p => p.scores.destructive.p, p => p.signals.includes("one_off_task") && p.signals.includes("prod_write")) },
    { k: "needs_human", label: "PRs the tracker puts on hold", empty: "No tracker entries yet: run a scan.", noYes: "The tracker has no PR on hold here, so there is nothing for the score to pick out.", noNo: "The tracker puts every PR here on hold, so there is nothing to compare with.", ...auc(tracked, p => p.scores.needs_human.p, p => p.tracker.merge === "hold") },
    { k: "risk", label: "PRs the tracker rates medium or high risk", empty: "No tracker entries yet: run a scan.", noYes: "The tracker rates every PR here low risk, so there is nothing for the score to pick out.", noNo: "The tracker rates no PR here low risk, so there is nothing to compare with.", ...auc(tracked, p => p.scores.risk.score, p => p.tracker.risk !== "low") },
  ];
  const mine = matrix(tracked, tRisk, p => levelOf(p.scores.risk.score));
  const fromClaude = tracked.filter(p => p.tracker.source === "claude").length;
  const same = name !== "Claude" && fromClaude === 0;
  const both = prs.filter(p => p.llm);
  const vsRules = matrix(both, p => levelOf(p.heuristic.risk.score), p => levelOf(p.llm.risk.score));
  return `<div class="panel">
    <h2>Can you trust the scores?</h2>
    <dl class="kv num">
      ${quality.map(q => `<dt class="mono">${q.k}</dt><dd>${q.auc == null
        ? `<b>Not measured yet.</b> ${q.n === 0 ? q.empty : q.pos === 0 ? q.noYes : q.noNo}`
        : `<b>${q.auc.toFixed(2)}</b> AUC against ${esc(q.label)} (${q.pos} of ${q.n}). ${verdict(q.auc, q.n)}`}</dd>`).join("")}
    </dl>
    <p class="hint">Each line needs PRs on both sides, some yes and some no, to measure anything. AUC is the chance that a PR with the label scores higher than one without: 1.0 is perfect, 0.5 is a coin flip. The tracker and the diff signal are a second opinion, not ground truth.</p>
    <p class="hint">Tracker entries in view: ${fromClaude} from Claude, ${tracked.length - fromClaude} from the built-in rules.${same ? " Both the scores and the tracker come from the built-in rules here, so they agree by design: turn Claude on to get an independent tracker." : ""}</p>
    <h2 class="gap">${name === "Claude" ? "Claude" : "Built-in rules"} risk vs tracker risk</h2>
    ${mine.total ? `${matrixTable(mine, "tracker", name === "Claude" ? "Claude" : "rules")}
      <p class="hint num">${name === "Claude" ? "Claude's scores" : "The built-in rules"} agree with the tracker on ${mine.agree} of ${mine.total} PRs in the current filter (${Math.round((100 * mine.agree) / mine.total)}%). Where they differ, open the row to compare.</p>`
      : `<p class="hint">No tracker entries yet. Run a scan to fill them in.</p>`}
    ${both.length ? `<h2 class="gap">Claude risk vs built-in rules</h2>${matrixTable(vsRules, "rules", "Claude")}
      <p class="hint num">They agree on ${vsRules.agree} of ${vsRules.total} PRs. Where they differ, open the row: Claude's reasons say what it saw in the diff.</p>` : ""}
  </div>`;
}

function update(patch) {
  state.t = { ...state.t, ...patch }; saveThresholds(); redrawBody();
  const how = document.getElementById("how");
  if (how) how.innerHTML = howItWorks();
}

app.addEventListener("input", e => {
  const id = e.target.id;
  if (id === "td") update({ destructive: +e.target.value });
  else if (id === "th") update({ needsHuman: +e.target.value });
  else if (id === "tr") update({ risk: +e.target.value });
  else if (id === "q") { state.q = e.target.value; state.page = 0; redrawBody(); const q = document.getElementById("q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
});
app.addEventListener("change", e => {
  const id = e.target.id;
  if (e.target.hasAttribute("data-sample")) { saveSources().catch(err => { STATUS = { phase: "error", error: err.message }; document.getElementById("scanstat").innerHTML = scanText(); }); return; }
  if (id.startsWith("s-")) { saveSources().catch(err => { STATUS = { phase: "error", error: err.message }; document.getElementById("scanstat").innerHTML = scanText(); }); return; }
  if (id === "bs") update({ backstop: e.target.checked });
  else if (id === "rc") update({ requireCi: e.target.checked });
  else if (id === "repo") { state.repo = e.target.value; state.page = 0; redrawBody(); }
  else if (id === "author") { state.author = e.target.value; state.page = 0; redrawBody(); }
  else if (id === "perpage") { state.perPage = +e.target.value; state.page = 0; localStorage.setItem("pr-merge-gate:perPage", e.target.value); redrawBody(); }
  else if (id === "aisrc") { state.aiSource = e.target.value; state.page = 0; redrawBody(); }
});
function toggleRow(key) { state.open = state.open === key ? null : key; redrawBody(); }
app.addEventListener("click", async e => {
  if (e.target.closest("a")) return;
  const lane = e.target.closest("[data-lane]");
  if (lane) { state.lane = state.lane === lane.dataset.lane ? null : lane.dataset.lane; state.page = 0; return redrawBody(); }
  const pg = e.target.closest("[data-page]");
  if (pg && !pg.disabled) { state.page = +pg.dataset.page; state.open = null; redrawBody(); document.querySelector('[aria-label="Pull requests"]').scrollIntoView({ block: "start" }); return; }
  const sort = e.target.closest("[data-sort]");
  if (sort) { const k = sort.dataset.sort; state.sort = { k, dir: state.sort.k === k ? -state.sort.dir : (k === "lane" || k === "pr" ? 1 : -1) }; state.page = 0; return redrawBody(); }
  if (e.target.id === "reset") { localStorage.removeItem(STORE); state.t = { ...DEFAULT_THRESHOLDS, ...DATA.thresholds }; return render(); }
  const mode = e.target.closest("[data-mode]");
  if (mode && mode.dataset.mode !== SETTINGS.mode) {
    try { await saveSources({ mode: mode.dataset.mode }); } catch (err) { STATUS = { phase: "error", error: err.message }; }
    return redrawSources();
  }
  if (e.target.id === "scan") return startScan();
  const row = e.target.closest("tr.row");
  if (row) toggleRow(row.dataset.key);
});
app.addEventListener("keydown", e => {
  const row = e.target.closest && e.target.closest("tr.row");
  if (row && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleRow(row.dataset.key); }
});

app.addEventListener("toggle", e => { if (e.target.id === "how") localStorage.setItem(HOW, e.target.open ? "open" : "closed"); }, true);

load().then(() => { render(); if (STATUS.running) poll(); }, err => { state.error = err.message; render(); });
