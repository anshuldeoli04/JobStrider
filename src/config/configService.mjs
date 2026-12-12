import fs from "fs";
import path from "path";
import {
  REPO_ROOT,
  CV_FILE,
  CONFIG_LOCAL_FILE,
  ENV_FILE,
  PLACEHOLDER_API_KEY,
} from "./configPaths.mjs";
import { withFileLockSync, syncSleep, loadJsonFile } from "../utils/fileLock.mjs";

const IS_ISOLATED =
  process.env.JOBSTRIDER_ISOLATED === "1" ||
  Boolean(process.env.JOBSTRIDER_TEST_WORKSPACE || process.env.JOBSTRIDER_WORKSPACE);

const ENV_FILES = IS_ISOLATED
  ? [ENV_FILE]
  : [path.resolve(REPO_ROOT, ".env.local"), ENV_FILE];
const PLACEHOLDER_RE = /\[\[[^\]\n]{2,80}\]\]/;

export function loadEnvFiles() {
  for (const file of ENV_FILES) {
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!match) continue;
      const [, key, rawValue] = match;
      if (process.env[key] !== undefined) continue;
      const normalizedValue = rawValue.replace(/^['"]|['"]$/g, "");
      process.env[key] = normalizedValue;
    }
  }
}

loadEnvFiles();

export function saveEnvUpdates(updates = {}, filePath = ENV_FILE) {
  withFileLockSync(filePath, () => {
    let existingLines = [];
    if (fs.existsSync(filePath)) {
      existingLines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    }

    const updateKeys = new Set(Object.keys(updates));
    const retainedLines = existingLines.filter((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return true;
      const eq = trimmed.indexOf("=");
      if (eq === -1) return true;
      const k = trimmed.slice(0, eq).trim();
      return !updateKeys.has(k);
    });

    for (const [k, v] of Object.entries(updates)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(k))) continue;
      if (v !== undefined && v !== null) {
        const cleanVal = String(v).replace(/[\r\n\0]+/g, "");
        retainedLines.push(`${k}=${cleanVal}`);
      }
    }

    const newContent = `${retainedLines.filter((l, i, arr) => i < arr.length - 1 || l.trim()).join("\n").trim()}\n`;
    const tempFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempFile, newContent, "utf8");
    try {
      fs.renameSync(tempFile, filePath);
    } catch {
      let renamed = false;
      for (let i = 0; i < 10; i++) {
        try {
          syncSleep(20);
          fs.renameSync(tempFile, filePath);
          renamed = true;
          break;
        } catch {}
      }
      if (!renamed) {
        fs.copyFileSync(tempFile, filePath);
        try { fs.unlinkSync(tempFile); } catch {}
      }
    }
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {}
  });

  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined && v !== null) process.env[k] = String(v);
    else if (v === null) delete process.env[k];
  }
}

export function isPlaceholderCv(content) {
  if (!content || typeof content !== "string" || content.trim().length < 200) {
    return true;
  }
  return PLACEHOLDER_RE.test(content);
}

export function loadConfig({ requireApiKey = true } = {}) {
  const baseConfig = loadJsonFile(path.resolve(REPO_ROOT, "config.json"), {
    fallback: null,
    warnMessage: "Warning: config.json could not be parsed",
  });
  const localConfig = loadJsonFile(CONFIG_LOCAL_FILE, {
    fallback: null,
    warnMessage: "Warning: config.local.json could not be parsed",
  });
  if (!baseConfig && !localConfig) {
    throw new Error("Config file missing. Run `npm run setup` to configure JobStrider.");
  }

  const jsonConfig = { ...(baseConfig || {}), ...(localConfig || {}) };
  const config = {
    gemini_model: process.env.GEMINI_MODEL || jsonConfig.gemini_model,
    groq_model: process.env.GROQ_MODEL || jsonConfig.groq_model,
    gemini_daily_request_limit:
      process.env.GEMINI_DAILY_REQUEST_LIMIT || jsonConfig.gemini_daily_request_limit,
    groq_prescreen_enabled:
      process.env.GROQ_PRESCREEN_ENABLED !== undefined
        ? process.env.GROQ_PRESCREEN_ENABLED !== "false"
        : (jsonConfig.groq_prescreen_enabled ?? true),
    allow_groq_scoring_fallback:
      process.env.ALLOW_GROQ_SCORING_FALLBACK !== undefined
        ? process.env.ALLOW_GROQ_SCORING_FALLBACK === "true"
        : Boolean(jsonConfig.allow_groq_scoring_fallback),
    name: jsonConfig.name,
    target_roles: Array.isArray(jsonConfig.target_roles) ? jsonConfig.target_roles : [],
    target_locations: Array.isArray(jsonConfig.target_locations) ? jsonConfig.target_locations : [],
    india_locations: Array.isArray(jsonConfig.india_locations) ? jsonConfig.india_locations : [],
    allow_unrestricted_remote: jsonConfig.allow_unrestricted_remote ?? true,
    fresher_max_min_years: jsonConfig.fresher_max_min_years ?? 0,
    search_profiles: Array.isArray(jsonConfig.search_profiles) ? jsonConfig.search_profiles : [],
    disabled_sources: Array.isArray(jsonConfig.disabled_sources)
      ? jsonConfig.disabled_sources
      : ["wellfound", "naukri", "internshala"],
    enabled_sources: Array.isArray(jsonConfig.enabled_sources) ? jsonConfig.enabled_sources : [],
    enable_reach:
      process.env.ENABLE_REACH !== undefined
        ? process.env.ENABLE_REACH === "true"
        : Boolean(jsonConfig.enable_reach),
    grade_thresholds:
      jsonConfig.grade_thresholds && typeof jsonConfig.grade_thresholds === "object" && !Array.isArray(jsonConfig.grade_thresholds)
        ? jsonConfig.grade_thresholds
        : undefined,
    exclude_keywords: Array.isArray(jsonConfig.exclude_keywords) ? jsonConfig.exclude_keywords : [],
    expected_min_cards: jsonConfig.expected_min_cards,
    experience_years: jsonConfig.experience_years,
    experience_level: jsonConfig.experience_level,
    expected_ctc_lpa: jsonConfig.expected_ctc_lpa,
    gemini_api_key: process.env.GEMINI_API_KEY || "",
    groq_api_key: process.env.GROQ_API_KEY || "",
  };

  if (requireApiKey && (!config.gemini_api_key || config.gemini_api_key === PLACEHOLDER_API_KEY)) {
    throw new Error("Gemini API key missing. Add GEMINI_API_KEY to .env.");
  }

  return config;
}

export function loadCV() {
  if (!fs.existsSync(CV_FILE)) {
    throw new Error("cv.md missing. Fill your real CV before running this tool.");
  }

  const cv = fs.readFileSync(CV_FILE, "utf8");
  if (cv.trim().length < 200 || isPlaceholderCv(cv)) {
    throw new Error("cv.md still contains template text. Replace it with your real CV first.");
  }

  return cv;
}

let cvCache = { content: null, mtimeMs: null };

export function loadCVWithCache() {
  let stat;
  try {
    stat = fs.statSync(CV_FILE);
  } catch {
    throw new Error("cv.md not found. It may have been moved or deleted during the run.");
  }
  if (cvCache.content && cvCache.mtimeMs === stat.mtimeMs) {
    return cvCache.content;
  }

  const cv = loadCV();
  cvCache = {
    content: cv,
    mtimeMs: stat.mtimeMs,
  };
  return cv;
}
