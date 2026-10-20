// SQLite store via node:sqlite (built-in, zero native deps).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { getConfig, ROOT } from '../config.js';
import type { JobPosting, JobRecord, JobStatus } from '../types.js';

let db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (db) return db;
  const file = process.env.JFA_DB || path.join(ROOT, 'state', 'job_find_apply.sqlite');
  mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      source TEXT, title TEXT, company TEXT, location TEXT,
      apply_url TEXT, posted_at TEXT, description TEXT,
      status TEXT, score REAL, rationale TEXT,
      first_seen TEXT, last_updated TEXT
    );
    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT, url TEXT, company TEXT, role TEXT,
      at TEXT, result TEXT, reason TEXT, report TEXT
    );
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT, finished_at TEXT,
      discovered INTEGER, scored INTEGER, shortlisted INTEGER,
      submitted INTEGER, deferred INTEGER, failed INTEGER
    );
    CREATE TABLE IF NOT EXISTS spend (
      day TEXT PRIMARY KEY, usd REAL
    );
  `);
  return db;
}

export function upsertJob(job: JobPosting): void {
  const d = getDb();
  const now = new Date().toISOString();
  d.prepare(
    `INSERT INTO jobs (id, source, title, company, location, apply_url, posted_at, description, status, first_seen, last_updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'discovered', ?, ?)
     ON CONFLICT(id) DO UPDATE SET last_updated = excluded.last_updated`,
  ).run(job.id, job.source, job.title, job.company, job.location, job.apply_url, job.posted_at, job.description, now, now);
}

export function setScore(id: string, score: number, rationale: string, status: JobStatus): void {
  getDb().prepare(`UPDATE jobs SET score = ?, rationale = ?, status = ?, last_updated = ? WHERE id = ?`).run(
    score, rationale, status, new Date().toISOString(), id,
  );
}

export function setStatus(id: string, status: JobStatus): void {
  getDb().prepare(`UPDATE jobs SET status = ?, last_updated = ? WHERE id = ?`).run(status, new Date().toISOString(), id);
}

export function getJob(id: string): JobRecord | undefined {
  return getDb().prepare(`SELECT * FROM jobs WHERE id = ?`).get(id) as unknown as JobRecord | undefined;
}

export function getShortlisted(): JobRecord[] {
  return getDb().prepare(`SELECT * FROM jobs WHERE status = 'shortlisted' ORDER BY score DESC`).all() as unknown as JobRecord[];
}

export function countByStatus(status: JobStatus): number {
  const row = getDb().prepare(`SELECT COUNT(*) AS n FROM jobs WHERE status = ?`).get(status) as { n: number };
  return row?.n ?? 0;
}

export function logApplication(entry: {
  job_id: string;
  url: string;
  company: string;
  role: string;
  result: 'submitted' | 'deferred' | 'failed';
  reason?: string;
  report?: string;
}): void {
  getDb()
    .prepare(`INSERT INTO applications (job_id, url, company, role, at, result, reason, report) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(entry.job_id, entry.url, entry.company, entry.role, new Date().toISOString(), entry.result, entry.reason || null, entry.report || null);
}

export function startRun(): number {
  const r = getDb().prepare(`INSERT INTO runs (started_at) VALUES (?)`).run(new Date().toISOString());
  return Number(r.lastInsertRowid);
}

export function finishRun(id: number, counts: Record<string, number>): void {
  getDb()
    .prepare(
      `UPDATE runs SET finished_at = ?, discovered = ?, scored = ?, shortlisted = ?, submitted = ?, deferred = ?, failed = ? WHERE id = ?`,
    )
    .run(new Date().toISOString(), counts.discovered || 0, counts.scored || 0, counts.shortlisted || 0, counts.submitted || 0, counts.deferred || 0, counts.failed || 0, id);
}

export function spendToday(): number {
  const day = new Date().toISOString().slice(0, 10);
  const row = getDb().prepare(`SELECT usd FROM spend WHERE day = ?`).get(day) as { usd: number } | undefined;
  return row?.usd ?? 0;
}

export function addSpend(usd: number): void {
  const day = new Date().toISOString().slice(0, 10);
  getDb().prepare(`INSERT INTO spend (day, usd) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET usd = usd + excluded.usd`).run(day, usd);
}
