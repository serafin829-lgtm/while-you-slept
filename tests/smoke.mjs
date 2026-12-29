import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMockGateway } from "./mock-gateway.mjs";
import { ConnectorRegistry, parseGatewayUrl, auditKeys } from "../src/connectors.mjs";
import { Store } from "../src/store.mjs";
import { createApp } from "../src/server.mjs";

let passed = 0;
const ok = (name) => { passed++; console.log("ok", passed, name); };

// 1. gateway URL parsing needs the connection id
assert.equal(parseGatewayUrl("github: http://sprite.internal/v1/gateway/github/conn_gh123abc/"), "http://sprite.internal/v1/gateway/github/conn_gh123abc");
assert.equal(parseGatewayUrl("https://api.sprites.dev/v1/gateway/box/conn_box9"), "https://api.sprites.dev/v1/gateway/box/conn_box9");
assert.equal(parseGatewayUrl("https://api.sprites.dev/v1/gateway/github"), null);
assert.equal(parseGatewayUrl("no connector"), null);
ok("parses documented gateway URLs and rejects URLs without a connection id");

const mock = await startMockGateway();
const gw = (p) => `http://127.0.0.1:${mock.port}/v1/gateway/${p}/conn_${p}1`;

// 2. discovery through sprite-env output
const reg = new ConnectorRegistry({ env: {}, finder: async (p) => p === "github" ? { ok: true, out: `Found: ${gw("github")}\n` } : { ok: false, out: "", missing: false } });
assert.equal((await reg.resolve("github")).connected, true);
assert.equal((await reg.resolve("box")).connected, false);
ok("discovers connectors from sprite-env and reports missing ones honestly");

// 3. live sweep through the gateway
const dir = mkdtempSync(join(tmpdir(), "wys-"));
const store = new Store(join(dir, "t.db"));
const registry = new ConnectorRegistry({ env: { WYS_GITHUB_GATEWAY: gw("github"), WYS_BOX_GATEWAY: gw("box") }, finder: async () => ({ ok: false, out: "", missing: true }) });
const app = createApp({ store, registry, mode: "live" });
await new Promise((r) => app.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${app.address().port}`;

const s1r = await (await fetch(base + "/api/sweep", { method: "POST" })).json(); if (!s1r.sweep) console.log(s1r); const s1 = s1r.sweep;
assert.equal(s1.sources.github.state, "live");
assert.equal(s1.sources.box.state, "live");
assert.equal(s1.sources.github.login, "serafin829-lgtm");
assert.ok(s1.items.some((i) => i.kind === "review" && i.number === 42));
assert.ok(s1.items.some((i) => i.number === 7 && i.inMyRepo));
assert.ok(s1.items.some((i) => i.kind === "box"));
assert.equal(s1.items[0].kind, "review");
assert.ok(s1.evidence.every((e) => e.status === 200));
assert.ok(!JSON.stringify(s1).includes("demo"));
ok("live sweep reads GitHub and Box through the gateway and ranks reviews first");

// 4. diff between sweeps
const s2 = (await (await fetch(base + "/api/sweep", { method: "POST" })).json()).sweep;
assert.ok(s2.items.every((i) => i.change === "still"));
ok("second sweep marks unchanged items as still waiting");

// 5. promise tracking
const pr = await (await fetch(base + "/api/promise", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repo: "acme/orchard-api", number: 42, title: "Retry webhook deliveries with jitter", dueInHours: 24 }) })).json();
assert.equal(pr.ok, true);
let s3 = (await (await fetch(base + "/api/sweep", { method: "POST" })).json()).sweep;
assert.equal(s3.promises[0].status, "open");
assert.ok(s3.items.find((i) => i.number === 42).promised);
mock.state.reviews = [{ user: { login: "serafin829-lgtm" }, submitted_at: new Date().toISOString() }];
s3 = (await (await fetch(base + "/api/sweep", { method: "POST" })).json()).sweep;
assert.equal(s3.promises[0].status, "kept");
ok("a promise is tracked and marked kept once my review shows up on GitHub");

// 6. decisions persist
await fetch(base + "/api/decide", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "gh:acme/orchard-api#39", decision: "dismissed" }) });
const s4 = (await (await fetch(base + "/api/sweep", { method: "POST" })).json()).sweep;
assert.ok(!s4.items.some((i) => i.key === "gh:acme/orchard-api#39"));
assert.ok(s4.dismissed.some((i) => i.key === "gh:acme/orchard-api#39"));
ok("dismissed items stay dismissed across sweeps");

// 7. proof endpoint
const proof = await (await fetch(base + "/api/prove")).json();
assert.ok(proof.proof.every((p) => p.ok));
ok("proof endpoint makes real gateway calls and reports status and latency");

// 8. live mode never falls back to demo
const regNone = new ConnectorRegistry({ env: {}, finder: async () => ({ ok: false, out: "", missing: true }) });
const app2 = createApp({ store: new Store(join(dir, "n.db")), registry: regNone, mode: "live" });
await new Promise((r) => app2.listen(0, "127.0.0.1", r));
const sn = (await (await fetch(`http://127.0.0.1:${app2.address().port}/api/sweep`, { method: "POST" })).json()).sweep;
assert.equal(sn.sources.github.state, "not-connected");
assert.equal(sn.items.length, 0);
assert.match(sn.headline, /No connector answered/);
ok("without connectors, live mode reports it instead of showing sample data");

// 9. audit catches token shapes
const a = await auditKeys({ env: { GITHUB_TOKEN: "ghp_" + "a".repeat(36) }, dirs: [] });
assert.equal(a.clean, false);
const b = await auditKeys({ env: { PATH: "/usr/bin" }, dirs: [] });
assert.equal(b.clean, true);
ok("key audit flags token-shaped values");

// 10. static + traversal
assert.equal((await fetch(base + "/")).status, 200);
assert.equal((await fetch(base + "/favicon.svg")).status, 200);
ok("serves the UI and favicon");

app.close(); app2.close(); mock.srv.close();
console.log(`ALL ${passed} TESTS PASSED`);
