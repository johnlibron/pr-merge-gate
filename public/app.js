import { decide, LANES, DEFAULT_THRESHOLDS } from "/lib/gate.js";

const app = document.getElementById("app");
const LANE_BY_ID = Object.fromEntries(LANES.map(l => [l.id, l]));
const LANE_COLOR = { blocked: "var(--block)", destructive: "var(--destroy)", needs_human: "var(--human)", senior: "var(--senior)", safe: "var(--safe)" };
const STORE = "pr-merge-gate:thresholds";

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = u => (/^https:\/\//.test(u || "") ? esc(u) : "#");

let DATA = null;
const state = { t: null, lane: null, q: "", repo: "all", author: "all", aiSource: "all", sort: { k: "lane", dir: 1 }, open: null, scanning: false, error: null };

function loadThresholds(fromReport) {
  try { const s = JSON.parse(localStorage.getItem(STORE)); if (s) return { ...DEFAULT_THRESHOLDS, ...fromReport, ...s }; } catch {}
  return { ...DEFAULT_THRESHOLDS, ...fromReport };
}
const saveThresholds = () => localStorage.setItem(STORE, JSON.stringify(state.t));

async function load() {
  const res = await fetch("/api/gate");
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || res.statusText);
  DATA = body;
  state.t ||= loadThresholds(DATA.thresholds);
}

function meter(value, max, cut, color) {
  const pct = Math.max(0, Math.min(1, value / max)) * 100, cpct = Math.max(0, Math.min(1, cut / max)) * 100;
  return `<div class="meter" title="${value.toFixed(3)} (cut ${cut.toFixed(2)})"><div class="bar" style="--mc:${color}"><i style="width:${pct}%"></i><s style="left:calc(${cpct}% - 1px)"></s></div><span class="num mono${value >= cut ? " hot" : ""}">${value.toFixed(2)}</span></div>`;
}

function detail(pr, d) {
  const s = pr.scores, h = pr.heuristic;
  const runs = x => (x.runs ? x.runs.join(" · ") + " → " : "");
  const ev = Object.entries(pr.signal_evidence || {}).map(([k, v]) => `<li><b class="mono">${esc(k)}</b>: ${esc(v.slice(0, 3).join(" | "))}${v.length > 3 ? ` (+${v.length - 3})` : ""}</li>`).join("");
  return `<tr class="detail"><td colspan="8"><div class="dgrid">
    <div>
      <h3>Why this lane</h3>
      <ul class="reasons">${d.reasons.map(r => `<li><span class="pill p-${r.lane}">${LANE_BY_ID[r.lane].name}</span> ${esc(r.text)}</li>`).join("")}</ul>
      <h3>Scores (${esc(s.source)})</h3>
      <dl class="kv mono">
        <dt>destructive</dt><dd>${runs(s.destructive)}${s.destructive.p}</dd>
        <dt>needs_human</dt><dd>${runs(s.needs_human)}${s.needs_human.p}</dd>
        <dt>risk</dt><dd>${runs(s.risk)}${s.risk.score} (${esc(s.risk.level)})</dd>
      </dl>
      ${pr.llm ? `<h3>Heuristic, for comparison</h3><dl class="kv mono"><dt>destructive</dt><dd>${h.destructive.p}</dd><dt>needs_human</dt><dd>${h.needs_human.p}</dd><dt>risk</dt><dd>${h.risk.score}</dd></dl>` : ""}
      ${pr.llm_error ? `<p class="warn">Claude scoring failed, so the heuristic was used: ${esc(pr.llm_error)}</p>` : ""}
      ${pr.llm && pr.llm.diff_truncated ? `<p class="warn">The diff was larger than the LLM budget; some patches were left out of its view.</p>` : ""}
    </div>
    <div>
      <h3>Why it counts as AI-written</h3>
      <ul class="reasons">${pr.ai.evidence.map(e => `<li><span class="tag ai">${esc(e.source)}</span> ${esc(e.text)}</li>`).join("") || "<li>not detected as AI (scanned with --all)</li>"}</ul>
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
    && (state.aiSource === "all" || r.pr.ai.evidence.some(e => e.source === state.aiSource)));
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
  if (state.error && !DATA) {
    app.innerHTML = `<header><div><h1>AI PR Merge Gate</h1></div></header><div class="error">${esc(state.error)}</div>`;
    return;
  }
  const { t, counts, shown, scoped, repos, authors, sources, arrow, opt, backstopOnly } = view();
  app.innerHTML = `
  <header>
    <div>
      <h1>AI PR Merge Gate</h1>
      <p class="sub">Every open pull request written by an AI agent, sorted into a lane: <b>destructive</b> (does it write production data), <b>needs human</b> (does a person have to decide or run something) and <b>risk</b> (0 low to 2 high), after GitHub's own blockers. Move the cuts to see which PRs change lanes. Nothing here merges, approves or comments.</p>
    </div>
    <div class="meta">
      <span class="ro">Read-only</span><br>
      scanned ${esc(DATA.generated_at.replace("T", " ").slice(0, 16))} UTC<br>
      scorer: ${esc(DATA.scorer)}<br>
      ${DATA.prs.length} ${DATA.ai_only ? "AI-written" : ""} of ${DATA.scanned} open PRs · ${esc(DATA.source)}<br>
      ${DATA.can_rescan ? `<button class="plain" id="rescan" ${state.scanning ? "disabled" : ""}>${state.scanning ? "Scanning…" : "Rescan"}</button>` : ""}
    </div>
  </header>
  ${state.error ? `<div class="error">${esc(state.error)}</div>` : ""}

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
      <label class="check" for="bs"><input id="bs" type="checkbox" ${t.backstop ? "checked" : ""}><span style="font-family:var(--f-body);color:var(--ink)">Code backstop for destructive</span></label>
      <small>Also gate one-off tasks that write records, and destructive schema changes, even under the cut. Catches <span id="bs-n">${backstopOnly} PR${backstopOnly === 1 ? "" : "s"}</span> now.</small>
      <label class="check" for="rc"><input id="rc" type="checkbox" ${t.requireCi ? "checked" : ""}><span style="font-family:var(--f-body);color:var(--ink)">Block PRs with no CI result</span></label>
      <button class="plain" id="reset">Reset to defaults</button>
    </div>
  </section>
  <div id="dyn" style="display:grid;gap:20px">${body(t, counts, shown, scoped, repos, authors, sources, arrow, opt)}</div>`;
}

function body(t, counts, shown, scoped, repos, authors, sources, arrow, opt) {
  return `
  <section class="lanes" aria-label="Lanes">
    ${LANES.map(l => `<button type="button" class="lane c-${l.id}" data-lane="${l.id}" aria-pressed="${state.lane === l.id}"><span class="nm">${l.name}</span><b class="num">${counts[l.id]}</b><span>${l.hint}</span></button>`).join("")}
  </section>

  <section class="panel" aria-label="Pull requests">
    <div class="filters">
      <input id="q" type="search" placeholder="Search PR, title, author or signal" value="${esc(state.q)}" aria-label="Search">
      <select id="repo" aria-label="Repository">${opt("all", state.repo, "All repos")}${repos.map(r => opt(r, state.repo)).join("")}</select>
      <select id="author" aria-label="Author">${opt("all", state.author, "All authors")}${authors.map(a => opt(a, state.author)).join("")}</select>
      <select id="aisrc" aria-label="AI evidence">${opt("all", state.aiSource, "Any AI evidence")}${sources.map(s => opt(s, state.aiSource, "AI by " + s)).join("")}</select>
      <span class="num" style="color:var(--muted);font-size:.88rem">${shown.length} of ${scoped.length} shown${state.lane ? " · " + LANE_BY_ID[state.lane].name : ""}</span>
    </div>
    <div class="tablewrap"><table>
      <thead><tr>
        <th><button data-sort="lane">Verdict${arrow("lane")}</button></th>
        <th><button data-sort="pr">Pull request${arrow("pr")}</button></th>
        <th><button data-sort="destructive">destructive${arrow("destructive")}</button></th>
        <th><button data-sort="needs_human">needs_human${arrow("needs_human")}</button></th>
        <th><button data-sort="risk">risk${arrow("risk")}</button></th>
        <th>CI / review</th><th>Signals</th><th>AI by</th>
      </tr></thead>
      <tbody>
        ${shown.length ? "" : `<tr><td colspan="8" class="empty">No PRs match these filters.</td></tr>`}
        ${shown.map(({ pr, d }) => `
          <tr class="row" data-key="${esc(pr.key)}" style="--lc:${LANE_COLOR[d.lane]}" tabindex="0" aria-expanded="${state.open === pr.key}">
            <td><span class="pill p-${d.lane}">${LANE_BY_ID[d.lane].name}</span>${d.approved ? `<br><span class="tag">approved</span>` : ""}</td>
            <td style="min-width:280px"><div class="key"><a href="${safeUrl(pr.url)}" target="_blank" rel="noopener">${esc(pr.key)}</a> · ${esc(pr.author)}</div><div class="title">${esc(pr.title)}</div></td>
            <td>${meter(pr.scores.destructive.p, 1, t.destructive, "var(--destroy)")}</td>
            <td>${meter(pr.scores.needs_human.p, 1, t.needsHuman, "var(--human)")}</td>
            <td>${meter(pr.scores.risk.score, 2, t.risk, "var(--senior)")}</td>
            <td class="mono">${esc(pr.ci.state)}<br>${esc(pr.review.state.replace("_", " ").toLowerCase())}</td>
            <td><div class="tags">${pr.signals.map(s => `<span class="tag">${esc(s)}</span>`).join("")}</div></td>
            <td><div class="tags">${[...new Set(pr.ai.evidence.map(e => e.source))].map(s => `<span class="tag ai">${esc(s)}</span>`).join("")}</div></td>
          </tr>
          ${state.open === pr.key ? detail(pr, d) : ""}`).join("")}
      </tbody>
    </table></div>
  </section>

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
      <p class="sub" style="font-size:.88rem">The first matching lane wins; the row lists every reason that fired. CI, reviews and conflicts come from GitHub. Code signals come from the diff. The three scores come from the heuristic, or from Claude when the scan ran with <code>--llm</code>, which reads the description and the diff and is told to trust the diff over the description.</p>
    </div>
    <div class="panel q">
      <h2>The three questions</h2>
      ${Object.entries(DATA.questions).map(([k, v]) => `<div><b class="mono">${esc(k)}</b> <span class="tag">${esc(v.type)}</span><br>${esc(v.text)}<br><small style="color:var(--muted)">${Object.entries(v.criteria).map(([a, b]) => `${esc(a)}: ${esc(b)}`).join(" · ")}</small></div>`).join("")}
    </div>
  </section>`;
}

function update(patch) { state.t = { ...state.t, ...patch }; saveThresholds(); redrawBody(); }

app.addEventListener("input", e => {
  const id = e.target.id;
  if (id === "td") update({ destructive: +e.target.value });
  else if (id === "th") update({ needsHuman: +e.target.value });
  else if (id === "tr") update({ risk: +e.target.value });
  else if (id === "q") { state.q = e.target.value; redrawBody(); const q = document.getElementById("q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
});
app.addEventListener("change", e => {
  const id = e.target.id;
  if (id === "bs") update({ backstop: e.target.checked });
  else if (id === "rc") update({ requireCi: e.target.checked });
  else if (id === "repo") { state.repo = e.target.value; redrawBody(); }
  else if (id === "author") { state.author = e.target.value; redrawBody(); }
  else if (id === "aisrc") { state.aiSource = e.target.value; redrawBody(); }
});
function toggleRow(key) { state.open = state.open === key ? null : key; redrawBody(); }
app.addEventListener("click", async e => {
  if (e.target.closest("a")) return;
  const lane = e.target.closest("[data-lane]");
  if (lane) { state.lane = state.lane === lane.dataset.lane ? null : lane.dataset.lane; return redrawBody(); }
  const sort = e.target.closest("[data-sort]");
  if (sort) { const k = sort.dataset.sort; state.sort = { k, dir: state.sort.k === k ? -state.sort.dir : (k === "lane" || k === "pr" ? 1 : -1) }; return redrawBody(); }
  if (e.target.id === "reset") { localStorage.removeItem(STORE); state.t = { ...DEFAULT_THRESHOLDS, ...DATA.thresholds }; return render(); }
  if (e.target.id === "rescan") {
    state.scanning = true; state.error = null; render();
    try {
      const res = await fetch("/api/scan", { method: "POST" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || res.statusText);
      await load();
    } catch (err) { state.error = `Rescan failed: ${err.message}`; }
    state.scanning = false; return render();
  }
  const row = e.target.closest("tr.row");
  if (row) toggleRow(row.dataset.key);
});
app.addEventListener("keydown", e => {
  const row = e.target.closest && e.target.closest("tr.row");
  if (row && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleRow(row.dataset.key); }
});

load().then(render, err => { state.error = err.message; render(); });
