import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export class Store {
  constructor(dbPath = process.env.WYS_DB_PATH || "/data/while-you-slept.db") {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS sweeps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        trigger TEXT NOT NULL,
        headline TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS decisions (
        key TEXT PRIMARY KEY,
        decision TEXT NOT NULL,
        note TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS promises (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo TEXT NOT NULL,
        number INTEGER NOT NULL,
        title TEXT NOT NULL,
        url TEXT,
        promised_at TEXT NOT NULL,
        due_at TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        closed_at TEXT,
        kept_on_time INTEGER
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        detail TEXT NOT NULL
      );
    `);
  }

  saveSweep(s) {
    const r = this.db.prepare("INSERT INTO sweeps (started_at, finished_at, trigger, headline, payload_json) VALUES (?, ?, ?, ?, ?)")
      .run(s.startedAt, s.finishedAt, s.trigger, s.headline, JSON.stringify(s));
    if (s.publicScope) {
      this.db.exec("DELETE FROM sweeps WHERE id NOT IN (SELECT id FROM sweeps ORDER BY id DESC LIMIT 200)");
      this.db.exec("DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 200)");
    }
    return Number(r.lastInsertRowid);
  }

  latestSweep() {
    const r = this.db.prepare("SELECT id, payload_json FROM sweeps ORDER BY id DESC LIMIT 1").get();
    return r ? { id: r.id, ...JSON.parse(r.payload_json) } : null;
  }

  previousSweepBefore(id) {
    const r = this.db.prepare("SELECT id, payload_json FROM sweeps WHERE id < ? ORDER BY id DESC LIMIT 1").get(id);
    return r ? { id: r.id, ...JSON.parse(r.payload_json) } : null;
  }

  history(limit = 14) {
    return this.db.prepare("SELECT id, started_at, finished_at, trigger, headline FROM sweeps ORDER BY id DESC LIMIT ?").all(limit);
  }

  sweepCount() {
    return this.db.prepare("SELECT COUNT(*) AS n FROM sweeps").get().n;
  }

  setDecision(key, decision, note = null) {
    this.db.prepare(`INSERT INTO decisions (key, decision, note, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET decision = excluded.decision, note = excluded.note, updated_at = excluded.updated_at`)
      .run(key, decision, note, new Date().toISOString());
  }

  decisions() {
    const out = {};
    for (const r of this.db.prepare("SELECT key, decision, note, updated_at FROM decisions").all()) out[r.key] = r;
    return out;
  }

  addPromise(p) {
    const r = this.db.prepare("INSERT INTO promises (repo, number, title, url, promised_at, due_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(p.repo, p.number, p.title, p.url || null, new Date().toISOString(), p.dueAt || null);
    return Number(r.lastInsertRowid);
  }

  promises() {
    return this.db.prepare("SELECT * FROM promises ORDER BY id DESC LIMIT 50").all();
  }

  closePromise(id, keptOnTime) {
    this.db.prepare("UPDATE promises SET status = 'kept', closed_at = ?, kept_on_time = ? WHERE id = ?")
      .run(new Date().toISOString(), keptOnTime == null ? null : keptOnTime ? 1 : 0, id);
  }

  log(kind, detail) {
    this.db.prepare("INSERT INTO events (at, kind, detail) VALUES (?, ?, ?)").run(new Date().toISOString(), kind, String(detail).slice(0, 500));
  }

  events(limit = 30) {
    return this.db.prepare("SELECT at, kind, detail FROM events ORDER BY id DESC LIMIT ?").all(limit);
  }
}
