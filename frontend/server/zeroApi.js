import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GoogleGenerativeAI } from '@google/generative-ai';
import Database from 'better-sqlite3';
import { normalizeCvText } from './utils/cvParser.js';
import { verifyPdfAts } from '../../src/services/atsVerifier.mjs';
import { findStaleApplications, generateFollowUpEmail, generateLinkedInNote, generateCoverNote } from '../../src/services/outreachService.mjs';
import { readJobWithAgentReach } from '../../src/services/deepJobReader.mjs';
import { validateSafeUrl } from '../../src/utils/urlValidator.mjs';
import { withFileLockSync, writeJsonFileAtomic } from '../../src/utils/fileLock.mjs';
import { normalizeGeminiError } from '../../llm/providers/gemini.mjs';
import { jobKey } from '../../jobIdentity.mjs';
import { sanitizeChildEnv } from '../../process-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../');

// Completely isolated workspace for the web UI so previous CLI/folder resumes
// and job histories (root cv.md, data/, config.local.json, output/, reports/) are never loaded.
export const workspaceRoot = process.env.JOBSTRIDER_TEST_WORKSPACE
  ? path.resolve(repoRoot, process.env.JOBSTRIDER_TEST_WORKSPACE)
  : path.resolve(__dirname, 'data/workspace');
const dataDir = path.join(workspaceRoot, 'data');
const envFile = path.join(workspaceRoot, '.env');
const configFile = path.join(workspaceRoot, 'config.local.json');
const baseConfigFile = path.resolve(repoRoot, 'config.json');
const cvFile = path.join(workspaceRoot, 'cv.md');
const outputDir = path.join(workspaceRoot, 'output', 'resumes');
const reportsDir = path.join(workspaceRoot, 'reports');
const appsFile = path.join(dataDir, 'applications.json');
const scanFile = path.join(dataDir, 'scan-results.json');
const usageFile = path.join(dataDir, 'usage.json');
const dbFile = path.join(dataDir, 'job-ops.db');

const STARTER_DEFAULTS = {
  gemini_model: 'gemini-2.5-flash',
  groq_model: 'openai/gpt-oss-120b',
  groq_prescreen_enabled: true,
  allow_groq_scoring_fallback: false,
  name: '',
  experience_level: 'fresher',
  experience_years: 0,
  expected_ctc_lpa: '',
  target_roles: ['Software Engineer', 'Frontend Developer', 'Backend Developer', 'Full Stack Developer'],
  target_locations: ['Remote', 'Bengaluru', 'Hyderabad', 'Pune', 'Delhi NCR'],
  disabled_sources: ['wellfound', 'naukri', 'internshala']
};

function ensureWorkspaceDirs() {
  for (const dir of [workspaceRoot, dataDir, path.join(outputDir, 'html'), reportsDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

ensureWorkspaceDirs();

const router = express.Router();

const IS_TEST_ENV = process.env.NODE_ENV === 'test';
const SESSION_SECRET =
  process.env.SESSION_SECRET ||
  (IS_TEST_ENV ? 'jobstrider-test-session-secret-32chars' : crypto.randomBytes(32).toString('hex'));
const SESSION_TOKEN = crypto
  .createHmac('sha256', SESSION_SECRET)
  .update('jobstrider-local-operator')
  .digest('hex');

const ALLOWED_UI_ORIGINS = new Set(
  (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:3000,http://localhost:3001,http://127.0.0.1:3000,http://127.0.0.1:3001')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);

function isExactAllowedUiOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (ALLOWED_UI_ORIGINS.has(origin)) return true;
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort > 0) {
    if (origin === `http://127.0.0.1:${envPort}` || origin === `http://localhost:${envPort}`) {
      return true;
    }
  }
  const hostHeader = req.headers.host;
  if (hostHeader && /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(hostHeader) && origin === `http://${hostHeader}`) {
    return true;
  }
  return false;
}

function verifyBearerToken(authHeader) {
  if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const provided = authHeader.slice(7).trim();
  if (!provided) return false;
  const expectedBuf = Buffer.from(SESSION_TOKEN, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

router.use((req, res, next) => {
  if (IS_TEST_ENV && process.env.ENFORCE_AUTH_IN_TEST !== '1') {
    return next();
  }
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }
  if (
    req.path === '/auth/local' ||
    req.path === '/auth/login' ||
    req.path === '/auth/signup' ||
    req.path === '/auth/logout'
  ) {
    return next();
  }
  if (!verifyBearerToken(req.headers.authorization)) {
    return res.status(401).json({ error: 'Unauthorized: valid Bearer session token required.' });
  }
  return next();
});

// Stream state per pipeline stage
const MAX_STREAM_LOGS = 500;
const ALLOWED_STATUSES = new Set(['evaluated', 'applied', 'interview', 'offer', 'rejected', 'withdrawn', 'skipped']);
const ALLOWED_SOURCES = new Set([
  'greenhouse',
  'lever',
  'ashby',
  'freehire',
  'careers_page',
  'wellfound',
  'naukri',
  'internshala',
  'reach_linkedin',
  'foundit',
  'indeed'
]);

const pipelines = {
  scan: { status: 'idle', phase: 'idle', logs: [], child: null, clients: new Set(), startedAt: null, cancelled: false },
  evaluate: { status: 'idle', phase: 'idle', logs: [], child: null, clients: new Set(), startedAt: null, cancelled: false },
  resume: { status: 'idle', phase: 'idle', logs: [], child: null, clients: new Set(), startedAt: null, cancelled: false }
};

function pushStreamLog(channel, message) {
  const stream = pipelines[channel];
  if (!stream) return;
  stream.logs.push(message);
  if (stream.logs.length > MAX_STREAM_LOGS) {
    stream.logs.splice(0, stream.logs.length - MAX_STREAM_LOGS);
  }
}

function killChildTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch {}
}

function broadcastStream(channel, payload) {
  const stream = pipelines[channel];
  if (!stream) return;
  const serialized = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of stream.clients) {
    try {
      res.write(serialized);
    } catch {
      stream.clients.delete(res);
    }
  }
}

function readJsonSafe(filePath, fallback = []) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch {}
  return fallback;
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  writeJsonFileAtomic(filePath, data, { lock: false });
}

function parseEnvSafe() {
  const out = {};
  if (!fs.existsSync(envFile)) return out;
  const content = fs.readFileSync(envFile, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx > -1) {
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim();
      out[k] = v;
    }
  }
  return out;
}

function saveEnvKeys(updates = {}) {
  ensureWorkspaceDirs();
  const existing = parseEnvSafe();
  const merged = { ...existing };
  for (const [k, v] of Object.entries(updates)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(k))) continue;
    if (v === null) {
      delete merged[k];
    } else if (v !== undefined) {
      merged[k] = String(v).replace(/[\r\n\0]+/g, '').trim();
    }
  }
  const lines = Object.entries(merged).map(([k, v]) => `${k}=${v}`);
  fs.writeFileSync(envFile, lines.length ? `${lines.join('\n')}\n` : '', 'utf8');
}

function maskKey(key) {
  const clean = String(key || '').trim();
  if (!clean) return '';
  if (clean.length <= 10) return '••••••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

function isPlaceholderCv(content) {
  if (!content || typeof content !== 'string' || content.trim().length < 200) {
    return true;
  }
  return /\[\[[^\]\n]{2,80}\]\]/.test(content);
}

function normalizePortableFileUrl(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const normalized = rawPath.replace(/\\/g, '/').trim();
  if (!normalized) return null;
  if (normalized.startsWith('/files/')) return normalized;

  const workspaceNorm = workspaceRoot.replace(/\\/g, '/');
  if (normalized.startsWith(workspaceNorm + '/')) {
    const rel = normalized.slice(workspaceNorm.length + 1);
    return `/files/${rel}`;
  }

  const outputIdx = normalized.indexOf('output/');
  if (outputIdx >= 0) {
    return `/files/${normalized.slice(outputIdx)}`;
  }

  const reportsIdx = normalized.indexOf('reports/');
  if (reportsIdx >= 0) {
    return `/files/${normalized.slice(reportsIdx)}`;
  }

  return null;
}

function normalizeApplicationRecord(app) {
  if (!app || typeof app !== 'object') return app;
  return {
    ...app,
    resume_pdf: normalizePortableFileUrl(app.resume_pdf) || app.resume_pdf || null,
    resume_html: normalizePortableFileUrl(app.resume_html) || app.resume_html || null,
    report_file: normalizePortableFileUrl(app.report_file) || app.report_file || null,
    interview_prep_file: normalizePortableFileUrl(app.interview_prep_file) || app.interview_prep_file || null
  };
}

function ensureWorkspaceSqliteSchema(db) {
  db.exec(`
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

function syncApplicationUpdatesToSqlite(updatedApps, { reconcile = false } = {}) {
  if (!Array.isArray(updatedApps)) return;
  if (!reconcile && updatedApps.length === 0) return;
  let db = null;
  try {
    ensureWorkspaceDirs();
    db = new Database(dbFile, { timeout: 10000 });
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 10000');
    ensureWorkspaceSqliteSchema(db);
    const upsertStmt = db.prepare(`
      INSERT OR REPLACE INTO applications (
        id, company, role, location, grade, score, status, url, created_at, updated_at, raw_data
      ) VALUES (
        @id, @company, @role, @location, @grade, @score, @status, @url, @created_at, @updated_at, @raw_data
      )
    `);
    const deleteStmt = db.prepare('DELETE FROM applications WHERE id = ?');
    const tx = db.transaction((apps) => {
      const now = Date.now();
      const keepIds = new Set();
      for (const app of apps) {
        if (!app || !app.id) continue;
        const idStr = String(app.id);
        keepIds.add(idStr);
        upsertStmt.run({
          id: idStr,
          company: app.company || '',
          role: app.role || '',
          location: app.location || '',
          grade: app.grade || null,
          score: typeof app.score === 'number' ? app.score : null,
          status: app.status || 'evaluated',
          url: app.url || app.apply_url || '',
          created_at: Number(app.created_at) || Date.parse(app.evaluated_at || app.timestamp || '') || now,
          updated_at: now,
          raw_data: JSON.stringify(app)
        });
      }
      if (reconcile) {
        const existingRows = db.prepare('SELECT id FROM applications').all();
        for (const row of existingRows) {
          if (!keepIds.has(String(row.id))) {
            deleteStmt.run(row.id);
          }
        }
      }
    });
    tx(updatedApps);
  } catch (err) {
    console.warn('syncApplicationUpdatesToSqlite failed:', err.message);
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

function syncScanResultsToSqlite(scanItems) {
  if (!Array.isArray(scanItems) || scanItems.length === 0) return;
  let db = null;
  try {
    ensureWorkspaceDirs();
    db = new Database(dbFile, { timeout: 10000 });
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 10000');
    ensureWorkspaceSqliteSchema(db);
    const upsertStmt = db.prepare(`
      INSERT OR REPLACE INTO scan_results (
        url, job_key, company, role, location, grade, score, source, status,
        eval_attempts, created_at, updated_at, raw_data
      ) VALUES (
        @url, @job_key, @company, @role, @location, @grade, @score, @source, @status,
        @eval_attempts, @created_at, @updated_at, @raw_data
      )
    `);
    const tx = db.transaction((items) => {
      const now = Date.now();
      for (const item of items) {
        if (!item || (!item.url && !item.link)) continue;
        const url = item.url || item.link;
        upsertStmt.run({
          url,
          job_key: jobKey(item),
          company: item.company || '',
          role: item.role || item.title || '',
          location: item.location || '',
          grade: item.grade || null,
          score: typeof item.score === 'number' ? item.score : null,
          source: item.source || '',
          status: item.status || 'new',
          eval_attempts: Number(item.eval_attempts) || 0,
          created_at: Number(item.scanned_at || item.created_at) || now,
          updated_at: now,
          raw_data: JSON.stringify(item)
        });
      }
    });
    tx(scanItems);
  } catch (err) {
    console.warn('syncScanResultsToSqlite failed:', err.message);
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

function deleteApplicationFromSqlite(id) {
  if (!fs.existsSync(dbFile)) return;
  let db = null;
  try {
    db = new Database(dbFile, { timeout: 10000 });
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 10000');
    ensureWorkspaceSqliteSchema(db);
    db.prepare('DELETE FROM applications WHERE id = ?').run(String(id));
  } catch (err) {
    console.warn('deleteApplicationFromSqlite failed:', err.message);
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

function loadAppsFromWorkspace() {
  const raw = readJsonSafe(appsFile, []);
  return Array.isArray(raw) ? raw.map(normalizeApplicationRecord) : [];
}

function buildConfigPayload() {
  const env = parseEnvSafe();
  const baseDefaults = readJsonSafe(baseConfigFile, {});
  const localConfig = readJsonSafe(configFile, {});

  let cvContent = '';
  try {
    if (fs.existsSync(cvFile)) {
      cvContent = fs.readFileSync(cvFile, 'utf8');
    }
  } catch {}

  const rawKey = (env.GEMINI_API_KEY || '').trim();
  const rawGroqKey = (env.GROQ_API_KEY || '').trim();
  const hasKey = Boolean(rawKey && !/YOUR_GEMINI_API_KEY/i.test(rawKey));
  const hasGroqKey = Boolean(rawGroqKey && !/YOUR_GROQ_API_KEY/i.test(rawGroqKey));
  const hasCv = Boolean(cvContent && !isPlaceholderCv(cvContent));
  const cvWords = cvContent.trim() ? cvContent.trim().split(/\s+/).filter(Boolean).length : 0;

  return {
    name: localConfig.name ?? STARTER_DEFAULTS.name,
    experience_level: localConfig.experience_level ?? STARTER_DEFAULTS.experience_level,
    experience_years: localConfig.experience_years ?? STARTER_DEFAULTS.experience_years,
    expected_ctc_lpa: localConfig.expected_ctc_lpa ?? STARTER_DEFAULTS.expected_ctc_lpa,
    gemini_model: env.GEMINI_MODEL || localConfig.gemini_model || baseDefaults.gemini_model || STARTER_DEFAULTS.gemini_model,
    groq_model: env.GROQ_MODEL || localConfig.groq_model || baseDefaults.groq_model || STARTER_DEFAULTS.groq_model,
    groq_prescreen_enabled: localConfig.groq_prescreen_enabled ?? (env.GROQ_PRESCREEN_ENABLED !== undefined ? env.GROQ_PRESCREEN_ENABLED !== 'false' : STARTER_DEFAULTS.groq_prescreen_enabled),
    allow_groq_scoring_fallback: localConfig.allow_groq_scoring_fallback ?? (env.ALLOW_GROQ_SCORING_FALLBACK !== undefined ? env.ALLOW_GROQ_SCORING_FALLBACK === 'true' : STARTER_DEFAULTS.allow_groq_scoring_fallback),
    target_roles: Array.isArray(localConfig.target_roles)
      ? localConfig.target_roles
      : STARTER_DEFAULTS.target_roles,
    target_locations: Array.isArray(localConfig.target_locations)
      ? localConfig.target_locations
      : STARTER_DEFAULTS.target_locations,
    disabled_sources: Array.isArray(localConfig.disabled_sources)
      ? localConfig.disabled_sources
      : STARTER_DEFAULTS.disabled_sources,
    cv_content: cvContent,
    cv_word_count: cvWords,
    has_key: hasKey,
    has_groq_key: hasGroqKey,
    masked_key: hasKey ? maskKey(rawKey) : '',
    masked_groq_key: hasGroqKey ? maskKey(rawGroqKey) : '',
    has_cv: hasCv,
    configured: Boolean(hasKey && hasCv)
  };
}

function getExecutionCwd() {
  if (repoRoot.includes('.asar')) {
    return workspaceRoot;
  }
  return repoRoot;
}

/**
 * Build the environment for every child pipeline process (scan / evaluate / resume /
 * ATS / interview prep).
 *
 * This used to spread `...process.env`, which handed session signing material and
 * workspace encryption material to every spawned worker. It now goes through the
 * same allowlist the CLI runner uses (process-runner.mjs), so a single change here
 * covers all five spawn sites instead of patching each call site.
 */
export function getIsolatedChildEnv(extra = {}) {
  const env = parseEnvSafe();
  const localConfig = readJsonSafe(configFile, {});

  return sanitizeChildEnv(process.env, {
    ELECTRON_RUN_AS_NODE: '1',
    JOBSTRIDER_ISOLATED: '1',
    JOBSTRIDER_TEST_WORKSPACE: workspaceRoot,
    JOBSTRIDER_DATA_DIR: dataDir,
    JOB_OPS_DATA_DIR: dataDir,
    JOBSTRIDER_CV_FILE: cvFile,
    JOBSTRIDER_CONFIG_LOCAL_FILE: configFile,
    JOBSTRIDER_ENV_FILE: envFile,
    JOBSTRIDER_OUTPUT_DIR: outputDir,
    JOBSTRIDER_REPORTS_DIR: reportsDir,
    GEMINI_API_KEY: env.GEMINI_API_KEY || '',
    GROQ_API_KEY: env.GROQ_API_KEY || '',
    GEMINI_MODEL: env.GEMINI_MODEL || STARTER_DEFAULTS.gemini_model,
    GROQ_MODEL: env.GROQ_MODEL || STARTER_DEFAULTS.groq_model,
    GROQ_PRESCREEN_ENABLED: String(localConfig.groq_prescreen_enabled ?? true),
    ALLOW_GROQ_SCORING_FALLBACK: String(Boolean(localConfig.allow_groq_scoring_fallback)),
    CI: '1',
    FORCE_COLOR: '0',
    ...extra,
  });
}

function mapExperienceYears(levelSlug) {
  if (levelSlug === '0-1yr') return 1;
  if (levelSlug === '1-3yr') return 3;
  if (levelSlug === '3+yr') return 4;
  return 0;
}

async function extractPdfText(pdfBuffer) {
  const v2Path = path.resolve(repoRoot, 'node_modules/pdf-parse/dist/pdf-parse/esm/index.js');
  const mod = fs.existsSync(v2Path)
    ? await import(pathToFileURL(v2Path).href)
    : await import('pdf-parse');

  const PDFParseClass = mod.PDFParse || mod.default?.PDFParse;
  if (typeof PDFParseClass === 'function') {
    const parser = new PDFParseClass({ data: pdfBuffer });
    try {
      const result = await parser.getText();
      return normalizeCvText(result?.text || '');
    } finally {
      await parser.destroy?.().catch(() => {});
    }
  }
  if (typeof mod.default === 'function') {
    const parsed = await mod.default(pdfBuffer);
    return normalizeCvText(parsed?.text || '');
  }
  throw new Error('PDF parser module could not be initialized.');
}

function buildActivityFeed() {
  const apps = loadAppsFromWorkspace().slice(0, 12);
  return apps.map((a) => ({
    id: a.id,
    title: `${a.company || 'Company'} — ${a.role || 'Role'}`,
    description: `Match score ${Number(a.score || 0).toFixed(1)}/10 (Grade ${a.grade || '?'})${a.resume_pdf ? ' • Tailored resume ready' : ''}`,
    timestamp: a.timestamp || a.evaluated_at || new Date().toISOString()
  }));
}

function friendlyLogError(rawError) {
  const msg = String(rawError || 'Unexpected error');
  if (/API_KEY_INVALID|API key not valid/i.test(msg)) {
    return 'Your Google Gemini API key looks invalid. Please double-check and paste a fresh key from Google AI Studio.';
  }
  if (/groq/i.test(msg) && /invalid api key|unauthorized|401|403/i.test(msg)) {
    return 'Your Groq API key looks invalid. Please double-check your Groq key in Settings.';
  }
  if (/groq/i.test(msg) && /quota|429|rate.?limit/i.test(msg)) {
    return 'Groq rate or quota limit reached for now. Please wait a minute or try again later.';
  }
  if (/quota|429|RESOURCE_EXHAUSTED/i.test(msg)) {
    return 'Google Gemini free quota limit reached for now. Please wait a minute or try again later.';
  }
  if (/cv\.md missing|template text|placeholder/i.test(msg)) {
    return 'Please upload your PDF resume or paste at least 200 characters of resume details first.';
  }
  return msg;
}

// 1. Auth / Local Workspace Session
router.get('/auth/session', (_req, res) => {
  const cfg = buildConfigPayload();
  res.json({
    user: {
      id: 1,
      name: cfg.name || 'Job Seeker',
      email: 'local@jobstrider.app',
      experienceLevel: cfg.experience_level
    }
  });
});

router.post('/auth/local', (req, res) => {
  if (!isExactAllowedUiOrigin(req)) {
    return res.status(403).json({ error: 'Origin not allowed for local token issuance.' });
  }
  const cfg = buildConfigPayload();
  res.json({
    user: {
      id: 1,
      name: cfg.name || 'Job Seeker',
      email: 'local@jobstrider.app',
      experienceLevel: cfg.experience_level
    },
    token: SESSION_TOKEN
  });
});

router.post('/auth/login', (req, res) => {
  if (!isExactAllowedUiOrigin(req)) {
    return res.status(403).json({ error: 'Origin not allowed for local token issuance.' });
  }
  res.json({
    user: { id: 1, name: 'Job Seeker', email: 'local@jobstrider.app' },
    token: SESSION_TOKEN
  });
});

router.post('/auth/signup', (req, res) => {
  if (!isExactAllowedUiOrigin(req)) {
    return res.status(403).json({ error: 'Origin not allowed for local token issuance.' });
  }
  res.json({
    user: { id: 1, name: 'Job Seeker', email: 'local@jobstrider.app' },
    token: SESSION_TOKEN
  });
});

router.post('/auth/logout', (_req, res) => res.json({ ok: true }));
router.post('/auth/ticket', (_req, res) => res.json({ ticket: 'local-ticket', expiresInSeconds: 86400 }));

// 2. Configuration & Resume Profile
router.get('/config', (_req, res) => {
  res.json(buildConfigPayload());
});

router.get('/config/status', (_req, res) => {
  const cfg = buildConfigPayload();
  res.json({
    configured: cfg.configured,
    hasKey: cfg.has_key,
    hasCv: cfg.has_cv
  });
});

router.post('/config/test-key', async (req, res) => {
  try {
    const { api_key, gemini_model } = req.body || {};
    const env = parseEnvSafe();
    const key = (api_key || env.GEMINI_API_KEY || '').trim();
    const modelName = gemini_model || env.GEMINI_MODEL || STARTER_DEFAULTS.gemini_model;
    if (!key) {
      return res.status(400).json({ ok: false, error: 'Please paste a Google Gemini API key to test.' });
    }
    const genAI = new GoogleGenerativeAI(key);
    const model = genAI.getGenerativeModel({ model: modelName });
    try {
      const result = await model.generateContent('Reply with OK.');
      const text = result?.response?.text() || 'OK';
      return res.json({ ok: true, model: modelName, sample: text.trim() });
    } catch (rawErr) {
      const err = normalizeGeminiError(rawErr);
      if (err.kind === 'quota_day' || err.kind === 'rate_minute') {
        return res.json({
          ok: true,
          model: modelName,
          sample: 'OK (quota-limited)',
          quotaLimited: true
        });
      }
      throw rawErr;
    }
  } catch (err) {
    res.status(400).json({ ok: false, error: friendlyLogError(err.message) });
  }
});

router.post('/config/update-key', (req, res) => {
  try {
    const { key, gemini_api_key, model, gemini_model, groq_api_key, groq_model } = req.body || {};
    const rawCandidate = key ?? gemini_api_key;
    if (typeof rawCandidate !== 'string' || !rawCandidate.trim()) {
      return res.status(400).json({ error: 'API key must be a non-empty string.' });
    }
    if (/[\r\n\0]/.test(rawCandidate)) {
      return res.status(400).json({ error: 'API key cannot contain newline or control characters.' });
    }
    const effectiveKey = rawCandidate.trim();
    if (!effectiveKey || /YOUR_GEMINI_API_KEY/i.test(effectiveKey)) {
      return res.status(400).json({ error: 'Please paste a real Google Gemini API key.' });
    }
    const updates = { GEMINI_API_KEY: effectiveKey };
    const effectiveModel = typeof (model || gemini_model) === 'string' ? (model || gemini_model).trim() : '';
    if (effectiveModel) updates.GEMINI_MODEL = effectiveModel;
    if (typeof groq_api_key === 'string') updates.GROQ_API_KEY = groq_api_key.replace(/[\r\n\0]+/g, '').trim();
    if (typeof groq_model === 'string' && groq_model.trim()) updates.GROQ_MODEL = groq_model.trim();
    saveEnvKeys(updates);
    res.json({ ok: true, message: 'AI key saved and ready.', config: buildConfigPayload() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/config/test-groq-key', async (req, res) => {
  try {
    const { api_key } = req.body || {};
    const env = parseEnvSafe();
    const key = (api_key || env.GROQ_API_KEY || '').trim();
    if (!key || /YOUR_GROQ_API_KEY/i.test(key)) {
      return res.status(400).json({ ok: false, error: 'Please paste a Groq API key to test.' });
    }
    const resp = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${key}` }
    });
    if (!resp.ok) {
      const errText = await resp.text();
      return res.status(400).json({ ok: false, error: friendlyLogError(errText || `Groq auth failed (${resp.status})`) });
    }
    const payload = await resp.json();
    const models = (payload?.data || [])
      .map((m) => m.id)
      .filter((id) => id && !/whisper|guard|tts/i.test(id))
      .slice(0, 12);
    res.json({ ok: true, models });
  } catch (err) {
    res.status(400).json({ ok: false, error: friendlyLogError(err.message) });
  }
});

router.post('/config/update-groq-key', (req, res) => {
  try {
    const { api_key, groq_api_key, groq_model } = req.body || {};
    const rawCandidate = api_key ?? groq_api_key;
    if (typeof rawCandidate !== 'string' || !rawCandidate.trim()) {
      return res.status(400).json({ error: 'Groq API key must be a non-empty string.' });
    }
    if (/[\r\n\0]/.test(rawCandidate)) {
      return res.status(400).json({ error: 'API key cannot contain newline or control characters.' });
    }
    const effectiveKey = rawCandidate.trim();
    if (!effectiveKey || /YOUR_GROQ_API_KEY/i.test(effectiveKey)) {
      return res.status(400).json({ error: 'Please paste a real Groq API key.' });
    }
    const updates = { GROQ_API_KEY: effectiveKey };
    if (typeof groq_model === 'string' && groq_model.trim()) {
      updates.GROQ_MODEL = groq_model.trim();
    }
    saveEnvKeys(updates);
    res.json({ ok: true, message: 'Groq key saved and ready.', config: buildConfigPayload() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/config', (req, res) => {
  try {
    const {
      name,
      experience_level,
      experience_years,
      expected_ctc_lpa,
      gemini_api_key,
      gemini_model,
      groq_api_key,
      groq_model,
      groq_prescreen_enabled,
      allow_groq_scoring_fallback,
      clear_gemini_key,
      clear_groq_key,
      target_roles,
      target_locations,
      disabled_sources,
      cv_content
    } = req.body || {};

    const envUpdates = {};
    if (clear_gemini_key) {
      envUpdates.GEMINI_API_KEY = null;
    } else if (typeof gemini_api_key === 'string' && gemini_api_key.trim()) {
      if (/[\r\n\0]/.test(gemini_api_key)) {
        return res.status(400).json({ ok: false, error: 'API key cannot contain newline or control characters.' });
      }
      const cleanedKey = gemini_api_key.trim();
      if (/YOUR_GEMINI_API_KEY/i.test(cleanedKey)) {
        return res.status(400).json({ ok: false, error: 'Please paste a real Google Gemini API key.' });
      }
      envUpdates.GEMINI_API_KEY = cleanedKey;
    }
    if (typeof gemini_model === 'string' && gemini_model.trim()) envUpdates.GEMINI_MODEL = gemini_model.trim();
    if (clear_groq_key) {
      envUpdates.GROQ_API_KEY = null;
    } else if (typeof groq_api_key === 'string' && groq_api_key.trim()) {
      if (/[\r\n\0]/.test(groq_api_key)) {
        return res.status(400).json({ ok: false, error: 'Groq API key cannot contain newline or control characters.' });
      }
      envUpdates.GROQ_API_KEY = groq_api_key.replace(/[\r\n\0]+/g, '').trim();
    }
    if (typeof groq_model === 'string' && groq_model.trim()) envUpdates.GROQ_MODEL = groq_model.trim();
    if (Object.keys(envUpdates).length > 0) {
      saveEnvKeys(envUpdates);
    }

    const currentConfig = readJsonSafe(configFile, {});
    const resolvedLevel = typeof experience_level === 'string'
      ? experience_level
      : (currentConfig.experience_level ?? STARTER_DEFAULTS.experience_level);
    const parsedExpYears = Number(experience_years);
    const cleanStringList = (arr) =>
      arr
        .filter((item) => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && item.length <= 100);

    let cleanSalary = undefined;
    if (expected_ctc_lpa !== undefined && expected_ctc_lpa !== null) {
      const rawSalary = String(expected_ctc_lpa).trim();
      if (rawSalary === '') {
        cleanSalary = '';
      } else {
        const numSalary = Number(rawSalary);
        if (Number.isFinite(numSalary) && numSalary < 0) {
          return res.status(400).json({ ok: false, error: 'Expected CTC (LPA) cannot be negative.' });
        }
        cleanSalary = rawSalary;
      }
    }

    const newConfig = {
      ...STARTER_DEFAULTS,
      ...currentConfig,
      ...(typeof name === 'string' ? { name: name.trim().slice(0, 120) } : {}),
      ...(typeof experience_level === 'string' ? { experience_level: resolvedLevel } : {}),
      ...(experience_years !== undefined
        ? { experience_years: Number.isFinite(parsedExpYears) ? Math.max(0, parsedExpYears) : mapExperienceYears(resolvedLevel) }
        : experience_level !== undefined
          ? { experience_years: mapExperienceYears(resolvedLevel) }
          : {}),
      ...(cleanSalary !== undefined ? { expected_ctc_lpa: cleanSalary } : {}),
      ...(typeof gemini_model === 'string' && gemini_model.trim() ? { gemini_model: gemini_model.trim() } : {}),
      ...(typeof groq_model === 'string' && groq_model.trim() ? { groq_model: groq_model.trim() } : {}),
      ...(typeof groq_prescreen_enabled === 'boolean' ? { groq_prescreen_enabled } : {}),
      ...(typeof allow_groq_scoring_fallback === 'boolean' ? { allow_groq_scoring_fallback } : {}),
      ...(Array.isArray(target_roles) ? { target_roles: cleanStringList(target_roles) } : {}),
      ...(Array.isArray(target_locations) ? { target_locations: cleanStringList(target_locations) } : {}),
      ...(Array.isArray(disabled_sources) ? { disabled_sources: cleanStringList(disabled_sources) } : {})
    };
    writeJsonAtomic(configFile, newConfig);

    if (typeof cv_content === 'string') {
      ensureWorkspaceDirs();
      fs.writeFileSync(cvFile, cv_content, 'utf8');
    }

    res.json({ ok: true, message: 'Preferences saved.', config: buildConfigPayload() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.post('/config/cv-pdf', async (req, res) => {
  try {
    const pdfBuffer = req.body;
    if (!pdfBuffer || !Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
      return res.status(400).json({ error: 'Please select a valid PDF file.' });
    }
    let extractedText = '';
    try {
      extractedText = await extractPdfText(pdfBuffer);
    } catch (parseErr) {
      return res.status(400).json({
        error: parseErr?.message || 'Invalid or corrupted PDF file.'
      });
    }
    if (!extractedText || extractedText.length < 40) {
      return res.status(400).json({
        error: 'Could not read enough text from this PDF (it may be a scanned image). Try pasting your resume text instead.'
      });
    }
    ensureWorkspaceDirs();
    fs.writeFileSync(cvFile, extractedText, 'utf8');
    const config = buildConfigPayload();
    res.json({
      ok: true,
      charCount: extractedText.length,
      warning: extractedText.length < 200
        ? 'Extracted resume text is short (<200 characters). Add more details in Edit Resume so AI scoring works reliably.'
        : null,
      cv_content: extractedText,
      config
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to read PDF file.' });
  }
});

// 3. Applications Tracker CRUD
router.get('/applications', (_req, res) => {
  res.json(loadAppsFromWorkspace());
});

router.patch('/applications/:id', (req, res) => {
  const { id } = req.params;
  const { status } = req.body || {};
  if (status !== undefined && (typeof status !== 'string' || !ALLOWED_STATUSES.has(status))) {
    return res.status(400).json({ error: `Invalid status. Allowed: ${Array.from(ALLOWED_STATUSES).join(', ')}` });
  }
  const result = withFileLockSync(appsFile, () => {
    const items = readJsonSafe(appsFile, []);
    let found = null;
    const nowIso = new Date().toISOString();
    const updated = items.map((app) => {
      if (String(app.id) === String(id)) {
        const nextStatus = status || app.status;
        const shouldSetAppliedAt =
          nextStatus === 'applied' && (app.status !== 'applied' || !app.applied_at);
        found = {
          ...app,
          status: nextStatus,
          ...(shouldSetAppliedAt ? { applied_at: nowIso } : {}),
          updated_at: nowIso
        };
        return found;
      }
      return app;
    });
    if (!found) return null;
    writeJsonAtomic(appsFile, updated);
    syncApplicationUpdatesToSqlite([found]);
    return normalizeApplicationRecord(found);
  });
  if (result) return res.json(result);
  return res.status(404).json({ error: 'Application not found' });
});

router.patch('/applications', (req, res) => {
  const { ids = [], status = 'applied' } = req.body || {};
  if (typeof status !== 'string' || !ALLOWED_STATUSES.has(status)) {
    return res.status(400).json({ error: `Invalid status. Allowed: ${Array.from(ALLOWED_STATUSES).join(', ')}` });
  }
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.json({ ok: true, updatedCount: 0, applications: loadAppsFromWorkspace() });
  }
  const idSet = new Set(ids.map(String));
  const payload = withFileLockSync(appsFile, () => {
    const items = readJsonSafe(appsFile, []);
    const changed = [];
    const nowIso = new Date().toISOString();
    const updated = items.map((app) => {
      if (idSet.has(String(app.id))) {
        const shouldSetAppliedAt =
          status === 'applied' && (app.status !== 'applied' || !app.applied_at);
        const next = {
          ...app,
          status,
          ...(shouldSetAppliedAt ? { applied_at: nowIso } : {}),
          updated_at: nowIso
        };
        changed.push(next);
        return next;
      }
      return app;
    });
    writeJsonAtomic(appsFile, updated);
    if (changed.length) syncApplicationUpdatesToSqlite(changed);
    return { ok: true, updatedCount: changed.length, applications: updated.map(normalizeApplicationRecord) };
  });
  res.json(payload);
});

router.delete('/applications/:id', (req, res) => {
  const { id } = req.params;
  const result = withFileLockSync(appsFile, () => {
    const items = readJsonSafe(appsFile, []);
    const next = items.filter((app) => String(app.id) !== String(id));
    if (next.length === items.length) return null;
    writeJsonAtomic(appsFile, next);
    deleteApplicationFromSqlite(id);
    return next.map(normalizeApplicationRecord);
  });
  if (!result) {
    return res.status(404).json({ error: 'Application not found' });
  }
  res.json({ ok: true, applications: result });
});

// ATS Report Audit Endpoint
router.get('/applications/:id/ats-report', async (req, res) => {
  const { id } = req.params;
  const items = readJsonSafe(appsFile, []);
  const app = items.find((a) => String(a.id) === String(id));
  if (!app) return res.status(404).json({ error: 'Application not found' });

  if (app.ats_report) {
    return res.json({ ok: true, atsReport: app.ats_report, atsScore: app.ats_score });
  }

  if (app.resume_pdf) {
    try {
      const rel = String(app.resume_pdf).replace(/^\/+/, '').replace(/^files\//, '');
      const allowedOutputRoot = path.resolve(workspaceRoot, 'output');
      const allowedRootNorm = allowedOutputRoot.endsWith(path.sep) ? allowedOutputRoot : allowedOutputRoot + path.sep;
      const candidatePath = path.resolve(workspaceRoot, rel);
      if (!candidatePath.startsWith(allowedRootNorm)) {
        return res.status(403).json({ error: 'Access denied: resume path outside workspace output.' });
      }
      if (fs.existsSync(candidatePath)) {
        const realOutputRoot = fs.realpathSync(allowedOutputRoot);
        const realOutputNorm = realOutputRoot.endsWith(path.sep) ? realOutputRoot : realOutputRoot + path.sep;
        const pdfLocalPath = fs.realpathSync(candidatePath);
        if (!pdfLocalPath.startsWith(realOutputNorm)) {
          return res.status(403).json({ error: 'Access denied: resume path outside workspace output.' });
        }
        const config = readJsonSafe(configFile, {});
        const audit = await verifyPdfAts(pdfLocalPath, {
          jobDescription: app.content || '',
          candidateName: config.name || 'Candidate'
        });
        return res.json({ ok: true, atsReport: audit, atsScore: audit.atsScore });
      }
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  return res.json({ ok: true, atsScore: null, atsReport: null, message: 'No resume PDF found to audit' });
});

// Interview Prep Dossier Endpoints
router.post('/applications/:id/interview-prep', (req, res) => {
  const { id } = req.params;
  const items = readJsonSafe(appsFile, []);
  const app = items.find((a) => String(a.id) === String(id));
  if (!app) return res.status(404).json({ error: 'Application not found' });

  const cfg = buildConfigPayload();
  if (!cfg.has_cv) {
    return res.status(400).json({ error: 'Please upload or paste your resume first.' });
  }
  if (!cfg.has_key && !cfg.has_groq_key) {
    return res.status(400).json({ error: 'Please connect an AI API key first.' });
  }

  const args = [
    path.resolve(repoRoot, 'interview-prep.mjs'),
    '--non-interactive',
    '--json',
    `--job-id=${String(id)}`
  ];

  const child = spawn(process.execPath, args, {
    cwd: getExecutionCwd(),
    env: getIsolatedChildEnv()
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  child.on('error', (err) => {
    return res.status(500).json({ error: `Failed to generate interview prep: ${err.message}` });
  });

  child.on('close', (code) => {
    const match = stdout.match(/INTERVIEW_PREP_JSON:(.+)/);
    if (code === 0 && match) {
      try {
        const parsed = JSON.parse(match[1].trim());
        const rawApps = readJsonSafe(appsFile, []);
        const updatedApp = Array.isArray(rawApps)
          ? rawApps.find((a) => String(a.id) === String(id))
          : null;
        if (updatedApp) {
          syncApplicationUpdatesToSqlite([updatedApp]);
        }
        return res.json({
          ok: true,
          prepData: parsed.prepData,
          markdown: parsed.markdown,
          applications: loadAppsFromWorkspace()
        });
      } catch {}
    }
    return res.status(500).json({ error: friendlyLogError(stderr || stdout || 'Failed to generate interview prep.') });
  });
});

router.get('/applications/:id/interview-prep', (req, res) => {
  const { id } = req.params;
  const items = readJsonSafe(appsFile, []);
  const app = items.find((a) => String(a.id) === String(id));
  if (!app) return res.status(404).json({ error: 'Application not found' });

  if (app.interview_prep) {
    return res.json({ ok: true, prepData: app.interview_prep });
  }
  return res.json({ ok: true, prepData: null });
});

// Outreach & Stale Applications Endpoints
router.get('/ops/stale-applications', (_req, res) => {
  const items = readJsonSafe(appsFile, []);
  const config = readJsonSafe(configFile, {});
  const candidateName = (config.name || '').trim();
  const stale = findStaleApplications(items, 10);
  const formatSubDate = (raw) => {
    if (!raw) return 'recently';
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? String(raw) : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const enriched = stale.map((app) => ({
    ...normalizeApplicationRecord(app),
    suggestedFollowUpEmail: generateFollowUpEmail({
      candidateName,
      company: app.company,
      role: app.role,
      submissionDate: formatSubDate(app.applied_at || app.date_applied || app.timestamp),
      keyStrength: (app.strengths || [])[0] || ''
    }),
    suggestedLinkedInNote: generateLinkedInNote({
      candidateName,
      company: app.company,
      role: app.role
    })
  }));
  res.json({ ok: true, staleApplications: enriched });
});

router.post('/applications/:id/outreach', (req, res) => {
  const { id } = req.params;
  const items = readJsonSafe(appsFile, []);
  const app = items.find((a) => String(a.id) === String(id));
  if (!app) return res.status(404).json({ error: 'Application not found' });

  const config = readJsonSafe(configFile, {});
  const candidateName = (config.name || '').trim();

  const email = generateFollowUpEmail({
    candidateName,
    company: app.company,
    role: app.role,
    submissionDate: app.applied_at || app.date_applied || 'recently',
    keyStrength: (app.strengths || [])[0] || ''
  });

  const linkedIn = generateLinkedInNote({
    candidateName,
    company: app.company,
    role: app.role
  });

  const coverNote = generateCoverNote({
    candidateName,
    company: app.company,
    role: app.role,
    skills: app.strengths || [],
    fitSummary: app.fit_summary || ''
  });

  res.json({ ok: true, email, linkedIn, coverNote });
});

// 4. Job Discovery / Scanner & Live SSE Stream
router.get('/scan-results', (_req, res) => {
  const results = readJsonSafe(scanFile, []);
  res.json(Array.isArray(results) ? results : []);
});

router.get('/scan/status', (_req, res) => {
  const stream = pipelines.scan;
  res.json({
    status: stream.status,
    phase: stream.phase,
    mode: stream.mode || null,
    logs: stream.logs
  });
});

router.get('/scan/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const stream = pipelines.scan;
  stream.clients.add(res);
  res.write(
    `data: ${JSON.stringify({
      type: 'init',
      status: stream.status,
      phase: stream.phase,
      logs: stream.logs
    })}\n\n`
  );

  req.on('close', () => {
    stream.clients.delete(res);
  });
});

router.post('/scan', (req, res) => {
  const stream = pipelines.scan;
  if (stream.status === 'running') {
    return res.status(409).json({ error: 'A job search is already running.' });
  }

  const { mode = 'scan', sources = [], keywords = '', limit = 12, autoTailor = false } = req.body || {};
  const cfg = buildConfigPayload();
  if (mode === 'autoflow' && (!cfg.has_key || !cfg.has_cv)) {
    return res.status(400).json({
      error: !cfg.has_cv
        ? 'Please add your resume first so AI can match jobs for you.'
        : 'Please connect your free Google Gemini key first so AI can score jobs.'
    });
  }

  const safeSources = Array.isArray(sources)
    ? sources.map((s) => String(s || '').trim().toLowerCase()).filter((s) => ALLOWED_SOURCES.has(s))
    : [];
  if (Array.isArray(sources) && sources.length > 0 && safeSources.length === 0) {
    return res.status(400).json({ error: 'No valid job board sources were selected.' });
  }

  const script = mode === 'autoflow' ? 'autoflow.mjs' : 'scanner.mjs';
  const args = [path.resolve(repoRoot, script), '--non-interactive', '--headless'];
  if (safeSources.length) {
    args.push(`--sources=${safeSources.join(',')}`);
  }
  if (typeof keywords === 'string' && keywords.trim()) {
    args.push(`--keywords=${keywords.replace(/[\r\n\0]+/g, ' ').trim()}`);
  }
  if (mode === 'autoflow') {
    args.push('--yes', `--limit=${Math.max(1, Math.min(30, Number(limit) || 12))}`);
    if (autoTailor) args.push('--auto-tailor');
  }

  stream.status = 'running';
  stream.phase = 'scanning';
  stream.mode = mode;
  stream.cancelled = false;
  stream.startedAt = Date.now();
  stream.logs = [
    mode === 'autoflow'
      ? 'Starting Smart Job Search + AI Scoring...'
      : 'Scanning selected job boards for matching openings...'
  ];
  broadcastStream('scan', { type: 'status', status: 'running', phase: 'scanning' });
  broadcastStream('scan', { type: 'log', message: stream.logs[0] });

  const child = spawn(process.execPath, args, {
    cwd: getExecutionCwd(),
    env: getIsolatedChildEnv()
  });
  stream.child = child;

  const handleLine = (line, isErr = false) => {
    const clean = line.trim();
    if (!clean) return;
    if (/2\.\s*Evaluating/i.test(clean) || /BATCH PRE-RANKING/i.test(clean)) {
      stream.phase = 'evaluating';
      broadcastStream('scan', { type: 'phase', phase: 'evaluating' });
    } else if (/Generating tailored/i.test(clean) || /Tailoring resume/i.test(clean)) {
      stream.phase = 'tailoring';
      broadcastStream('scan', { type: 'phase', phase: 'tailoring' });
    }
    const formatted = isErr && !clean.startsWith('[') ? `[WARN] ${clean}` : clean;
    pushStreamLog('scan', formatted);
    broadcastStream('scan', { type: 'log', message: formatted });
  };

  child.stdout.on('data', (chunk) => {
    for (const line of chunk.toString().split(/\r?\n/)) handleLine(line, false);
  });

  child.stderr.on('data', (chunk) => {
    for (const line of chunk.toString().split(/\r?\n/)) handleLine(line, true);
  });

  child.on('error', (err) => {
    stream.child = null;
    stream.status = 'idle';
    stream.phase = 'error';
    const errMsg = `Failed to start scanner process: ${err.message}`;
    pushStreamLog('scan', errMsg);
    broadcastStream('scan', { type: 'log', message: errMsg });
    broadcastStream('scan', { type: 'error', message: errMsg });
    broadcastStream('scan', { type: 'status', status: 'idle', phase: 'error' });
  });

  child.on('close', (code) => {
    stream.child = null;
    stream.status = 'idle';
    if (stream.cancelled) {
      stream.phase = 'cancelled';
      broadcastStream('scan', { type: 'status', status: 'idle', phase: 'cancelled' });
      return;
    }
    const scanResults = readJsonSafe(scanFile, []);
    const applications = loadAppsFromWorkspace();
    const activity = buildActivityFeed();
    const okPartial = code === 2 && (scanResults.length > 0 || applications.length > 0);
    const isSuccess = code === 0 || okPartial;
    stream.phase = isSuccess ? 'done' : 'error';
    const finishMsg =
      code === 0
        ? `Done! Found ${scanResults.length} job posting(s) and ${applications.length} scored match(es).`
        : okPartial
          ? `Search complete (some job boards didn't respond). Found ${scanResults.length} posting(s) and ${applications.length} scored match(es).`
          : `Job search ended with an issue (code ${code}). Open details to inspect.`;
    pushStreamLog('scan', finishMsg);
    broadcastStream('scan', { type: 'log', message: finishMsg });
    broadcastStream('scan', {
      type: 'complete',
      code,
      status: isSuccess ? 'success' : 'error',
      message: finishMsg,
      scanResults,
      applications,
      activity
    });
    broadcastStream('scan', { type: 'status', status: 'idle', phase: stream.phase });
  });

  res.json({ ok: true, status: 'running', mode });
});

router.post('/scan/stop', (_req, res) => {
  const stream = pipelines.scan;
  if (stream.child && stream.status === 'running') {
    stream.cancelled = true;
    killChildTree(stream.child);
    stream.status = 'idle';
    stream.phase = 'cancelled';
    pushStreamLog('scan', 'Scan stopped by user.');
    broadcastStream('scan', { type: 'log', message: 'Scan stopped by user.' });
    broadcastStream('scan', { type: 'status', status: 'idle', phase: 'cancelled' });
  }
  res.json({ ok: true });
});

// 5. Evaluate Single Job or Scanned Batch + Live SSE Stream
router.get('/evaluate/status', (_req, res) => {
  const stream = pipelines.evaluate;
  res.json({
    status: stream.status,
    phase: stream.phase,
    mode: stream.mode || null,
    logs: stream.logs
  });
});

router.get('/evaluate/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const stream = pipelines.evaluate;
  stream.clients.add(res);
  res.write(
    `data: ${JSON.stringify({
      type: 'init',
      status: stream.status,
      phase: stream.phase,
      logs: stream.logs
    })}\n\n`
  );

  req.on('close', () => {
    stream.clients.delete(res);
  });
});

router.post('/evaluate/stop', (_req, res) => {
  const stream = pipelines.evaluate;
  if (stream.child && stream.status === 'running') {
    stream.cancelled = true;
    killChildTree(stream.child);
    stream.status = 'idle';
    stream.phase = 'cancelled';
    pushStreamLog('evaluate', 'Evaluation stopped by user.');
    broadcastStream('evaluate', { type: 'log', message: 'Evaluation stopped by user.' });
    broadcastStream('evaluate', { type: 'status', status: 'idle', phase: 'cancelled' });
  }
  res.json({ ok: true });
});

router.post('/evaluate', async (req, res) => {
  const stream = pipelines.evaluate;
  if (stream.status === 'running') {
    return res.status(409).json({ error: 'An AI job check is already running.' });
  }

  const { mode = 'single', jd = '', url = '', scanItem = null, limit = 10, retry_errors = false } = req.body || {};
  const cfg = buildConfigPayload();

  if (!cfg.has_cv) {
    return res.status(400).json({ error: 'Please upload or paste your resume first before checking a job.' });
  }
  if (!cfg.has_key) {
    return res.status(400).json({ error: 'Please connect your free Google Gemini key first to run AI matching.' });
  }

  stream.status = 'running';
  stream.phase = 'evaluating';
  stream.mode = mode;
  stream.cancelled = false;
  stream.startedAt = Date.now();
  stream.logs = [];
  broadcastStream('evaluate', { type: 'status', status: 'running', phase: 'evaluating' });

  // Batch-evaluate discovered scan results
  if (mode === 'scanned') {
    const args = [
      path.resolve(repoRoot, 'scan-evaluate.mjs'),
      '--non-interactive',
      '--mode=auto'
    ];
    if (limit !== 'all' && limit !== null) {
      const rawLimit = Number(limit);
      if (Number.isFinite(rawLimit) && rawLimit > 0) {
        args.push(`--limit=${Math.floor(rawLimit)}`);
      }
    }
    if (retry_errors === true || retry_errors === 'true') {
      args.push('--retry-errors');
    }
    pushStreamLog('evaluate', 'Evaluating top discovered jobs against your resume...');
    broadcastStream('evaluate', { type: 'log', message: stream.logs[0] });

    const child = spawn(process.execPath, args, {
      cwd: getExecutionCwd(),
      env: getIsolatedChildEnv()
    });
    stream.child = child;

    let stdout = '';
    let responded = false;
    child.stdout.on('data', (d) => {
      const chunk = d.toString();
      if (stdout.length < 256 * 1024) stdout += chunk;
      for (const line of chunk.split(/\r?\n/)) {
        const clean = line.trim();
        if (clean) {
          pushStreamLog('evaluate', clean);
          broadcastStream('evaluate', { type: 'log', message: clean });
        }
      }
    });
    child.stderr.on('data', (d) => {
      for (const line of d.toString().split(/\r?\n/)) {
        const clean = line.trim();
        if (clean) {
          pushStreamLog('evaluate', clean);
          broadcastStream('evaluate', { type: 'log', message: clean });
        }
      }
    });

    child.on('error', (err) => {
      stream.child = null;
      stream.status = 'idle';
      stream.phase = 'error';
      if (responded) return;
      responded = true;
      const errMsg = `Failed to start batch evaluate process: ${err.message}`;
      pushStreamLog('evaluate', errMsg);
      broadcastStream('evaluate', { type: 'log', message: errMsg });
      broadcastStream('evaluate', { type: 'error', message: errMsg });
      broadcastStream('evaluate', { type: 'status', status: 'idle', phase: 'error' });
      return res.status(500).json({ error: errMsg });
    });

    child.on('close', (code) => {
      stream.child = null;
      stream.status = 'idle';
      if (responded) return;
      responded = true;
      if (stream.cancelled) {
        stream.phase = 'cancelled';
        broadcastStream('evaluate', { type: 'status', status: 'idle', phase: 'cancelled' });
        return res.status(499).json({ ok: false, cancelled: true, error: 'Evaluation stopped by user.' });
      }
      const rawApps = readJsonSafe(appsFile, []);
      const scanResults = readJsonSafe(scanFile, []);
      if (Array.isArray(rawApps)) syncApplicationUpdatesToSqlite(rawApps, { reconcile: true });
      if (Array.isArray(scanResults)) syncScanResultsToSqlite(scanResults);
      const applications = loadAppsFromWorkspace();
      if (code === 0 || code === 2) {
        stream.phase = 'done';
        broadcastStream('evaluate', { type: 'status', status: 'success', phase: 'done' });
        return res.json({
          ok: true,
          code,
          applications,
          scanResults,
          activity: buildActivityFeed(),
          message: code === 2 ? 'Quota limit reached after partial evaluation.' : 'Batch evaluation finished.'
        });
      }
      stream.phase = 'error';
      broadcastStream('evaluate', { type: 'error', message: 'Batch evaluation failed.' });
      broadcastStream('evaluate', { type: 'status', status: 'idle', phase: 'error' });
      return res.status(500).json({ error: friendlyLogError(stdout || 'Batch evaluation failed.') });
    });
    return;
  }

  // Single job evaluation (pasted JD or selected scan item)
  let effectiveJd = typeof jd === 'string' ? jd.trim() : '';
  let effectiveUrl = typeof url === 'string' ? url.trim() : '';
  if (scanItem && !effectiveJd) {
    effectiveJd = [
      `Company: ${scanItem.company || 'Company'}`,
      `Role: ${scanItem.role || 'Software Role'}`,
      `Location: ${scanItem.location || 'Remote'}`,
      scanItem.experience ? `Experience: ${scanItem.experience}` : '',
      scanItem.salary ? `Salary: ${scanItem.salary}` : '',
      scanItem.content || scanItem.description || ''
    ]
      .filter(Boolean)
      .join('\n');
    effectiveUrl = effectiveUrl || String(scanItem.url || '').trim();
  }

  let urlBlockReason = '';
  if (effectiveUrl) {
    const urlCheck = await validateSafeUrl(effectiveUrl).catch((err) => ({
      safe: false,
      reason: err?.message || 'URL validation failed'
    }));
    if (!urlCheck.safe) {
      urlBlockReason = urlCheck.reason || 'URL blocked by security guardrail';
      const warnMsg = `[WARN] URL rejected (${urlBlockReason}): ${effectiveUrl}`;
      pushStreamLog('evaluate', warnMsg);
      broadcastStream('evaluate', { type: 'log', message: warnMsg });
      effectiveUrl = '';
    }
  }

  let deepReadError = '';
  // If JD is absent or too short, but a URL is provided, attempt deep retrieval via Agent Reach
  if (effectiveJd.length < 50 && effectiveUrl && /^https?:\/\//i.test(effectiveUrl)) {
    try {
      const readMsg = `Fetching full job posting via Agent Reach for ${effectiveUrl}...`;
      pushStreamLog('evaluate', readMsg);
      broadcastStream('evaluate', { type: 'log', message: readMsg });
      const deepRead = await readJobWithAgentReach(effectiveUrl);
      if (deepRead.ok && deepRead.content && deepRead.content.length >= 50) {
        effectiveJd = `${deepRead.title ? `Title: ${deepRead.title}\n` : ''}${deepRead.content}`;
        const successMsg = `✔ Retrieved full job description (${effectiveJd.length} chars) via Agent Reach.`;
        pushStreamLog('evaluate', successMsg);
        broadcastStream('evaluate', { type: 'log', message: successMsg });
      } else {
        deepReadError = deepRead?.error || 'Could not extract at least 50 characters from the job URL.';
        const warnMsg = `[WARN] Agent Reach could not read URL: ${deepReadError}`;
        pushStreamLog('evaluate', warnMsg);
        broadcastStream('evaluate', { type: 'log', message: warnMsg });
      }
    } catch (err) {
      deepReadError = err?.message || 'Agent Reach lookup failed.';
      const errMsg = `[WARN] Agent Reach error: ${deepReadError}`;
      pushStreamLog('evaluate', errMsg);
      broadcastStream('evaluate', { type: 'log', message: errMsg });
    }
  }

  if (effectiveJd.length < 50) {
    stream.status = 'idle';
    stream.phase = 'idle';
    const detail = urlBlockReason
      ? ` URL rejected (${urlBlockReason}).`
      : deepReadError
        ? ` Could not fetch job posting from URL (${deepReadError}).`
        : '';
    return res.status(400).json({
      error: `Please paste the job description (at least 50 characters) so AI can evaluate it accurately.${detail}`
    });
  }

  const uniqueSuffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmpJdFile = path.join(dataDir, `.tmp-jd-${uniqueSuffix}.txt`);
  fs.writeFileSync(tmpJdFile, effectiveJd, 'utf8');

  const args = [
    path.resolve(repoRoot, 'evaluate.mjs'),
    '--non-interactive',
    '--json',
    `--jd-file=${tmpJdFile}`
  ];
  if (effectiveUrl) {
    args.push(`--url=${effectiveUrl}`);
  }

  pushStreamLog('evaluate', 'Reading your resume and analyzing job requirements with Gemini...');
  broadcastStream('evaluate', { type: 'log', message: stream.logs[0] });

  const child = spawn(process.execPath, args, {
    cwd: getExecutionCwd(),
    env: getIsolatedChildEnv()
  });
  stream.child = child;

  let stdout = '';
  let stderr = '';
  let responded = false;
  child.stdout.on('data', (d) => {
    const text = d.toString();
    if (stdout.length < 256 * 1024) stdout += text;
    for (const line of text.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean || clean.startsWith('EVAL_RESULT_JSON:')) continue;
      pushStreamLog('evaluate', clean);
      broadcastStream('evaluate', { type: 'log', message: clean });
    }
  });
  child.stderr.on('data', (d) => {
    const text = d.toString();
    if (stderr.length < 128 * 1024) stderr += text;
    for (const line of text.split(/\r?\n/)) {
      const clean = line.trim();
      if (clean) {
        pushStreamLog('evaluate', clean);
        broadcastStream('evaluate', { type: 'log', message: clean });
      }
    }
  });

  child.on('error', (err) => {
    try { fs.unlinkSync(tmpJdFile); } catch {}
    stream.child = null;
    stream.status = 'idle';
    stream.phase = 'error';
    if (responded) return;
    responded = true;
    const errMsg = `Failed to start evaluation process: ${err.message}`;
    pushStreamLog('evaluate', errMsg);
    broadcastStream('evaluate', { type: 'log', message: errMsg });
    broadcastStream('evaluate', { type: 'error', message: errMsg });
    broadcastStream('evaluate', { type: 'status', status: 'idle', phase: 'error' });
    return res.status(500).json({ error: errMsg });
  });

  child.on('close', (code) => {
    try {
      fs.unlinkSync(tmpJdFile);
    } catch {}
    stream.child = null;
    stream.status = 'idle';
    if (responded) return;
    responded = true;
    if (stream.cancelled) {
      stream.phase = 'cancelled';
      broadcastStream('evaluate', { type: 'status', status: 'idle', phase: 'cancelled' });
      return res.status(499).json({ ok: false, cancelled: true, error: 'Evaluation stopped by user.' });
    }

    const match = stdout.match(/EVAL_RESULT_JSON:(.+)/);
    if (code === 0 && match) {
      try {
        const rawResult = JSON.parse(match[1].trim());
        const result = normalizeApplicationRecord(rawResult);
        const rawApps = readJsonSafe(appsFile, []);
        if (Array.isArray(rawApps)) {
          syncApplicationUpdatesToSqlite(rawApps, { reconcile: true });
        } else if (rawResult) {
          syncApplicationUpdatesToSqlite([rawResult]);
        }
        const applications = loadAppsFromWorkspace();

        // Also record grade and score directly on the scan item if it was from scanResults
        withFileLockSync(scanFile, () => {
          const scanList = readJsonSafe(scanFile, []);
          let scanUpdated = false;
          for (const item of scanList) {
            if (
              (result.url && item.url === result.url) ||
              (result.company && result.role &&
                String(item.company || '').trim().toLowerCase() === String(result.company || '').trim().toLowerCase() &&
                String(item.role || item.title || '').trim().toLowerCase() === String(result.role || '').trim().toLowerCase())
            ) {
              item.status = 'evaluated';
              item.grade = result.grade;
              item.score = result.score;
              item.verdict = result.verdict;
              scanUpdated = true;
            }
          }
          if (scanUpdated) {
            writeJsonAtomic(scanFile, scanList);
            syncScanResultsToSqlite(scanList);
          }
        });

        const scanResults = readJsonSafe(scanFile, []);
        stream.phase = 'done';
        broadcastStream('evaluate', { type: 'complete', result });
        broadcastStream('evaluate', { type: 'status', status: 'idle', phase: 'done' });
        return res.json({ ok: true, result, applications, scanResults, activity: buildActivityFeed() });
      } catch (parseErr) {
        console.warn('Failed to parse EVAL_RESULT_JSON:', parseErr?.message || parseErr);
      }
    }
    stream.phase = 'error';
    const errMessage = friendlyLogError(stderr || stdout || 'Could not evaluate this job.');
    broadcastStream('evaluate', { type: 'error', message: errMessage });
    broadcastStream('evaluate', { type: 'status', status: 'idle', phase: 'error' });
    return res.status(500).json({ error: errMessage });
  });
});

// 6. Tailored Resume Builder Endpoint + Live SSE Stream
router.get('/resume/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const stream = pipelines.resume;
  stream.clients.add(res);
  res.write(
    `data: ${JSON.stringify({
      type: 'init',
      status: stream.status,
      logs: stream.logs
    })}\n\n`
  );

  req.on('close', () => {
    stream.clients.delete(res);
  });
});

router.post('/resume', (req, res) => {
  const stream = pipelines.resume;
  if (stream.status === 'running') {
    return res.status(409).json({ error: 'A tailored resume is already being built.' });
  }

  const { applicationId, jobId, jd } = req.body || {};
  const rawTarget = applicationId || jobId;
  const targetId = typeof rawTarget === 'string' && rawTarget.trim() ? rawTarget.trim() : '';
  const jdText = typeof jd === 'string' ? jd.trim() : '';

  if (!targetId && jdText.length < 50) {
    return res.status(400).json({
      error: !jdText
        ? 'Please choose a job or paste a job description first.'
        : 'Please paste at least 50 characters of the job description.'
    });
  }

  const cfg = buildConfigPayload();
  if (!cfg.has_cv) {
    return res.status(400).json({ error: 'Please upload or paste your resume first.' });
  }

  stream.status = 'running';
  stream.cancelled = false;
  stream.logs = ['Customizing your resume for this role...'];
  broadcastStream('resume', { type: 'status', status: 'running' });
  broadcastStream('resume', { type: 'log', message: stream.logs[0] });

  let tmpJdFile = null;
  const args = [path.resolve(repoRoot, 'resume-builder.mjs'), '--non-interactive'];
  if (targetId) {
    args.push(`--job-id=${targetId}`);
  } else {
    const uniqueSuffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    tmpJdFile = path.join(dataDir, `.tmp-resume-jd-${uniqueSuffix}.txt`);
    fs.writeFileSync(tmpJdFile, jdText, 'utf8');
    args.push(`--jd-file=${tmpJdFile}`);
  }

  const child = spawn(process.execPath, args, {
    cwd: getExecutionCwd(),
    env: getIsolatedChildEnv()
  });
  stream.child = child;

  let output = '';
  let responded = false;
  child.stdout.on('data', (d) => {
    const text = d.toString();
    if (output.length < 256 * 1024) output += text;
    for (const line of text.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean || clean.startsWith('RESUME_RESULT_JSON:')) continue;
      pushStreamLog('resume', clean);
      broadcastStream('resume', { type: 'log', message: clean });
    }
  });
  child.stderr.on('data', (d) => {
    const text = d.toString();
    if (output.length < 256 * 1024) output += text;
    for (const line of text.split(/\r?\n/)) {
      const clean = line.trim();
      if (clean) {
        pushStreamLog('resume', clean);
        broadcastStream('resume', { type: 'log', message: clean });
      }
    }
  });

  child.on('error', (err) => {
    if (tmpJdFile) {
      try { fs.unlinkSync(tmpJdFile); } catch {}
    }
    stream.child = null;
    stream.status = 'idle';
    if (responded) return;
    responded = true;
    const errMsg = `Failed to start resume builder: ${err.message}`;
    pushStreamLog('resume', errMsg);
    broadcastStream('resume', { type: 'log', message: errMsg });
    broadcastStream('resume', { type: 'error', message: errMsg });
    return res.status(500).json({ error: errMsg });
  });

  child.on('close', (code) => {
    if (tmpJdFile) {
      try { fs.unlinkSync(tmpJdFile); } catch {}
    }
    stream.child = null;
    stream.status = 'idle';
    if (responded) return;
    responded = true;

    if (code === 0) {
      let parsed = {};
      const jsonMatch = output.match(/RESUME_RESULT_JSON:(.+)/);
      if (jsonMatch) {
        try {
          parsed = JSON.parse(jsonMatch[1].trim());
        } catch {}
      }
      const resumePdf = normalizePortableFileUrl(parsed.resume_pdf);
      const resumeHtml = normalizePortableFileUrl(parsed.resume_html);
      const payload = {
        ok: true,
        message: resumePdf ? 'Tailored PDF and HTML resume ready.' : 'Tailored HTML resume ready.',
        file: resumePdf ? resumePdf.replace(/^\/files\//, '') : null,
        resume_pdf: resumePdf,
        resume_html: resumeHtml,
        changes_made: parsed.changes_made || [],
        keywords_injected: parsed.keywords_injected || [],
        applications: loadAppsFromWorkspace(),
        logs: stream.logs
      };
      broadcastStream('resume', { type: 'complete', result: payload });
      return res.json(payload);
    }

    const errMsg = friendlyLogError(output || 'Resume customization failed.');
    broadcastStream('resume', { type: 'error', message: errMsg });
    return res.status(500).json({ error: errMsg });
  });
});

// 7. Workspace Reset (keeps user totally in control of their clean workspace)
router.post('/workspace/reset', (req, res) => {
  try {
    const { includeResume = false, includeKey = false } = req.body || {};
    ensureWorkspaceDirs();

    for (const channel of ['scan', 'evaluate', 'resume']) {
      const stream = pipelines[channel];
      if (stream.child) {
        stream.cancelled = true;
        killChildTree(stream.child);
        stream.child = null;
      }
      stream.status = 'idle';
      stream.phase = 'idle';
      stream.logs = [];
    }

    withFileLockSync(appsFile, () => writeJsonAtomic(appsFile, []));
    withFileLockSync(scanFile, () => writeJsonAtomic(scanFile, []));
    writeJsonAtomic(usageFile, {});

    const backupsDir = path.join(dataDir, 'backups');
    if (fs.existsSync(backupsDir)) {
      try { fs.rmSync(backupsDir, { recursive: true, force: true }); } catch {}
    }

    if (fs.existsSync(dbFile)) {
      try {
        fs.unlinkSync(dbFile);
      } catch {
        // If SQLite is held open on Windows, clear all rows so deleted records cannot resurrect
        try {
          const db = new Database(dbFile, { timeout: 5000 });
          db.exec('DELETE FROM applications; DELETE FROM scan_results;');
          db.close();
        } catch {}
      }
    }

    for (const extraFile of ['breaker.json', 'cv-profile.json', 'health-log.jsonl', 'job-ops.db-wal', 'job-ops.db-shm']) {
      const target = path.join(dataDir, extraFile);
      if (fs.existsSync(target)) {
        try { fs.unlinkSync(target); } catch {}
      }
    }
    for (const dir of [outputDir, reportsDir]) {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    if (includeResume && fs.existsSync(cvFile)) {
      fs.unlinkSync(cvFile);
    }
    if (includeKey && fs.existsSync(envFile)) {
      fs.unlinkSync(envFile);
    }
    if (fs.existsSync(configFile)) {
      fs.unlinkSync(configFile);
    }
    ensureWorkspaceDirs();

    res.json({
      ok: true,
      applications: [],
      scanResults: [],
      activity: [],
      config: buildConfigPayload()
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8. Quota Usage, Activity & Ops
router.get('/usage', (_req, res) => {
  const raw = readJsonSafe(usageFile, { today: 0, limit_estimate: 250 });
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const todayKey = `${map.year}-${map.month}-${map.day}`;
  const dayEntry = raw[todayKey];
  const geminiToday =
    typeof dayEntry === 'number'
      ? dayEntry
      : Number(dayEntry?.success ?? raw.today ?? 0) || 0;
  const groqToday = typeof dayEntry === 'object' ? Number(dayEntry?.groq_success ?? 0) || 0 : 0;
  const geminiSaved = typeof dayEntry === 'object' ? Number(dayEntry?.gemini_saved ?? 0) || 0 : 0;
  const env = parseEnvSafe();
  const limitEstimate = Number(env.GEMINI_DAILY_REQUEST_LIMIT || raw.limit_estimate || 250) || 250;
  res.json({
    ...raw,
    day: todayKey,
    today: geminiToday,
    limit_estimate: limitEstimate,
    groq_today: groqToday,
    gemini_saved: geminiSaved
  });
});

router.get('/activity', (_req, res) => {
  res.json(buildActivityFeed());
});

router.get('/ops', (_req, res) => {
  res.json({ ok: true, mode: 'isolated-workspace' });
});

router.get('/ops/health', (_req, res) => {
  res.json({
    status: 'healthy',
    backend: 'connected',
    storage: 'isolated-workspace',
    appsCount: loadAppsFromWorkspace().length
  });
});

router.patch('/ops/settings', (req, res) => {
  try {
    const settings = req.body || {};
    const currentConfig = readJsonSafe(configFile, {});
    const updated = {
      ...currentConfig,
      ops: { ...(currentConfig.ops || {}), ...settings }
    };
    writeJsonAtomic(configFile, updated);
    res.json({ ok: true, settings: updated.ops });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/ops/auto-apply/preview', (_req, res) => {
  const apps = loadAppsFromWorkspace();
  const highFit = apps.filter(
    (a) => (a.grade === 'A' || Number(a.score || 0) >= 8.0) && a.status !== 'applied'
  );
  res.json({ candidates: highFit, total: highFit.length });
});

router.get('/ops/score-report/:id', (req, res) => {
  const { id } = req.params;
  const apps = loadAppsFromWorkspace();
  const app = apps.find((a) => String(a.id) === String(id));
  if (!app) return res.status(404).json({ error: 'Application not found' });
  res.json(app);
});

export default router;
