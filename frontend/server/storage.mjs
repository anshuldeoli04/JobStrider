/**
 * Workspace storage for the web/desktop bridge.
 *
 * Single source of truth: SQLite (better-sqlite3, WAL).
 * JSON is an export artifact, written only when someone asks for it.
 *
 * Why this module exists
 * ----------------------
 * The bridge used to read the whole applications/scan array out of a JSON file,
 * mutate it in memory, rewrite the full file under a cross-process file lock, and
 * then mirror the change into SQLite. Nothing ever read SQLite back, so the two
 * copies could silently disagree (the mirror write was wrapped in a catch that
 * only logged), and every mutation rewrote ~340 KB / ~1 MB of JSON.
 *
 * Record shape is unchanged: rows keep the full object in `raw_data` and the
 * columns are the same ones the previous mirror used, so switching over needs no
 * data migration beyond the initial import from any existing JSON snapshot.
 */

import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

let db = null;
let dbFile = null;
let appsJsonFile = null;
let scanJsonFile = null;

function schema(handle) {
  handle.exec(`
    CREATE TABLE IF NOT EXISTS scan_results (
      url TEXT PRIMARY KEY,
      job_key TEXT,
      company TEXT,
      role TEXT,
      location TEXT,
      grade TEXT,
      score REAL,
      source TEXT,
      status TEXT,
      eval_attempts INTEGER DEFAULT 0,
      created_at INTEGER,
      updated_at INTEGER,
      raw_data TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_scan_company ON scan_results(company);
    CREATE INDEX IF NOT EXISTS idx_scan_grade ON scan_results(grade);
    CREATE INDEX IF NOT EXISTS idx_scan_created ON scan_results(created_at);
    CREATE INDEX IF NOT EXISTS idx_scan_status ON scan_results(status);

    CREATE TABLE IF NOT EXISTS applications (
      id TEXT PRIMARY KEY,
      company TEXT,
      role TEXT,
      location TEXT,
      grade TEXT,
      score REAL,
      status TEXT,
      url TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      raw_data TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_apps_company ON applications(company);
    CREATE INDEX IF NOT EXISTS idx_apps_grade ON applications(grade);
    CREATE INDEX IF NOT EXISTS idx_apps_created ON applications(created_at);
    CREATE INDEX IF NOT EXISTS idx_apps_status ON applications(status);
  `);
}

function open() {
  if (db) return db;
  if (!dbFile) throw new Error('storage not initialised: call initStorage() first');
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  db = new Database(dbFile, { timeout: 10000 });
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 10000');
  schema(db);
  return db;
}

export function initStorage({ dbfile, appsJson, scanJson }) {
  dbFile = dbfile;
  appsJsonFile = appsJson;
  scanJsonFile = scanJson;
  closeStorage();
  open();
}

export function closeStorage() {
  if (db) {
    try { db.close(); } catch { /* already closed */ }
    db = null;
  }
}

export function getStoragePath() {
  return dbFile;
}

function parseRaw(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function rowToRecord(row) {
  const base = parseRaw(row.raw_data) || {};
  return {
    ...base,
    id: base.id !== undefined ? base.id : row.id,
    company: row.company || base.company,
    role: row.role || base.role,
    location: row.location || base.location,
    grade: row.grade || base.grade,
    score: row.score ?? base.score,
    status: row.status || base.status,
    url: row.url || base.url,
    created_at: row.created_at ?? base.created_at,
    updated_at: row.updated_at ?? base.updated_at,
  };
}

function rowToScanRecord(row) {
  const base = parseRaw(row.raw_data) || {};
  return {
    ...base,
    url: row.url || base.url,
    company: row.company || base.company,
    role: row.role || base.role,
    location: row.location || base.location,
    grade: row.grade || base.grade,
    score: row.score ?? base.score,
    source: row.source || base.source,
    status: row.status || base.status,
    eval_attempts: row.eval_attempts ?? base.eval_attempts,
    created_at: row.created_at ?? base.created_at,
    updated_at: row.updated_at ?? base.updated_at,
  };
}

function timestampOf(record, ...fields) {
  for (const field of fields) {
    const value = record?.[field];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return Date.now();
}

// ---------------------------------------------------------------- applications

const SELECT_APPS = 'SELECT * FROM applications ORDER BY created_at ASC, id ASC';

export function listApplications() {
  const rows = open().prepare(SELECT_APPS).all();
  return rows.map(rowToRecord);
}

/**
 * Replace the whole applications table in one transaction.
 * Rows absent from `records` are deleted, which is exactly what the old
 * full-file JSON rewrite meant semantically.
 */
export function replaceAllApplications(records = []) {
  const handle = open();
  const keep = new Set();
  const now = Date.now();

  const upsert = handle.prepare(`
    INSERT OR REPLACE INTO applications
      (id, company, role, location, grade, score, status, url, created_at, updated_at, raw_data)
    VALUES
      (@id, @company, @role, @location, @grade, @score, @status, @url, @created_at, @updated_at, @raw_data)
  `);
  const remove = handle.prepare('DELETE FROM applications WHERE id = ?');
  const allIds = handle.prepare('SELECT id FROM applications').all();

  const tx = handle.transaction((items) => {
    for (const record of items) {
      if (!record || record.id === undefined || record.id === null) continue;
      const id = String(record.id);
      keep.add(id);
      upsert.run({
        id,
        company: record.company || '',
        role: record.role || '',
        location: record.location || '',
        grade: record.grade || null,
        score: typeof record.score === 'number' ? record.score : null,
        status: record.status || 'evaluated',
        url: record.url || record.apply_url || '',
        created_at: timestampOf(record, 'created_at', 'timestamp', 'evaluated_at', 'applied_at'),
        updated_at: now,
        raw_data: JSON.stringify(record),
      });
    }
    for (const row of allIds) {
      if (!keep.has(String(row.id))) remove.run(row.id);
    }
  });

  tx(Array.isArray(records) ? records : []);
  return keep.size;
}

export function countApplications() {
  return open().prepare('SELECT COUNT(*) AS n FROM applications').get().n;
}

// --------------------------------------------------------------- scan results

const SELECT_SCANS = 'SELECT * FROM scan_results ORDER BY created_at ASC, url ASC';

export function listScanResults() {
  const rows = open().prepare(SELECT_SCANS).all();
  return rows.map(rowToScanRecord);
}

export function replaceAllScanResults(records = []) {
  const handle = open();
  const keep = new Set();
  const now = Date.now();

  const upsert = handle.prepare(`
    INSERT OR REPLACE INTO scan_results
      (url, job_key, company, role, location, grade, score, source, status,
       eval_attempts, created_at, updated_at, raw_data)
    VALUES
      (@url, @job_key, @company, @role, @location, @grade, @score, @source, @status,
       @eval_attempts, @created_at, @updated_at, @raw_data)
  `);
  const remove = handle.prepare('DELETE FROM scan_results WHERE url = ?');
  const allUrls = handle.prepare('SELECT url FROM scan_results').all();

  const tx = handle.transaction((items) => {
    for (const record of items) {
      if (!record || typeof record !== 'object') continue;
      const url = String(record.url || record.apply_url || record.job_key || '');
      if (!url) continue;
      keep.add(url);
      upsert.run({
        url,
        job_key: record.job_key || null,
        company: record.company || '',
        role: record.role || '',
        location: record.location || '',
        grade: record.grade || null,
        score: typeof record.score === 'number' ? record.score : null,
        source: record.source || 'manual',
        status: record.status || 'new',
        eval_attempts: Number.isFinite(Number(record.eval_attempts)) ? Number(record.eval_attempts) : 0,
        created_at: timestampOf(record, 'created_at', 'scanned_at', 'timestamp'),
        updated_at: now,
        raw_data: JSON.stringify(record),
      });
    }
    for (const row of allUrls) {
      if (!keep.has(String(row.url))) remove.run(row.url);
    }
  });

  tx(Array.isArray(records) ? records : []);
  return keep.size;
}

export function countScanResults() {
  return open().prepare('SELECT COUNT(*) AS n FROM scan_results').get().n;
}

// ------------------------------------------------------------------ migration

function readJsonArray(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * First-run import: if the database is empty and an older JSON snapshot exists,
 * load it once. This is the only place JSON is read as data.
 */
export function importFromJsonIfEmpty() {
  const imported = { applications: 0, scan_results: 0 };

  if (countApplications() === 0) {
    const apps = readJsonArray(appsJsonFile);
    if (apps && apps.length) imported.applications = replaceAllApplications(apps);
  }
  if (countScanResults() === 0) {
    const scans = readJsonArray(scanJsonFile);
    if (scans && scans.length) imported.scan_results = replaceAllScanResults(scans);
  }

  return imported;
}

// --------------------------------------------------------------------- export

/**
 * Write JSON snapshots on demand. This replaces the old implicit dual-write:
 * JSON is now a backup/interchange artifact, never the read path.
 */
export function exportJsonSnapshots() {
  const result = { applications: 0, scan_results: 0, files: [] };

  const apps = listApplications();
  const scans = listScanResults();

  if (appsJsonFile) {
    fs.mkdirSync(path.dirname(appsJsonFile), { recursive: true });
    fs.writeFileSync(appsJsonFile, JSON.stringify(apps, null, 2), 'utf8');
    result.applications = apps.length;
    result.files.push(appsJsonFile);
  }
  if (scanJsonFile) {
    fs.mkdirSync(path.dirname(scanJsonFile), { recursive: true });
    fs.writeFileSync(scanJsonFile, JSON.stringify(scans, null, 2), 'utf8');
    result.scan_results = scans.length;
    result.files.push(scanJsonFile);
  }

  return result;
}

export function clearAll() {
  const handle = open();
  handle.exec('DELETE FROM applications; DELETE FROM scan_results;');
}
