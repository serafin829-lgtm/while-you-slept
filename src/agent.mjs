/**
 * While You Slept — the agent loop.
 *
 * One sweep:
 *   1. Ask GitHub, through the Sprites connector, who I am and what is waiting on me
 *      (review requests, assignments, mentions), plus my recently active repos and their open PRs.
 *   2. Ask Box, if connected, what changed in my files.
 *   3. Compare with the previous sweep stored on the Sprite's disk: new, still waiting, cleared.
 *   4. Check promises I made ("I'll review this") against what GitHub shows now.
 *   5. Optionally ask a model through the OpenRouter connector to write the morning note.
 *      The model only writes prose from facts already computed; it never decides priority.
 *   6. Save everything to SQLite on the durable disk.
 */
import { auditKeys, isPublicRepo, validRepo } from "./connectors.mjs";
import { join } from "node:path";

const HOUR = 3600_000;

function hoursSince(iso, now = Date.now()) {
  if (!iso) return null;
  return Math.max(0, (now - new Date(iso).getTime()) / HOUR);
}

function repoOf(item) {
  if (item.repository?.full_name) return item.repository.full_name;
  const m = String(item.repository_url || item.html_url || "").match(/repos\/([^/]+\/[^/]+)/) || String(item.html_url || "").match(/github\.com\/([^/]+\/[^/]+)/);
  return m ? m[1] : "unknown/unknown";
}

export function scoreItem(item, now = Date.now()) {
  const waited = hoursSince(item.since, now) ?? 0;
  let score = Math.min(40, waited * 1.2);
  const reasons = [];
  if (item.kind === "review") { score += 35; reasons.push("someone is blocked on your review"); }
  if (item.kind === "assigned") { score += 25; reasons.push("assigned to you"); }
  if (item.kind === "mention") { score += 15; reasons.push("you were mentioned"); }
  if (item.kind === "box") { score += 10; reasons.push("file changed in Box"); }
  if (item.draft) { score -= 15; reasons.push("draft"); }
  if (waited >= 48) reasons.push(`waiting ${Math.round(waited / 24)} days`);
  else if (waited >= 1) reasons.push(`waiting ${Math.round(waited)} h`);
  if (item.promised) { score += 20; reasons.push("you promised to handle it"); }
  return { score: Math.round(score), reasons };
}

export class Agent {
  constructor({ registry, store, mode = process.env.WYS_MODE || "live", appDir, publicDemo = false }) {
    this.publicDemo = publicDemo;
    this.registry = registry;
    this.store = store;
    this.mode = mode; // "live" never substitutes sample data; "demo" is explicit and labelled
    this.appDir = appDir;
    this.running = null;
    this.bootedAt = new Date().toISOString();
  }

  async sweep(trigger = "manual") {
    if (this.running) return this.running;
    this.running = this.#sweep(trigger).finally(() => { this.running = null; });
    return this.running;
  }

  async #sweep(trigger) {
    const startedAt = new Date().toISOString();
    const now = Date.now();
    const sources = {};
    const items = [];
    const notes = [];

    // ---- GitHub
    let login = null;
    try {
      const gh = await this.#github(now);
      login = gh.login;
      items.push(...gh.items);
      sources.github = { state: gh.state, login: gh.login, calls: gh.calls, repos: gh.repos };
    } catch (err) {
      sources.github = { state: err.code === "NOT_CONNECTED" ? "not-connected" : "error", error: err.message, status: err.status || null };
    }

    // ---- Box
    if (this.publicDemo) {
      sources.box = { state: "disabled", detail: "Box files are not shown in the public demo" };
    } else try {
      const box = await this.#box(now);
      items.push(...box.items);
      sources.box = { state: box.state, calls: box.calls };
    } catch (err) {
      sources.box = { state: err.code === "NOT_CONNECTED" ? "not-connected" : "error", error: err.message, status: err.status || null };
    }

    if (this.mode === "demo" && sources.github.state !== "live" && sources.box.state !== "live") {
      const demo = demoData(now);
      items.push(...demo.items);
      sources.github = { state: "demo", login: "demo-user", repos: demo.repos };
      sources.box = { state: "demo" };
      notes.push("Demo mode: sample data, clearly labelled. Not a connector result.");
    }

    // ---- promises
    const promises = this.publicDemo ? [] : await this.#checkPromises(login, sources.github.state);

    // ---- decisions remembered on disk
    const decisions = this.publicDemo ? {} : this.store.decisions();
    for (const it of items) {
      const d = decisions[it.key];
      if (d) { it.decision = d.decision; it.decisionNote = d.note; }
      const p = promises.find((p) => p.status === "open" && `${p.repo}#${p.number}` === `${it.repo}#${it.number}`);
      if (p) it.promised = true;
      Object.assign(it, scoreItem(it, now));
    }

    // ---- diff against previous sweep
    let prev = this.store.latestSweep();
    if (this.publicDemo && prev && !(await this.canShow(prev))) prev = null;
    const prevKeys = new Map((prev?.items || []).map((i) => [i.key, i]));
    const curKeys = new Set(items.map((i) => i.key));
    for (const it of items) it.change = prevKeys.has(it.key) ? "still" : prev ? "new" : "first";
    const cleared = (prev?.items || []).filter((i) => !curKeys.has(i.key)).map((i) => ({ key: i.key, title: i.title, repo: i.repo, url: i.url, kind: i.kind }));

    const visible = items.filter((i) => i.decision !== "dismissed");
    visible.sort((a, b) => b.score - a.score);

    const headline = this.#headline(visible, cleared, prev, sources);
    let note = null;
    let noteSource = "deterministic";
    const or = this.publicDemo ? { connected: false } : await this.registry.resolve("openrouter");
    if (or.connected && sources.github.state === "live") {
      try {
        note = await this.#modelNote(headline, visible.slice(0, 6));
        if (note) noteSource = "live:sprites-connector/openrouter";
      } catch (err) {
        notes.push("OpenRouter connector call failed: " + err.message);
      }
    }
    sources.openrouter = { state: this.publicDemo ? "disabled" : or.connected ? (noteSource.startsWith("live") ? "live" : "connected-unused") : "not-connected" };

    let audit = await auditKeys({ dirs: [this.appDir, join(process.env.HOME || "/home/sprite", ".config"), "/data"].filter(Boolean) });
    if (this.publicDemo) {
      audit = {
        clean: audit.clean,
        findings: audit.findings.map((f) => ({ where: f.where, kind: f.kind || "provider credential" })),
        checked: { envVars: audit.checked.envVars, files: audit.checked.files },
        note: audit.note,
      };
    }

    const result = {
      ...(this.publicDemo ? { publicScope: true } : {}),
      startedAt,
      finishedAt: new Date().toISOString(),
      trigger,
      mode: this.mode,
      headline,
      note,
      noteSource,
      notes,
      sources,
      items: visible,
      dismissed: items.filter((i) => i.decision === "dismissed").map((i) => ({ key: i.key, title: i.title })),
      cleared,
      promises,
      counts: {
        total: visible.length,
        new: visible.filter((i) => i.change === "new").length,
        reviews: visible.filter((i) => i.kind === "review").length,
        cleared: cleared.length,
      },
      evidence: this.registry.calls.slice(0, 25),
      audit,
      previousSweepAt: prev?.finishedAt || null,
    };
    result.startWith = visible.length ? { title: visible[0].title, repo: visible[0].repo, url: visible[0].url } : null;
    result.id = this.store.saveSweep(result);
    this.store.log("sweep", `${trigger}: ${headline}`);
    return result;
  }

  async #github(now) {
    const reg = this.registry;
    const before = reg.calls.length;
    const pub = this.publicDemo;
    const scope = pub ? " is:public" : "";
    const me = await reg.call("github", "user");
    const login = me.login;
    const [review, assigned, mentions, repos] = await Promise.all([
      reg.call("github", `search/issues?q=${encodeURIComponent(`is:open is:pr review-requested:${login} archived:false${scope}`)}&per_page=20`),
      reg.call("github", `search/issues?q=${encodeURIComponent(`is:open assignee:${login} archived:false${scope}`)}&per_page=20`),
      reg.call("github", `search/issues?q=${encodeURIComponent(`is:open mentions:${login} archived:false${scope}`)}&per_page=20`),
      reg.call("github", pub ? "user/repos?visibility=public&sort=pushed&per_page=100" : "user/repos?sort=pushed&per_page=8"),
    ]);
    const items = [];
    const seen = new Set();
    const allowed = new Set();
    if (pub) {
      for (const r of Array.isArray(repos) ? repos : []) {
        if (validRepo(r?.full_name)) {
          const yes = isPublicRepo(r);
          reg.rememberVisibility(r.full_name, yes);
          if (yes) allowed.add(r.full_name.toLowerCase());
        }
      }
      const candidates = [...(review.items || []), ...(assigned.items || []), ...(mentions.items || [])].map(repoOf);
      const unknown = [...new Set(candidates)].filter((r) => validRepo(r) && !allowed.has(r.toLowerCase())).slice(0, 20);
      const checks = await Promise.all(unknown.map(async (r) => [r, await reg.repoIsPublic(r, { fresh: true })]));
      for (const [r, yes] of checks) if (yes) allowed.add(r.toLowerCase());
    }
    const push = (raw, kind) => {
      const repo = repoOf(raw);
      if (pub && !allowed.has(repo.toLowerCase())) return;
      const key = `gh:${repo}#${raw.number}`;
      if (seen.has(key)) return;
      seen.add(key);
      items.push({
        key, kind, source: "github", repo, number: raw.number,
        title: raw.title, url: raw.html_url,
        author: raw.user?.login || null,
        draft: Boolean(raw.draft),
        since: raw.updated_at || raw.created_at,
        createdAt: raw.created_at,
        isPr: Boolean(raw.pull_request) || /\/pull\//.test(raw.html_url || ""),
      });
    };
    for (const r of review.items || []) push(r, "review");
    for (const r of assigned.items || []) push(r, "assigned");
    for (const r of mentions.items || []) push(r, "mention");

    // Open PRs in my own recently pushed repos that are not mine and not drafts: people waiting on the owner.
    const own = (Array.isArray(repos) ? repos : []).filter((r) => !r.fork && !r.archived && (!pub || (isPublicRepo(r) && validRepo(r.full_name)))).slice(0, 5);
    const prLists = await Promise.all(own.map((r) =>
      reg.call("github", `repos/${r.full_name}/pulls?state=open&per_page=10`).then((prs) => ({ repo: r.full_name, prs })).catch(() => ({ repo: r.full_name, prs: [] }))
    ));
    for (const { repo, prs } of prLists) {
      for (const pr of prs) {
        if (pr.user?.login === login) continue;
        const key = `gh:${repo}#${pr.number}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          key, kind: "review", source: "github", repo, number: pr.number, title: pr.title, url: pr.html_url,
          author: pr.user?.login || null, draft: Boolean(pr.draft), since: pr.updated_at || pr.created_at, createdAt: pr.created_at, isPr: true,
          inMyRepo: true,
        });
      }
    }
    return {
      state: "live",
      login,
      calls: reg.calls.length - before,
      items,
      repos: own.map((r) => ({ name: r.full_name, pushedAt: r.pushed_at, openIssues: r.open_issues_count })),
    };
  }

  async canShow(sweep) {
    if (!sweep || !sweep.publicScope) return false;
    const repos = new Set([
      ...(sweep.sources?.github?.repos || []).map((r) => r.name),
      ...(sweep.items || []).map((i) => i.repo),
      ...(sweep.cleared || []).map((i) => i.repo),
    ]);
    const checks = await Promise.all([...repos].map((r) => this.registry.repoIsPublic(r)));
    return checks.every(Boolean);
  }

  async #box(now) {
    const reg = this.registry;
    const before = reg.calls.length;
    const folder = await reg.call("box", "2.0/folders/0/items?limit=30&fields=id,name,modified_at,size,type,modified_by");
    const items = (folder.entries || [])
      .filter((e) => e.type === "file")
      .filter((e) => (hoursSince(e.modified_at, now) ?? 999) <= 24 * 7)
      .map((e) => ({
        key: `box:${e.id}:${e.modified_at}`,
        kind: "box", source: "box", repo: "Box", number: null,
        title: e.name, url: `https://app.box.com/file/${e.id}`,
        since: e.modified_at, sizeKb: Math.round((e.size || 0) / 1024),
        modifiedBy: e.modified_by?.name || null,
        looksContractual: /nda|contract|invoice|msa|agreement|contrato|factura|presupuesto/i.test(e.name || ""),
      }));
    return { state: "live", calls: reg.calls.length - before, items };
  }

  async #checkPromises(login, ghState) {
    const list = this.store.promises();
    if (ghState !== "live") return list;
    for (const p of list.filter((p) => p.status === "open")) {
      try {
        const issue = await this.registry.call("github", `repos/${p.repo}/issues/${p.number}`);
        let done = issue.state === "closed";
        if (!done && login && issue.pull_request) {
          const reviews = await this.registry.call("github", `repos/${p.repo}/pulls/${p.number}/reviews?per_page=100`);
          done = Array.isArray(reviews) && reviews.some((r) => r.user?.login === login && new Date(r.submitted_at) >= new Date(p.promised_at));
        }
        if (done) {
          const onTime = p.due_at ? Date.now() <= new Date(p.due_at).getTime() : null;
          this.store.closePromise(p.id, onTime);
          p.status = "kept";
        } else if (p.due_at && Date.now() > new Date(p.due_at).getTime()) {
          p.status = "overdue";
        }
      } catch { /* leave as is; evidence log shows the failed call */ }
    }
    return this.store.promises();
  }

  async #modelNote(headline, top) {
    const facts = top.map((i) => ({ title: i.title, where: i.repo, kind: i.kind, reasons: i.reasons }));
    const res = await this.registry.call("openrouter", "v1/chat/completions", {
      method: "POST",
      body: {
        model: process.env.WYS_MODEL || "openai/gpt-4o-mini",
        temperature: 0.3,
        max_tokens: 160,
        messages: [
          { role: "system", content: "You write a two-sentence morning note for a developer. Use only the facts given. Do not invent numbers, names or deadlines. Plain, warm, no hype." },
          { role: "user", content: JSON.stringify({ headline, facts }) },
        ],
      },
    });
    return res?.choices?.[0]?.message?.content?.trim() || null;
  }

  #headline(visible, cleared, prev, sources) {
    if (sources.github.state !== "live" && sources.box.state !== "live" && this.mode !== "demo") {
      return "No connector answered, so there is nothing to report. Check the connector grants for this Sprite.";
    }
    if (!visible.length) return cleared.length ? `All clear. ${cleared.length} thing${cleared.length === 1 ? "" : "s"} cleared since the last sweep.` : "All clear. Nothing is waiting on you.";
    const top = visible[0];
    const n = visible.length;
    const fresh = prev ? visible.filter((i) => i.change === "new").length : 0;
    const lead = `${n} thing${n === 1 ? "" : "s"} waiting on you`;
    const freshTxt = prev && fresh ? `, ${fresh} new since the last sweep` : "";
    return `${lead}${freshTxt}.`;
  }
}

function demoData(now) {
  const ago = (h) => new Date(now - h * HOUR).toISOString();
  return {
    repos: [{ name: "demo-user/orchard-api", pushedAt: ago(3) }],
    items: [
      { key: "gh:demo-user/orchard-api#42", kind: "review", source: "demo", repo: "demo-user/orchard-api", number: 42, title: "Retry webhook deliveries with jitter", url: null, author: "demo-teammate", since: ago(30), isPr: true },
      { key: "gh:demo-user/orchard-api#39", kind: "assigned", source: "demo", repo: "demo-user/orchard-api", number: 39, title: "Document the rate-limit headers", url: null, author: "demo-teammate", since: ago(80), isPr: false },
      { key: "box:demo1", kind: "box", source: "demo", repo: "Box", title: "Studio_lease_renewal.pdf", url: null, since: ago(12), sizeKb: 212 },
    ],
  };
}
