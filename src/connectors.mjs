/**
 * Sprites connector gateway client for While You Slept.
 *
 * Official gateway shapes (docs.fly.io/sprites/concepts/connectors):
 *   Sprites 2: http://sprite.internal/v1/gateway/<provider>/<connection_id>/<path>
 *   Sprites 1: https://api.sprites.dev/v1/gateway/<provider>/<connection_id>/<path>
 * The connection id is part of the URL. On Sprites 2, `sprite-env connectors find <provider>`
 * prints the gateway URL available to this Sprite. No Authorization header is sent:
 * the gateway identifies the calling Sprite and attaches the stored credential itself.
 *
 * Resolution order per provider:
 *   1. WYS_<PROVIDER>_GATEWAY  (full gateway URL including connection id)
 *   2. `sprite-env connectors find <provider>`
 *   3. nothing found -> the provider is reported as "not connected" (never faked)
 */
import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export function isPublicRepo(r) {
  return Boolean(r && r.private === false && (r.visibility == null || r.visibility === "public"));
}

export function validRepo(repo) {
  return typeof repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(repo) && repo.split("/").every((x) => x !== "." && x !== "..");
}

export const PROVIDERS = ["github", "box", "openrouter"];

const URL_RE = /https?:\/\/[^\s"'`<>]+\/v1\/gateway\/[a-z0-9_]+\/[^\s"'`<>\/]+/i;

export function parseGatewayUrl(text) {
  if (!text) return null;
  const m = String(text).match(URL_RE);
  return m ? m[0].replace(/\/$/, "") : null;
}

function runSpriteEnv(provider) {
  return new Promise((resolve) => {
    execFile("sprite-env", ["connectors", "find", provider], { timeout: 8000 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || "") + "\n" + String(stderr || ""), missing: err && err.code === "ENOENT" });
    });
  });
}

export class ConnectorRegistry {
  constructor({ env = process.env, finder = runSpriteEnv, ttlMs = 60_000 } = {}) {
    this.env = env;
    this.finder = finder;
    this.ttlMs = ttlMs;
    this.cache = new Map();
    this.calls = [];
  }

  async resolve(provider) {
    const hit = this.cache.get(provider);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.value;
    let value;
    const fromEnv = parseGatewayUrl(this.env[`WYS_${provider.toUpperCase()}_GATEWAY`]);
    if (fromEnv) {
      value = { provider, connected: true, gateway: fromEnv, via: "env WYS_" + provider.toUpperCase() + "_GATEWAY" };
    } else {
      const r = await this.finder(provider);
      const url = r.ok ? parseGatewayUrl(r.out) : null;
      if (url) value = { provider, connected: true, gateway: url, via: "sprite-env connectors find" };
      else value = {
        provider,
        connected: false,
        gateway: null,
        via: r.missing ? "sprite-env not present (not running inside a Sprite)" : "sprite-env returned no gateway URL",
      };
    }
    this.cache.set(provider, { at: Date.now(), value });
    return value;
  }

  async status() {
    const list = await Promise.all(PROVIDERS.map((p) => this.resolve(p)));
    return list.map(({ gateway, ...rest }) => ({
      ...rest,
      // show the gateway host and provider, never anything secret (there is nothing secret here)
      gateway: gateway ? gateway.replace(/(\/v1\/gateway\/[^/]+\/)([^/]+)$/, (_, a, id) => a + id.slice(0, 8) + "…") : null,
      generation: gateway ? (gateway.startsWith("http://sprite.internal") ? "sprites-2" : "sprites-1") : null,
    }));
  }

  /** Perform one call through the gateway and record evidence (status, latency, path). */
  async call(provider, path, { method = "GET", body, accept = "application/json", raw = false, verifyRepo = false } = {}) {
    if (this.publicDemo && (method !== "GET" || provider !== "github")) {
      const e = new Error("This public demo only reads public GitHub data");
      e.code = "PUBLIC_DEMO";
      throw e;
    }
    const r = await this.resolve(provider);
    if (!r.connected) {
      const e = new Error(`${provider} connector not available to this Sprite`);
      e.code = "NOT_CONNECTED";
      throw e;
    }
    const url = r.gateway + "/" + path.replace(/^\//, "");
    const started = Date.now();
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { Accept: accept, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(25_000),
      });
    } catch (err) {
      this.record({ provider, method, path: verifyRepo ? "repos/[visibility check]" : path, status: 0, ms: Date.now() - started, error: err.name || "network" });
      throw err;
    }
    const ms = Date.now() - started;
    const entry = this.record({ provider, method, path: verifyRepo ? "repos/[visibility check]" : path, status: res.status, ms });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const e = new Error(`${provider} gateway HTTP ${res.status}`);
      e.status = res.status;
      e.detail = text.slice(0, 300);
      throw e;
    }
    if (raw) return { text: await res.text(), headers: res.headers };
    const data = await res.json();
    if (verifyRepo && isPublicRepo(data)) entry.path = path;
    return data;
  }

  rememberVisibility(repo, yes) {
    this.visibility ??= new Map();
    const key = repo.toLowerCase();
    this.visibility.delete(key);
    this.visibility.set(key, { at: Date.now(), value: Promise.resolve(Boolean(yes)) });
    while (this.visibility.size > 300) this.visibility.delete(this.visibility.keys().next().value);
  }

  async repoIsPublic(repo, { fresh = false } = {}) {
    this.visibility ??= new Map();
    if (!validRepo(repo)) return false;
    const key = repo.toLowerCase();
    const hit = this.visibility.get(key);
    if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.value;
    const value = (async () => {
      try {
        const data = await this.call("github", "repos/" + repo, { verifyRepo: true });
        return isPublicRepo(data) && String(data.full_name || "").toLowerCase() === key;
      } catch { return false; }
    })();
    this.visibility.delete(key);
    this.visibility.set(key, { at: Date.now(), value });
    while (this.visibility.size > 300) this.visibility.delete(this.visibility.keys().next().value);
    return value;
  }

  record(entry) {
    const e = { at: new Date().toISOString(), ...entry };
    this.calls.unshift(e);
    this.calls = this.calls.slice(0, 60);
    return e;
  }
}

/**
 * Honest key audit. Looks for provider credentials in three places:
 *  - environment variable names AND values (token-shaped strings)
 *  - files in the app directory and the home directory (token-shaped strings)
 * It reports where it looked and what it found. It cannot prove anything about places it did not look.
 */
const TOKEN_SHAPES = [
  ["GitHub token", /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ["OpenAI/OpenRouter-style key", /\bsk-(or-v1-)?[A-Za-z0-9_-]{24,}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ["Box developer token", /\bbox[_-]?token\b\s*[:=]\s*["']?[A-Za-z0-9]{20,}/i],
];
const NAME_RE = /(^|_)(GITHUB|GH|BOX|OPENROUTER|OPENAI|ANTHROPIC|SLACK|PINECONE|DEEPGRAM|WORKOS)_?[A-Z0-9_]*(TOKEN|SECRET|KEY|PAT)(_|$)/i;

async function walk(dir, depth, out) {
  if (depth < 0 || out.length > 400) return;
  let entries = [];
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === ".git" || e.name.startsWith(".cache")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p, depth - 1, out);
    else if (e.isFile()) out.push(p);
  }
}

export async function auditKeys({ env = process.env, dirs = [] } = {}) {
  const findings = [];
  for (const [k, v] of Object.entries(env)) {
    if (NAME_RE.test(k) && v) findings.push({ where: "env name", name: k });
    for (const [label, re] of TOKEN_SHAPES) if (v && re.test(v)) findings.push({ where: "env value", name: k, kind: label });
  }
  const files = [];
  for (const d of dirs) await walk(d, 3, files);
  let scanned = 0;
  for (const f of files) {
    try {
      const s = await stat(f);
      if (s.size > 2_000_000) continue;
      const text = await readFile(f, "utf8");
      scanned++;
      for (const [label, re] of TOKEN_SHAPES) if (re.test(text)) findings.push({ where: "file", name: f, kind: label });
    } catch { /* binary or unreadable */ }
  }
  return {
    clean: findings.length === 0,
    findings,
    checked: { envVars: Object.keys(env).length, files: scanned, dirs },
    note: "Scans environment variable names and values, and text files in the listed folders, for provider token shapes. It does not inspect other processes or remote storage.",
  };
}
