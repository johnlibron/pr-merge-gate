const rx = (s, flags = "im") => new RegExp(s, flags);

export function detectAi(pr, detect) {
  const evidence = [];
  const authorHit = (detect.authors || []).find(p => rx(p, "i").test(pr.author));
  if (authorHit) evidence.push({ source: "author", text: `author ${pr.author} is an AI agent` });

  const bodyHit = (detect.bodyMarkers || []).find(p => rx(p).test(pr.body || ""));
  if (bodyHit) evidence.push({ source: "body", text: `PR body has an AI marker: "${bodyHit.replace(/\\/g, "")}"` });

  const trailer = (detect.commitTrailers || []);
  const aiCommits = (pr.commits || []).filter(c => trailer.some(p => rx(p).test(c.message)));
  if (aiCommits.length) evidence.push({ source: "commits", text: `${aiCommits.length} of ${pr.commits.length} commits carry an AI co-author or prefix` });

  const prefix = (detect.branchPrefixes || []).find(p => (pr.head_ref || "").toLowerCase().startsWith(p.toLowerCase()));
  if (prefix) evidence.push({ source: "branch", text: `branch starts with ${prefix}` });

  const labels = (pr.labels || []).map(l => l.toLowerCase());
  const label = (detect.labels || []).find(l => labels.includes(l.toLowerCase()));
  if (label) evidence.push({ source: "label", text: `labelled ${label}` });

  const share = pr.commits && pr.commits.length ? aiCommits.length / pr.commits.length : 0;
  return { isAi: evidence.length > 0, evidence, aiCommitShare: share };
}
