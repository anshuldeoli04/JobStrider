/**
 * JobStrider Evaluator
 * Free job evaluation using Gemini 2.5 Flash API
 * Usage: node evaluate.mjs
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import readline from "readline";
import {
  REPORTS_DIR,
  applicationsMatch,
  backupIfNeeded,
  generateApplicationId,
  getExperienceProfile,
  loadApplications,
  loadConfig,
  loadCVWithCache,
  sanitizeFileStem,
  upsertApplication,
  validateEvaluation,
} from "./config-utils.mjs";
import { callLLM, hasGroqConfigured } from "./llm/llmClient.mjs";
import { buildDeepEvaluationPrompt, buildSecondOpinionPrompt, getCompactCVProfile } from "./llm/evalPrompt.mjs";
import { safeJsonParse } from "./llm/jsonUtils.mjs";
import { logger } from "./logger.mjs";

function extractRelevantJobUrl(text) {
  const matches = String(text || "").match(/https?:\/\/[^\s)]+/gi) || [];
  if (matches.length === 0) return "";
  const cleaned = matches.map((url) => url.replace(/[.,;]+$/, ""));
  const priorityPatterns = [
    /apply/i, /jobs?/i, /careers?/i, /greenhouse/i,
    /lever/i, /wellfound/i, /naukri/i, /internshala/i,
  ];
  for (const pattern of priorityPatterns) {
    const matched = cleaned.find((url) => pattern.test(url));
    if (matched) return matched;
  }
  return cleaned[cleaned.length - 1];
}

async function getMultilineInput(prompt) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  logger.info(prompt);
  logger.info('(When finished pasting, type "DONE" on a new line and press Enter)');
  logger.info("-".repeat(60));
  return new Promise((resolve) => {
    const lines = [];
    rl.on("line", (line) => {
      if (line.trim() === "DONE") {
        rl.close();
        resolve(lines.join("\n"));
      } else {
        lines.push(line);
      }
    });
  });
}

function displayResult(result) {
  const gradeColors = { A: "[A]", B: "[B]", C: "[C]", D: "[D]", F: "[F]" };
  const verdictIcon = { "Apply Now": "[OK]", "Apply with Prep": "[PREP]", "Apply Carefully": "[WARN]", Skip: "[SKIP]" };

  logger.info("\n" + "=".repeat(60));
  logger.info(`${gradeColors[result.grade] || "[ ]"} GRADE: ${result.grade}  |  SCORE: ${result.score}/10`);
  logger.info(`${verdictIcon[result.verdict] || "[INFO]"} VERDICT: ${result.verdict}`);
  logger.info("=".repeat(60));
  logger.info(`Company : ${result.company}\nRole    : ${result.role}\nLocation: ${result.location}\nSalary  : ${result.salary_estimate}`);
  logger.info("-".repeat(60));
  logger.info(`FIT SUMMARY:\n   ${result.fit_summary}`);
  logger.info("-".repeat(60));

  if (result.strengths?.length) {
    logger.info("KEY STRENGTHS:");
    result.strengths.forEach((s) => logger.info(`   - ${s}`));
  }
  if (result.gaps?.length) {
    logger.info("\nSKILL GAPS:");
    result.gaps.forEach((g) => logger.info(`   - ${g}`));
  }
  if (result.cv_highlights?.length) {
    logger.info("\nRECOMMENDED RESUME HIGHLIGHTS:");
    result.cv_highlights.forEach((h) => logger.info(`   - ${h}`));
  }
  if (result.interview_prep?.length) {
    logger.info("\nINTERVIEW PREP:");
    result.interview_prep.forEach((q, i) => logger.info(`   ${i + 1}. ${q}`));
  }
  if (result.negotiation_note) {
    logger.info(`\nSALARY NEGOTIATION TIP:\n   ${result.negotiation_note}`);
  }
  if (result.action_items?.length) {
    logger.info("\nNEXT STEPS:");
    result.action_items.forEach((a, i) => logger.info(`   ${i + 1}. ${a}`));
  }
  logger.info("=".repeat(60));
}

function saveReport(result, jobUrl = "", jobDescription = "") {
  const candidateIdentity = {
    company: result.company,
    role: result.role,
    location: result.location,
    url: jobUrl || null,
    apply_url: jobUrl || null,
  };
  const existing = loadApplications().find((app) => applicationsMatch(app, candidateIdentity));
  const preservedStatus =
    existing?.status &&
    !["new", "pending", "evaluated", "failed", "error"].includes(String(existing.status).toLowerCase())
      ? existing.status
      : "evaluated";
  const id = existing?.id || generateApplicationId();
  const timestamp = new Date().toISOString();
  const reportDir = REPORTS_DIR;
  fs.mkdirSync(reportDir, { recursive: true });

  const userId = process.env.JOBSTRIDER_USER_ID || process.env.JOB_OPS_USER_ID || "1";
  const userPrefix = `u${userId}_`;
  const reportFile = path.join(reportDir, `${userPrefix}${sanitizeFileStem(result.company, "company")}_${id}.md`);
  const reportContent = `# ${result.company} - ${result.role}
**Date:** ${timestamp}
**Score:** ${result.score}/10 (${result.grade})
**Verdict:** ${result.verdict}
**Location:** ${result.location}
**Salary Estimate:** ${result.salary_estimate}

## Fit Summary
${result.fit_summary}

## Strengths
${result.strengths?.map((s) => `- ${s}`).join("\n")}

## Gaps
${result.gaps?.map((g) => `- ${g}`).join("\n")}

## CV Highlights for This Role
${result.cv_highlights?.map((h) => `- ${h}`).join("\n")}

## Interview Prep
${result.interview_prep?.map((q, i) => `${i + 1}. ${q}`).join("\n")}

## Negotiation Note
${result.negotiation_note}

## Next Steps
${result.action_items?.map((a, i) => `${i + 1}. ${a}`).join("\n")}

---
*JobStrider System | ${timestamp}*
`;
  fs.writeFileSync(reportFile, reportContent);

  const trimmedJd = String(jobDescription || "").trim();
  const application = {
    id, timestamp,
    company: result.company,
    role: result.role,
    location: result.location,
    url: jobUrl || null,
    apply_url: jobUrl || null,
    content: trimmedJd ? trimmedJd.slice(0, 12000) : "",
    salary_estimate: result.salary_estimate,
    score: result.score,
    grade: result.grade,
    verdict: result.verdict,
    fit_summary: result.fit_summary,
    strengths: result.strengths || [],
    gaps: result.gaps || [],
    cv_highlights: result.cv_highlights || [],
    interview_prep: result.interview_prep || [],
    negotiation_note: result.negotiation_note || "",
    action_items: result.action_items || [],
    evaluated_by: result.evaluated_by || "gemini",
    status: preservedStatus,
    report_file: reportFile,
  };
  upsertApplication(application);
  return { id, reportFile, application };
}

async function main() {
  const args = process.argv.slice(2);
  const nonInteractive = args.includes("--non-interactive");
  const jsonOutput = args.includes("--json");
  const jdFileArg = args.find((a) => a.startsWith("--jd-file="))?.slice("--jd-file=".length);
  const urlArg = args.find((a) => a.startsWith("--url="))?.slice("--url=".length) || "";

  if (!nonInteractive) {
    console.clear();
  }
  logger.info("============================================================");
  logger.info("        JobStrider Job Evaluator (Gemini 2.5 Flash Free)");
  logger.info("============================================================\n");

  const config = loadConfig({ requireApiKey: false });
  const hasGeminiKey = Boolean(
    config.gemini_api_key && !/YOUR_GEMINI_API_KEY/i.test(config.gemini_api_key)
  );
  const allowGroqScoring = Boolean(
    (config.allow_groq_scoring_fallback || process.env.ALLOW_GROQ_SCORING_FALLBACK === "true") &&
      hasGroqConfigured({ config })
  );
  if (!hasGeminiKey && !allowGroqScoring) {
    logger.error(
      "Gemini API key missing. Add GEMINI_API_KEY to .env (or enable Groq scoring fallback with GROQ_API_KEY)."
    );
    process.exit(1);
  }
  backupIfNeeded();
  const experienceProfile = getExperienceProfile(config);
  let cv = "";
  try {
    cv = loadCVWithCache();
    logger.info("CV loaded");
    logger.info(`Experience profile: ${experienceProfile.label}`);
    logger.info("-".repeat(60) + "\n");
  } catch (error) {
    logger.error(`${error.message}`);
    process.exit(1);
  }

  let jd = "";
  if (jdFileArg) {
    if (!fs.existsSync(jdFileArg)) {
      logger.error(`Job description file not found: ${jdFileArg}`);
      process.exit(1);
    }
    jd = fs.readFileSync(jdFileArg, "utf8");
  } else if (nonInteractive) {
    jd = fs.readFileSync(0, "utf8");
  } else {
    logger.info("Paste Job Description (copied from the target job posting or careers page)");
    jd = await getMultilineInput("\n");
  }

  let urlReadError = "";
  if ((!jd || jd.trim().length < 50) && urlArg) {
    try {
      logger.info(`Fetching job posting from ${urlArg}...`);
      const { readJobWithAgentReach } = await import("./src/services/deepJobReader.mjs");
      const deepRead = await readJobWithAgentReach(urlArg);
      if (deepRead.ok && deepRead.content && deepRead.content.length >= 50) {
        jd = `${deepRead.title ? `Title: ${deepRead.title}\n` : ""}${deepRead.content}`;
        const viaLabel = deepRead.source === "fetch_fallback" ? "direct fetch" : "Agent Reach";
        logger.info(`✔ Retrieved job description via ${viaLabel} (${jd.length} chars).`);
      } else {
        urlReadError = deepRead?.error || "Retrieved job description was too short or empty.";
        logger.error(`Failed to read job posting from URL: ${urlReadError}`);
      }
    } catch (err) {
      urlReadError = err?.message || String(err);
      logger.error(`Failed to read job posting from URL: ${urlReadError}`);
    }
  }

  if (!jd || jd.trim().length < 50) {
    const suffix = urlReadError ? ` (${urlReadError})` : "";
    logger.error(`Job description is too short. Please provide the full job description.${suffix}`);
    process.exit(1);
  }

  const detectedJobUrl = extractRelevantJobUrl(jd);
  let normalizedJobUrl = urlArg || detectedJobUrl;
  if (!normalizedJobUrl && !nonInteractive) {
    const urlInput = await getMultilineInput("Job URL is optional. Paste it on a new line or type DONE to skip:");
    normalizedJobUrl = String(urlInput || "").split(/\s+/).find((token) => /^https?:\/\//i.test(token)) || "";
  }

  logger.info("\nEvaluating job fit via routed LLM (Gemini primary)... (10-20 seconds)\n");
  try {
    const allowScoringFallback = Boolean(
      config?.allow_groq_scoring_fallback || process.env.ALLOW_GROQ_SCORING_FALLBACK === "true"
    );
    const prompt = buildDeepEvaluationPrompt(jd, cv, experienceProfile, config);
    const response = await callLLM("score_job", [{ role: "user", content: prompt }], {
      config,
      temperature: 0.1,
      maxOutputTokens: 4096,
      responseFormat: { type: "json_object" },
      allowGroqFallback: allowScoringFallback,
    });
    const rawText = response?.text || String(response);
    const usedGroqFallback = response?.provider === "groq";
    const result = validateEvaluation(safeJsonParse(rawText), {
      provider: response?.provider,
      model: response?.model,
      evaluated_by: response?.provider
        ? `${response.provider}/${response.model}${usedGroqFallback ? " (fallback)" : ""}`
        : "gemini",
      jobDescription: jd,
      hasDescription: Boolean(jd && jd.trim().length >= 50),
      gradeThresholds: config.grade_thresholds,
    });

    const isBorderlineGrade =
      Math.abs(result.score - 8.0) <= 0.25 || Math.abs(result.score - 6.5) <= 0.25;
    if (
      !usedGroqFallback &&
      isBorderlineGrade &&
      hasGroqConfigured({ config }) &&
      config?.groq_prescreen_enabled !== false
    ) {
      try {
        const secondPrompt = buildSecondOpinionPrompt(
          jd,
          getCompactCVProfile(cv),
          experienceProfile,
          result
        );
        const secondResp = await callLLM(
          "pre_screen_job",
          [{ role: "user", content: secondPrompt }],
          {
            config,
            temperature: 0.1,
            maxOutputTokens: 256,
            responseFormat: { type: "json_object" },
            allowGroqFallback: false,
          }
        );
        const opinion = safeJsonParse(secondResp?.text || String(secondResp));
        const parsedSuggested = Number(opinion?.suggested_score);
        const hasSuggested = Number.isFinite(parsedSuggested) && parsedSuggested >= 1 && parsedSuggested <= 10;
        const suggestedText = hasSuggested ? ` [suggested: ${parsedSuggested.toFixed(1)}/10]` : "";
        if (opinion?.note || hasSuggested) {
          const tag = opinion?.agree === false ? "Groq 2nd opinion (borderline)" : "Groq 2nd opinion";
          const noteText = opinion?.note ? String(opinion.note).trim() : "Score reviewed.";
          const fullNote = `${tag}${suggestedText}: ${noteText}`;
          result.action_items = [
            ...(result.action_items || []),
            fullNote,
          ];
          if (!jsonOutput) {
            logger.info(`[Second Opinion] ${fullNote}`);
          }
        }
      } catch {
        // Non-blocking: ignore second-opinion errors so primary evaluation always saves
      }
    }

    if (!jsonOutput) {
      displayResult(result);
    }
    const { id, reportFile, application } = saveReport(result, normalizedJobUrl, jd);
    if (jsonOutput) {
      console.log(`EVAL_RESULT_JSON:${JSON.stringify(application)}`);
    } else {
      logger.info(`\nReport saved: ${reportFile}\nTracker updated (ID: ${id})\n\nTo view all tracked applications: node tracker.mjs\n`);
    }
  } catch (err) {
    if (err instanceof SyntaxError) {
      logger.error("Failed to parse Gemini response JSON. Please retry.");
    } else {
      logger.error(`Error: ${err.message}`);
      if (err.message?.includes("API_KEY")) logger.error("-> Please verify GEMINI_API_KEY in your .env file.");
    }
    process.exit(1);
  }
}

export { main };

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  main();
}
