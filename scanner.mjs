import "./src/browserEnv.mjs";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { askQuestion } from "./src/utils/prompt.mjs";
import {
  getExperienceProfile,
  loadConfig,
  loadJsonFile,
  SCAN_RESULTS_FILE,
} from "./config-utils.mjs";

const __scannerDir = path.dirname(fileURLToPath(import.meta.url));
const COMPANIES_FILE = fs.existsSync(path.resolve(__scannerDir, "companies.json"))
  ? path.resolve(__scannerDir, "companies.json")
  : path.resolve(process.cwd(), "companies.json");
import { logger } from "./logger.mjs";
import { jobKey, isSameJob } from "./jobIdentity.mjs";
import { HEALTH, FAILING } from "./health.mjs";
import { isLocationFit } from "./src/services/locationService.mjs";
import { verifySources } from "./src/scrapers/sourceVerifier.mjs";
import { displayResults } from "./src/services/scannerDisplay.mjs";
import { createStealthBrowser } from "./src/scrapers/browser/browserLauncher.mjs";
import { GreenhouseScraper } from "./src/scrapers/greenhouse.mjs";
import { LeverScraper } from "./src/scrapers/lever.mjs";
import { AshbyScraper } from "./src/scrapers/ashby.mjs";
import { FreeHireScraper } from "./src/scrapers/freehire.mjs";
import { AgentReachScraper, isAgentReachAvailable } from "./src/scrapers/agentReach.mjs";
import { CareersPageScraper } from "./src/scrapers/browser/careers.mjs";
import { InternshalaScraper } from "./src/scrapers/browser/internshala.mjs";
import { NaukriScraper } from "./src/scrapers/browser/naukri.mjs";
import { WellfoundScraper } from "./src/scrapers/browser/wellfound.mjs";
import { loadScanResultsFromDb, saveScanResultsToDb } from "./src/storage/db.mjs";

export { isLocationFit, verifySources };

function loadCompanies(filePath = COMPANIES_FILE) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${filePath} missing. Restore it before running scanner.mjs.`);
  }
  const companies = loadJsonFile(filePath, {
    fallback: null,
    warnMessage: `Warning: ${filePath} could not be parsed`,
  });
  if (!Array.isArray(companies) || companies.length === 0) {
    throw new Error(`${filePath} is empty or invalid. Fix it before running scanner.mjs.`);
  }
  return companies;
}

export function saveScanResults(results) {
  const existing = loadScanResultsFromDb();
  const existingKeys = new Set(existing.map((r) => jobKey(r)).filter(Boolean));

  const runKeys = new Set();
  const uniqueRunResults = [];
  for (const record of results) {
    const key = jobKey(record);
    if (!key || runKeys.has(key)) continue;
    runKeys.add(key);
    uniqueRunResults.push(record);
  }

  const newResults = uniqueRunResults.filter((record) => {
    const key = jobKey(record);
    if (existingKeys.has(key) || existing.some((ex) => isSameJob(ex, record))) return false;
    existingKeys.add(key);
    return true;
  });

  const merged = [...existing, ...newResults];
  saveScanResultsToDb(merged, true);

  return {
    added: newResults,
    totalExisting: existing.length,
    skippedWithinRun: results.length - uniqueRunResults.length,
    skippedCrossRun: uniqueRunResults.length - newResults.length,
  };
}

export function resolveActiveSources(config = {}, sourcesArg = "") {
  const allKnownSources = ["greenhouse", "lever", "ashby", "careers_page", "internshala", "naukri", "wellfound"];
  const disabledSources = new Set((config.disabled_sources || ["wellfound", "naukri", "internshala", "careers_page"]).map((s) => s.toLowerCase()));
  let sources = allKnownSources.filter((s) => !disabledSources.has(s));
  if (sourcesArg) {
    sources = String(sourcesArg).split(",").map((s) => s.trim()).filter(Boolean);
  } else {
    if (Array.isArray(config.enabled_sources)) {
      if (config.enabled_sources.includes("freehire")) sources.push("freehire");
      if (config.enabled_sources.includes("reach_linkedin")) sources.push("reach_linkedin");
      if (config.enabled_sources.includes("foundit")) sources.push("foundit");
      if (config.enabled_sources.includes("indeed")) sources.push("indeed");
    }
    if (config.enable_reach && isAgentReachAvailable()) {
      if (!sources.includes("reach_linkedin")) sources.push("reach_linkedin");
      if (!sources.includes("foundit")) sources.push("foundit");
      if (!sources.includes("indeed")) sources.push("indeed");
    }
  }
  return sources;
}

async function runScrapers(sources, companies, keywords, config, experienceProfile, { headless = true } = {}) {
  const allResults = [];
  const rawBySource = {};
  const filteredBySource = {};
  const healthBySource = {};

  const recordSourceBatch = (sourceName, batch = []) => {
    rawBySource[sourceName] = (rawBySource[sourceName] || 0) + (batch.rawCount != null ? batch.rawCount : batch.length);
    filteredBySource[sourceName] = (filteredBySource[sourceName] || 0) + batch.length;
    healthBySource[sourceName] = batch.healthStatus || (batch.failed ? HEALTH.ERROR : HEALTH.HEALTHY);
    allResults.push(...batch);
  };

  const BROWSER_ONLY_SOURCES = new Set(["careers_page", "internshala", "naukri", "wellfound"]);
  const browserSources = sources.filter((s) => BROWSER_ONLY_SOURCES.has(s));
  const nonBrowserSources = sources.filter((s) => !BROWSER_ONLY_SOURCES.has(s));
  let sharedBrowser = null;
  if (browserSources.length > 0) {
    try {
      const launched = await createStealthBrowser({ headless });
      sharedBrowser = launched.browser;
    } catch (err) {
      if (nonBrowserSources.length === 0) {
        throw new Error(
          `Browser launch failed and all selected sources (${browserSources.join(", ")}) require a browser: ${err.message}`
        );
      }
      logger.warn(
        `[WARN] Browser launch failed (${err.message}). Skipping browser-only sources (${browserSources.join(", ")}) and continuing with ATS/API sources (${nonBrowserSources.join(", ")}).`
      );
      for (const src of browserSources) {
        rawBySource[src] = 0;
        filteredBySource[src] = 0;
        healthBySource[src] = HEALTH.SKIPPED;
      }
    }
  }

  const runSource = async (sourceName, fn) => {
    try {
      recordSourceBatch(sourceName, await fn());
    } catch (err) {
      logger.error(`[ERROR] ${sourceName} scraper failed: ${err?.message || err}`);
      rawBySource[sourceName] = 0;
      filteredBySource[sourceName] = 0;
      healthBySource[sourceName] = HEALTH.ERROR;
    }
  };

  try {
    if (sources.includes("greenhouse")) {
      await runSource("greenhouse", () => new GreenhouseScraper().scan(companies, keywords, config, experienceProfile));
    }
    if (sources.includes("lever")) {
      await runSource("lever", () => new LeverScraper().scan(companies, keywords, config, experienceProfile));
    }
    if (sources.includes("ashby")) {
      await runSource("ashby", () => new AshbyScraper().scan(companies, keywords, config, experienceProfile));
    }
    if (sources.includes("freehire")) {
      await runSource("freehire", () => new FreeHireScraper().scan(keywords, config, experienceProfile));
    }
    if (sources.includes("reach_linkedin") || sources.includes("agent_reach") || sources.includes("linkedin")) {
      await runSource("reach_linkedin", () => new AgentReachScraper("linkedin").scan(keywords, config, experienceProfile));
    }
    if (sources.includes("foundit") || sources.includes("reach_foundit")) {
      await runSource("foundit", () => new AgentReachScraper("foundit").scan(keywords, config, experienceProfile));
    }
    if (sources.includes("indeed") || sources.includes("reach_indeed")) {
      await runSource("indeed", () => new AgentReachScraper("indeed").scan(keywords, config, experienceProfile));
    }
    if (sharedBrowser && sources.includes("careers_page")) {
      await runSource("careers_page", () => new CareersPageScraper().scan(sharedBrowser, companies, keywords, config, experienceProfile));
    }
    if (sharedBrowser && sources.includes("internshala")) {
      await runSource("internshala", () => new InternshalaScraper().scan(sharedBrowser, keywords, experienceProfile, config));
    }
    if (sharedBrowser && sources.includes("naukri")) {
      await runSource("naukri", () => new NaukriScraper().scan(sharedBrowser, keywords, experienceProfile, config));
    }
    if (sharedBrowser && sources.includes("wellfound")) {
      await runSource("wellfound", () => new WellfoundScraper().scan(sharedBrowser, keywords, experienceProfile, config));
    }
  } finally {
    if (sharedBrowser) {
      try { await sharedBrowser.close(); } catch (err) { logger.warn(`Browser cleanup warning: ${err.message}`); }
    }
  }

  return { allResults, rawBySource, filteredBySource, healthBySource };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("JobStrider Scanner\n");
    console.log("Usage: node scanner.mjs [options]");
    console.log("  --sources=a,b         Comma-separated boards (greenhouse,lever,ashby,freehire,naukri,internshala,reach_linkedin,foundit,indeed)");
    console.log("  --keywords=a,b        Comma-separated role keywords");
    console.log("  --companies=path      Path to custom companies.json");
    console.log("  --verify-sources      Probe board endpoints and exit");
    console.log("  --non-interactive     Disable prompts and console clear");
    console.log("  --headless[=false]    Run browser scrapers headless (default: true)");
    console.log("  --show-filtered       Print rejected jobs and filter reasons");
    return;
  }
  const nonInteractive = args.includes("--non-interactive");
  if (!nonInteractive) {
    console.clear();
  }
  logger.info("============================================================");
  logger.info("        JobStrider Scanner");
  logger.info("  Greenhouse API + Lever API + Ashby API + FreeHire + Agent Reach + Naukri");
  logger.info("============================================================\n");

  const getFlagVal = (prefix) => {
    const found = args.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : undefined;
  };
  const companiesArg = getFlagVal("--companies=");
  const companies = loadCompanies(companiesArg ? path.resolve(companiesArg) : COMPANIES_FILE);

  if (args.includes("--verify-sources")) {
    await verifySources(companies);
    return;
  }

  const config = loadConfig({ requireApiKey: false });

  const sourceArg = getFlagVal("--source=");
  const kwArg = getFlagVal("--keyword=");
  const kwsArg = getFlagVal("--keywords=");
  const sourcesArg = getFlagVal("--sources=");
  const expYearsArg = getFlagVal("--experience-years=");
  const showFiltered = args.includes("--show-filtered");
  const skipEvaluatePrompt = args.includes("--skip-evaluate-prompt");
  const experienceProfile = getExperienceProfile(config, { experience_years: expYearsArg });

  const headlessArg = getFlagVal("--headless=");
  let headless = true;
  if (headlessArg !== undefined) {
    headless = !["false", "0", "no"].includes(headlessArg.toLowerCase());
  } else if (args.includes("--headless")) {
    headless = true;
  }

  const configuredKws = [
    ...(Array.isArray(config.target_roles) ? config.target_roles : []),
    ...(Array.isArray(config.search_profiles) ? config.search_profiles : []),
  ]
    .map((r) => String(r || "").trim().toLowerCase())
    .filter(Boolean);
  const defaultKws = configuredKws.length > 0
    ? [...new Set(configuredKws)]
    : ["software engineer", "backend engineer", "ai engineer", "machine learning", "full stack"];

  const hasCustomKeywords = Boolean(kwsArg || kwArg);
  let keywords = kwsArg ? kwsArg.split(",").map((k) => k.trim()).filter(Boolean)
    : kwArg ? [kwArg.trim()].filter(Boolean) : defaultKws;
  const effectiveConfig = hasCustomKeywords ? { ...config, custom_keywords: true } : config;

  let sources = resolveActiveSources(config, sourcesArg || sourceArg);
  logger.info(`Scanning for: ${keywords.join(", ")}`);
  logger.info(`Experience: ${experienceProfile.label}`);
  logger.info(`Sources: ${sources.join(", ")}`);
  logger.info("-".repeat(60));

  const { allResults, rawBySource, filteredBySource, healthBySource } = await runScrapers(
    sources, companies, keywords, effectiveConfig, experienceProfile, { headless }
  );

  const existingRecords = loadScanResultsFromDb();
  const existingKeys = new Set(existingRecords.map((r) => jobKey(r)).filter(Boolean));
  const funnelStats = {};
  for (const src of sources) {
    funnelStats[src] = {
      raw: rawBySource[src] || 0,
      filtered: filteredBySource[src] || 0,
      withinDedup: 0,
      crossDedup: 0,
      new: 0,
      healthStatus: healthBySource[src] || HEALTH.ERROR,
    };
  }

  const seenInRun = new Set();
  const trulyNewJobs = [];
  for (const record of allResults) {
    const src = record.source || "other";
    if (!funnelStats[src]) funnelStats[src] = { raw: 0, filtered: 0, withinDedup: 0, crossDedup: 0, new: 0 };
    const key = jobKey(record);
    if (!key || seenInRun.has(key)) continue;
    seenInRun.add(key);
    funnelStats[src].withinDedup += 1;

    if (existingKeys.has(key) || existingRecords.some((ex) => isSameJob(ex, record))) {
      funnelStats[src].crossDedup += 1;
    } else {
      existingKeys.add(key);
      funnelStats[src].new += 1;
      trulyNewJobs.push(record);
    }
  }

  if (trulyNewJobs.length > 0) {
    saveScanResultsToDb([...existingRecords, ...trulyNewJobs], true);
  }

  displayResults(trulyNewJobs, funnelStats, showFiltered);
  if (sources.some((src) => FAILING.has(funnelStats[src]?.healthStatus))) {
    process.exitCode = 2;
  }

  if (trulyNewJobs.length > 0 && !skipEvaluatePrompt && !nonInteractive) {
    const evaluate = await askQuestion(`\nDiscovered ${trulyNewJobs.length} new jobs. Evaluate them now? (y/n): `);
    if (evaluate.toLowerCase() === "y") {
      const { spawn } = await import("child_process");
      const scanEvaluateScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "scan-evaluate.mjs");
      const execCwd = path.dirname(fileURLToPath(import.meta.url)).includes('.asar')
        ? (process.env.JOBSTRIDER_TEST_WORKSPACE || process.cwd())
        : path.dirname(fileURLToPath(import.meta.url));
      const childEnv = { ...process.env };
      if (process.env.ELECTRON_RUN_AS_NODE || process.versions?.electron) {
        childEnv.ELECTRON_RUN_AS_NODE = "1";
      }
      spawn(process.execPath, [scanEvaluateScript], { stdio: "inherit", cwd: execCwd, env: childEnv });
    }
  }
}

const isDirectExecution = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirectExecution) {
  main().catch((e) => {
    logger.error(`Scanner error: ${e.message}`);
    process.exit(1);
  });
}
