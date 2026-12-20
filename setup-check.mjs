/**
 * JobStrider Setup Checker
 * Checks all prerequisites and config
 */

import fs from "fs";
import path from "path";
import {
  REPO_ROOT,
  CV_FILE,
  CONFIG_LOCAL_FILE,
  ENV_FILE,
  JOBSTRIDER_DATA_DIR,
  REPORTS_DIR,
  getConfigPaths,
  getPlaceholderApiKey,
  isPlaceholderCv,
  loadConfig,
} from "./config-utils.mjs";

console.log("\n🔍 JobStrider Setup Check\n");

let allGood = true;
function check(name, condition, fix, { optional = false } = {}) {
  if (condition) {
    console.log(`  ✅ ${name}`);
  } else if (optional) {
    console.log(`  ⚪ ${name} (Optional)`);
    if (fix) console.log(`     INFO: ${fix}`);
  } else {
    console.log(`  ❌ ${name}`);
    console.log(`     FIX: ${fix}`);
    allGood = false;
  }
}

function findConfigFile() {
  return getConfigPaths().find((file) => fs.existsSync(file));
}

const nodeVer = parseInt(process.version.slice(1), 10);
check("Node.js v20+", nodeVer >= 20, "Download the latest Node.js LTS (v20+) from nodejs.org");

const configFile = findConfigFile();
check(
  "Config file exists",
  Boolean(configFile),
  "Keep config.json as a template and set GEMINI_API_KEY in your .env file"
);

if (configFile) {
  try {
    const config = loadConfig({ requireApiKey: false });
    const rawConfig = JSON.parse(fs.readFileSync(configFile, "utf8"));

    const geminiKey = String(process.env.GEMINI_API_KEY || "").trim();
    const placeholderGeminiKey = getPlaceholderApiKey();
    check(
      "Gemini API key set",
      Boolean(geminiKey) && geminiKey !== placeholderGeminiKey && !/YOUR_GEMINI_API_KEY/i.test(geminiKey),
      "Obtain a free Gemini API key from aistudio.google.com and set GEMINI_API_KEY in .env"
    );
    const groqKey = String(process.env.GROQ_API_KEY || "").trim();
    check(
      "Groq API key set for fallback tasks",
      Boolean(groqKey) && groqKey !== "YOUR_GROQ_API_KEY_HERE" && !/YOUR_GROQ_API_KEY/i.test(groqKey),
      "Obtain an optional API key from console.groq.com and set GROQ_API_KEY in .env, or keep fallback disabled",
      { optional: true }
    );
    check(
      "Gemini model set",
      !config.gemini_model || typeof config.gemini_model === "string",
      "Set gemini_model to a valid string, e.g. gemini-2.5-flash"
    );
    if (path.resolve(configFile) === path.resolve(REPO_ROOT, "config.json")) {
      check(
        "config.json is safe template",
        !("gemini_api_key" in rawConfig) && !("groq_api_key" in rawConfig),
        "Remove API key fields from config.json; store real secrets in .env only"
      );
    }
  } catch {
    check("Config file valid JSON", false, "Verify valid JSON syntax in config.json / config.local.json");
  }
}

const secretFiles = [ENV_FILE, path.resolve(REPO_ROOT, ".env.local"), CONFIG_LOCAL_FILE].filter((f) => fs.existsSync(f));
let permissionsSafe = true;
if (process.platform !== "win32") {
  for (const f of secretFiles) {
    try {
      const mode = fs.statSync(f).mode;
      if ((mode & 0o077) !== 0) {
        permissionsSafe = false;
        break;
      }
    } catch {}
  }
}
check(
  "Secrets file permissions restricted (0600)",
  permissionsSafe,
  "Run `chmod 600 .env config.local.json` to prevent non-privileged users from reading secret keys"
);

check("cv.md exists", fs.existsSync(CV_FILE), "Create cv.md and write your resume in Markdown format");

if (fs.existsSync(CV_FILE)) {
  const cvContent = fs.readFileSync(CV_FILE, "utf8");
  check(
    "cv.md has real content",
    cvContent.length > 200 && !isPlaceholderCv(cvContent),
    "Replace placeholder text in cv.md with your real experience, skills, and projects"
  );
}

check("data/ directory", true, "Auto-created");
fs.mkdirSync(JOBSTRIDER_DATA_DIR, { recursive: true });
fs.mkdirSync(REPORTS_DIR, { recursive: true });
check("templates/ directory exists", fs.existsSync(path.resolve(REPO_ROOT, "templates")), "Keep the templates folder in the project root");
check(
  "resume template or embedded fallback available",
  true,
  "Resume builder will use the default embedded template if external template is missing"
);

check(
  "@google/generative-ai installed",
  fs.existsSync(path.resolve(REPO_ROOT, "node_modules/@google/generative-ai")),
  "Run npm install"
);

let chromiumReady = false;
try {
  const { chromium } = await import("playwright");
  const execPath = chromium.executablePath();
  chromiumReady = Boolean(execPath && fs.existsSync(execPath));
} catch {}

check(
  "Playwright Chromium browser installed",
  chromiumReady,
  "Run `npx playwright install chromium` or `npm run install:browsers`"
);

console.log("\n" + (allGood ? "🎉 All prerequisites satisfied! Get started by running: node evaluate.mjs\n" : "⚠️  Please address the issues flagged above.\n"));

if (!allGood) {
  console.log("📋 Quick Setup Solution:");
  console.log("   👉 Run: npm run setup (interactive wizard to configure profile, keys, and resume)\n");
  if (process.argv.includes("--strict")) {
    process.exitCode = 1;
  }
}
