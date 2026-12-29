// Defensive tests for the public, read-only demo.
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorRegistry } from "../src/connectors.mjs";
import { Store } from "../src/store.mjs";
import { createApp } from "../src/server.mjs";

const now = new Date().toISOString();
const calls = [];
let acmePrivate = false;
const issue = (repo, number, title) => ({
  number, title, html_url: "https://github.com/" + repo + "/issues/" + number,
  repository_url: "https://api.github.com/repos/" + repo,
  user: { login: "someone" }, updated_at: now, created_at: now,
});
const gw = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const path = u.pathname.replace(/^\/v1\/gateway\/[^/]+\/[^/]+\//, "");
  calls.push({ method: req.method, path: u.pathname });
  const send = (code, data) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
  if (path === "user") return send(200, { login: "owner", public_repos: 1, email: "private@example.com" });
  if (path === "user/repos") return send(200, [
    { full_name: "owner/open", private: false, visibility: "public", open_issues_count: 1, pushed_at: now },
    { full_name: "owner/hidden-secret", private: true, visibility: "private", open_issues_count: 1 },
  ]);
  if (path === "search/issues") return send(200, { items: [
    issue("owner/open", 1, "Public issue"),
    issue("owner/hidden-secret", 2, "Secret issue"),
    issue("acme/shared", 3, "Shared public issue"),
  ] });
  if (path === "repos/owner/open") return send(200, { full_name: "owner/open", private: false });
  if (path === "repos/acme/shared") return send(200, { full_name: "acme/shared", private: acmePrivate });
  if (path === "repos/owner/hidden-secret") return send(200, { full_name: "owner/hidden-secret", private: true });
  if (path.endsWith("/pulls")) return send(200, []);
  return send(404, {});
});
await new Promise((r) => gw.listen(0, "127.0.0.1", r));
const port = gw.address().port;
const env = Object.fromEntries(["github", "box", "openrouter"].map((p) => ["WYS_" + p.toUpperCase() + "_GATEWAY", "http://127.0.0.1:" + port + "/v1/gateway/" + p + "/connection123456"]));
const registry = new ConnectorRegistry({ env });
const dir = mkdtempSync(join(tmpdir(), "wys-public-"));
const store = new Store(join(dir, "t.db"));
store.saveSweep({ startedAt: now, finishedAt: now, trigger: "manual", mode: "live", headline: "Legacy private data", items: [] });
store.addPromise({ repo: "owner/hidden-secret", number: 2, title: "Private promise", dueAt: now });

let passed = 0;
const ok = (name) => console.log("ok", ++passed, name);
const app = createApp({ store, registry, mode: "live", publicDemo: true, sweepCooldownMs: 60_000 });
await new Promise((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + app.address().port;
const get = async (p, o) => { const r = await fetch(base + p, o); return { status: r.status, data: await r.json() }; };

let r = await get("/api/latest");
assert.equal(r.data.latest, null);
assert.ok(!JSON.stringify(r.data).includes("private"));
assert.ok(!JSON.stringify(r.data).includes("Private"));
ok("public demo hides data saved before public mode");

const first = await get("/api/sweep", { method: "POST" });
assert.equal(first.status, 200);
assert.equal(first.data.sweep.sources.github.state, "live");
assert.deepEqual(first.data.sweep.items.map((i) => i.title).sort(), ["Public issue", "Shared public issue"]);
const latest = await get("/api/latest");
const proof = await get("/api/prove");
const connectors = await get("/api/connectors");
const all = JSON.stringify([first.data, latest.data, proof.data, connectors.data]);
for (const secret of ["hidden-secret", "Secret issue", "private@example.com", "connection123456", "Private promise"]) assert.ok(!all.includes(secret), secret);
assert.ok(calls.every((c) => c.method === "GET" && c.path.startsWith("/v1/gateway/github/")));
ok("public demo returns only public GitHub data through read-only calls");

const before = store.sweepCount();
r = await get("/api/sweep", { method: "POST" });
assert.equal(r.data.cached, true);
assert.equal(store.sweepCount(), before);
ok("repeated public sweeps reuse the latest result");

for (const p of ["/api/decide", "/api/promise", "/api/unknown"]) {
  r = await get(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "x", decision: "dismissed", repo: "owner/open", number: 1, title: "x" }) });
  assert.equal(r.status, 403);
}
r = await get("/api/sweep", { method: "POST", headers: { Origin: "https://other.example" } });
assert.equal(r.status, 403);
assert.equal(store.promises().length, 1);
assert.deepEqual(store.decisions(), {});
ok("anonymous writes and cross-origin sweeps are rejected");

registry.visibility.clear();
acmePrivate = true;
r = await get("/api/latest");
assert.equal(r.data.latest, null);
assert.ok(!JSON.stringify(r.data).includes("Shared public issue"));
ok("stored sweep is hidden if one of its repositories becomes private");

app.close(); gw.close();
console.log("ALL " + passed + " PUBLIC TESTS PASSED");
