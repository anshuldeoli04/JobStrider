import test from "node:test";
import assert from "node:assert/strict";
import {
  callGroq,
  DEFAULT_GROQ_MODEL,
  GROQ_FALLBACK_MODELS,
} from "../llm/providers/groq.mjs";
import {
  callLLM,
  hasGroqConfigured,
  providerHealth,
  QuotaExhaustedError,
  TASK_ROUTING,
} from "../llm/llmClient.mjs";
import {
  buildPreScreenPrompt,
  buildSecondOpinionPrompt,
} from "../llm/evalPrompt.mjs";
import {
  getGeminiUsageStats,
  getGroqUsageStats,
  getProviderUsageSummary,
  recordGeminiSaved,
  trackGeminiCall,
  trackGroqCall,
} from "../config-utils.mjs";
import { runStage1PreScreen } from "../scan-evaluate.mjs";

test("Groq defaults point to active free models and include fallback list", () => {
  assert.strictEqual(DEFAULT_GROQ_MODEL, "openai/gpt-oss-120b");
  assert.ok(Array.isArray(GROQ_FALLBACK_MODELS) && GROQ_FALLBACK_MODELS.length >= 2);
  assert.ok(!GROQ_FALLBACK_MODELS.includes("llama-3.3-70b-versatile"));
});

test("TASK_ROUTING assigns pre_screen_job and compress_jd to Groq without Gemini fallback", async () => {
  assert.strictEqual(TASK_ROUTING.pre_screen_job, "groq");
  assert.strictEqual(TASK_ROUTING.compress_jd, "groq");

  const savedGroqUntil = providerHealth.groq.until;
  const savedGeminiUntil = providerHealth.gemini.until;
  try {
    providerHealth.groq.until = Date.now() + 60000;
    providerHealth.gemini.until = 0;

    await assert.rejects(
      async () => callLLM("pre_screen_job", [{ role: "user", content: "ping" }]),
      (err) => err instanceof QuotaExhaustedError
    );
  } finally {
    providerHealth.groq.until = savedGroqUntil;
    providerHealth.gemini.until = savedGeminiUntil;
  }
});

test("hasGroqConfigured ignores empty or placeholder keys", () => {
  const orig = process.env.GROQ_API_KEY;
  try {
    delete process.env.GROQ_API_KEY;
    assert.strictEqual(hasGroqConfigured({ config: { groq_api_key: "" } }), false);
    assert.strictEqual(hasGroqConfigured({ config: { groq_api_key: "YOUR_GROQ_API_KEY_HERE" } }), false);
    assert.strictEqual(hasGroqConfigured({ config: { groq_api_key: "gsk_test_12345" } }), true);
  } finally {
    if (orig !== undefined) process.env.GROQ_API_KEY = orig;
    else delete process.env.GROQ_API_KEY;
  }
});

test("callGroq falls back to secondary Groq model on 404 model_decommissioned", async () => {
  const originalFetch = globalThis.fetch;
  const calledModels = [];

  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calledModels.push(body.model);
    if (calledModels.length === 1) {
      return new Response(
        JSON.stringify({ error: { message: "model decommissioned", code: "model_decommissioned" } }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({
        model: body.model,
        choices: [{ message: { content: '{"pass":true,"quick_score":7.5,"reason":"Matches"}' } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  try {
    const result = await callGroq([{ role: "user", content: "Screen this job" }], {
      apiKey: "gsk_test_fallback_key",
      model: "retired-groq-model",
      groqMinDelayMs: 0,
    });
    assert.strictEqual(calledModels[0], "retired-groq-model");
    assert.strictEqual(calledModels[1], GROQ_FALLBACK_MODELS[0]);
    assert.strictEqual(result.provider, "groq");
    assert.strictEqual(result.model, GROQ_FALLBACK_MODELS[0]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Usage tracker records Groq calls and Gemini calls saved without breaking Gemini stats", () => {
  const testDay = "2099-12-31";
  trackGeminiCall(testDay, { success: true });
  trackGroqCall(testDay, { success: true });
  recordGeminiSaved(testDay);

  const geminiStats = getGeminiUsageStats(testDay);
  const groqStats = getGroqUsageStats(testDay);
  const summary = getProviderUsageSummary(testDay);

  assert.ok(geminiStats.success >= 1);
  assert.ok(groqStats.success >= 1);
  assert.ok(groqStats.gemini_saved >= 1);
  assert.strictEqual(summary.groq_today, groqStats.success);
  assert.strictEqual(summary.gemini_saved, groqStats.gemini_saved);
});

test("Stage-1 pre-screen rejects clear mismatches and falls back gracefully on errors", async () => {
  const originalFetch = globalThis.fetch;
  const savedGroqUntil = providerHealth.groq.until;
  providerHealth.groq.until = 0;

  try {
    const job = {
      company: "Enterprise Corp",
      role: "Senior Staff Architect (8+ years)",
      location: "Bengaluru",
      experience: "8-12 years",
      min_experience_years: 8,
      content: "Requires 8+ years of enterprise architecture leadership and 10 years Java experience.",
    };
    const cvCompact = "CANDIDATE: Fresher\nSKILLS: JavaScript, Node.js, React";
    const expProfile = { years: 0, level: "fresher" };

    const prompt = buildPreScreenPrompt(job, cvCompact, expProfile);
    assert.match(prompt, /SCREENING RULES/);

    const secondPrompt = buildSecondOpinionPrompt(job.content, cvCompact, expProfile, {
      score: 6.5,
      grade: "B",
      fit_summary: "Borderline fit",
    });
    assert.match(secondPrompt, /BORDERLINE|borderline/i);

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          model: "openai/gpt-oss-120b",
          choices: [
            {
              message: {
                content: JSON.stringify({
                  pass: false,
                  quick_score: 2.0,
                  reason: "Requires 8+ years of experience for a fresher profile.",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const rejectedRes = await runStage1PreScreen(job, cvCompact, expProfile, {
      groq_api_key: "gsk_test_prescreen",
      groq_prescreen_enabled: true,
    });

    assert.strictEqual(rejectedRes.rejected, true);
    assert.strictEqual(rejectedRes.evaluation.grade, "F");
    assert.strictEqual(rejectedRes.evaluation.verdict, "Skip");
    assert.match(rejectedRes.evaluation.evaluated_by, /^groq\/openai\/gpt-oss-120b/);

    // Error / unavailable Groq must NOT block Stage-2 Gemini evaluation
    globalThis.fetch = async () => {
      throw new Error("Network unreachable");
    };
    const fallbackRes = await runStage1PreScreen(job, cvCompact, expProfile, {
      groq_api_key: "gsk_test_prescreen",
      groq_prescreen_enabled: true,
    });
    assert.strictEqual(fallbackRes.rejected, false);
  } finally {
    globalThis.fetch = originalFetch;
    providerHealth.groq.until = savedGroqUntil;
  }
});
