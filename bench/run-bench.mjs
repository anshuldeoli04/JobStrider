#!/usr/bin/env node
/**
 * JobStrider evaluation benchmark
 *
 * Why this exists: prompt, budget and model changes are currently unmeasurable.
 * "The scores look better" is not a claim anyone can check. This harness turns a
 * hand-graded set (bench/eval-labels.json) into a pass/fail signal.
 *
 * Modes:
 *   node bench/run-bench.mjs                 deterministic checks only (no API, no key)
 *   node bench/run-bench.mjs --rank          add the pre-ranker ordering report
 *   node bench/run-bench.mjs --llm           full AI grading (needs GEMINI_API_KEY)
 *   node bench/run-bench.mjs --llm --json    machine-readable output
 *
 * Exit codes:
 *   0  all labeled expectations met (or nothing labeled yet)
 *   1  at least one labeled job missed its expected grade
 *   2  harness/configuration problem (missing file, no labels, missing key)
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  gradeFromScore,
  DEFAULT_GRADE_THRESHOLDS,
} from "../src/services/evaluationValidator.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LABELS_FILE = path.join(__dirname, "eval-labels.json");

const args = process.argv.slice(2);
const useLlm = args.includes("--llm");
const wantRank = args.includes("--rank");
const asJson = args.includes("--json");

const GRADES = ["A", "B", "C", "D", "F"];

function loadLabels() {
  if (!fs.existsSync(LABELS_FILE)) {
    console.error(`Missing ${LABELS_FILE}`);
    process.exit(2);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(LABELS_FILE, "utf8"));
  } catch (err) {
    console.error(`Could not parse ${LABELS_FILE}: ${err.message}`);
    process.exit(2);
  }
  const jobs = Array.isArray(parsed.jobs) ? parsed.jobs : [];
  return {
    thresholds: parsed.thresholds || DEFAULT_GRADE_THRESHOLDS,
    profile: parsed.candidate_profile || "",
    jobs: jobs.filter((job) => job && (job.content || job.role)),
  };
}

function emptyMatrix() {
  const m = {};
  for (const actual of GRADES) {
    m[actual] = {};
    for (const expected of GRADES) m[actual][expected] = 0;
  }
  return m;
}

function renderMatrix(matrix) {
  const widths = [4, ...GRADES.map(() => 5)];
  const pad = (value, width) => String(value).padEnd(width, " ");
  const lines = [];
  lines.push(`  actual \\ expected  ${GRADES.map((g) => pad(g, 5)).join("")}`);
  for (const actual of GRADES) {
    const row = GRADES.map((expected) => pad(matrix[actual][expected], 5)).join("");
    lines.push(`  ${pad(actual, 18)}${row}`);
  }
  return lines.join("\n");
}

function summarize(rows) {
  const labeled = rows.filter((r) => r.expected && r.actual);
  const exact = labeled.filter((r) => r.actual === r.expected).length;
  // Off-by-one grade (B vs C) is a far cheaper mistake than B vs F.
  const adjacent = labeled.filter(
    (r) => Math.abs(GRADES.indexOf(r.actual) - GRADES.indexOf(r.expected)) <= 1
  ).length;
  return {
    labeled: labeled.length,
    exact,
    adjacent,
    exactPct: labeled.length ? Math.round((exact / labeled.length) * 100) : null,
    adjacentPct: labeled.length ? Math.round((adjacent / labeled.length) * 100) : null,
  };
}

async function gradeOne(job, ctx) {
  const { evaluateJob } = await import("../scan-evaluate.mjs");
  const experienceProfile = { years: job.min_experience_years ?? 0, level: "fresher" };
  const config = { grade_thresholds: ctx.thresholds };
  const evaluation = await evaluateJob(job, ctx.profile, experienceProfile, config);
  return { grade: evaluation.grade, score: evaluation.score, verdict: evaluation.verdict };
}

function deterministicChecks(data) {
  const problems = [];
  for (const job of data.jobs) {
    // Every stored job must be gradeable: a labeled entry with no description is
    // capped at 6.5 by validateEvaluation, so a "B or higher" label would be
    // unsatisfiable by design.
    const hasContent = typeof job.content === "string" && job.content.trim().length >= 150;
    if (job.expected_grade && !hasContent) {
      problems.push({
        id: job.id,
        problem: "expected_grade is set but content is shorter than 150 chars, so grading is capped at 6.5",
      });
    }
    if (job.expected_grade && !GRADES.includes(job.expected_grade)) {
      problems.push({ id: job.id, problem: `invalid expected_grade "${job.expected_grade}"` });
    }
    if (job.min_experience_years != null && Number.isNaN(Number(job.min_experience_years))) {
      problems.push({ id: job.id, problem: "min_experience_years is not a number" });
    }
  }
  return problems;
}

async function main() {
  const data = loadLabels();
  const problems = deterministicChecks(data);

  if (problems.length) {
    console.log("Dataset problems:");
    for (const p of problems) console.log(`  - ${p.id}: ${p.problem}`);
    console.log("");
  }

  const rows = [];

  if (useLlm) {
    const hasKey = Boolean(
      (process.env.GEMINI_API_KEY || "").trim() &&
        !/YOUR_GEMINI_API_KEY/i.test(process.env.GEMINI_API_KEY || "")
    );
    if (!hasKey) {
      console.error("--llm requested but GEMINI_API_KEY is not configured.");
      process.exit(2);
    }
    console.log(`Grading ${data.jobs.length} job(s) through the real pipeline...`);
    for (const job of data.jobs) {
      try {
        const result = await gradeOne(job, data);
        rows.push({
          id: job.id,
          company: job.company,
          role: job.role,
          expected: job.expected_grade || null,
          actual: result.grade,
          score: result.score,
          verdict: result.verdict,
          error: null,
        });
        console.log(`  ${job.id}: ${result.grade} (${result.score}) expected ${job.expected_grade || "-"}`);
      } catch (err) {
        rows.push({
          id: job.id,
          company: job.company,
          role: job.role,
          expected: job.expected_grade || null,
          actual: null,
          score: null,
          verdict: null,
          error: err.message,
        });
        console.log(`  ${job.id}: ERROR ${err.message}`);
      }
    }
  } else {
    for (const job of data.jobs) {
      rows.push({
        id: job.id,
        company: job.company,
        role: job.role,
        expected: job.expected_grade || null,
        actual: null,
        score: null,
        verdict: null,
        error: null,
      });
    }
  }

  const matrix = emptyMatrix();
  for (const row of rows) {
    if (row.actual && row.expected) matrix[row.actual][row.expected] += 1;
  }
  const stats = summarize(rows);

  if (asJson) {
    console.log(JSON.stringify({ rows, stats, matrix, problems }, null, 2));
  } else {
    console.log("");
    console.log("Deterministic checks:");
    console.log(`  jobs loaded            ${data.jobs.length}`);
    console.log(`  labeled (expected set) ${stats.labeled}`);
    const usesDefaults = ["A", "B", "C", "D"].every(
      (g) => Number(data.thresholds[g]) === Number(DEFAULT_GRADE_THRESHOLDS[g])
    );
    console.log(`  threshold source       ${usesDefaults ? "defaults" : "file"}`);
    console.log(`  grade boundaries       A>=${data.thresholds.A} B>=${data.thresholds.B} C>=${data.thresholds.C} D>=${data.thresholds.D}`);
    if (useLlm) {
      console.log("");
      console.log("Confusion matrix (actual vs expected):");
      console.log(renderMatrix(matrix));
      console.log("");
      console.log(`  exact grade match      ${stats.exact}/${stats.labeled} (${stats.exactPct ?? "-"}%)`);
      console.log(`  within one grade       ${stats.adjacent}/${stats.labeled} (${stats.adjacentPct ?? "-"}%)`);
    } else {
      console.log("");
      console.log("Run with --llm to grade through the real pipeline (needs GEMINI_API_KEY).");
    }
    if (stats.labeled === 0) {
      console.log("");
      console.log("No labeled jobs yet: fill expected_grade in bench/eval-labels.json to get a signal.");
      console.log("Suggested target: 30-40 real postings, hand-graded, mixed A/B/C/D/F.");
    }
  }

  if (problems.length) process.exit(2);
  const missed = rows.filter((r) => r.expected && r.actual && r.actual !== r.expected);
  if (missed.length) {
    if (!asJson) {
      console.log("");
      console.log("Grade mismatches:");
      for (const m of missed) console.log(`  - ${m.id}: expected ${m.expected}, got ${m.actual}`);
    }
    process.exit(1);
  }
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("Benchmark failed:", err.message);
    process.exit(2);
  });
}

export { loadLabels, summarize, emptyMatrix, deterministicChecks, gradeFromScore };
