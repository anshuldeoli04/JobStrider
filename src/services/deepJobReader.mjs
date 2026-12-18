/**
 * JobStrider Deep Job Reader (via Agent Reach)
 * Fetches and extracts full job descriptions from arbitrary web links
 * (including protected or client-rendered portals) via the agent-reach CLI.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isAgentReachAvailable } from "../scrapers/agentReach.mjs";
import { sanitizePosting } from "../security/postingGuard.mjs";
import { validateSafeUrl } from "../utils/urlValidator.mjs";
import logger from "../../logger.mjs";

const execFileAsync = promisify(execFile);
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 12000;
const FALLBACK_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

function decodeHtmlEntities(text) {
  return String(text || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : " ";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = parseInt(hex, 16);
      return n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : " ";
    });
}

export function extractHtmlTitleAndText(html) {
  const raw = String(html || "");
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim()
    : "";

  const stripped = raw
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  const text = decodeHtmlEntities(stripped)
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();

  return { title, text };
}

async function fetchJobWithFallback(url, options = {}) {
  const fetchImpl = options.fetchFn || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "HTTP fetch is not available in this runtime." };
  }

  let currentUrl = url;
  let redirectCount = 0;

  while (redirectCount <= MAX_REDIRECTS) {
    const safeCheck = await validateSafeUrl(currentUrl, options);
    if (!safeCheck.safe) {
      return { ok: false, error: `URL blocked by security guardrail: ${safeCheck.reason}` };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? FETCH_TIMEOUT_MS);
    let response;
    try {
      response = await fetchImpl(currentUrl, {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": FALLBACK_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
        },
      });
    } catch (err) {
      return { ok: false, error: `HTTP fetch failed: ${err?.message || String(err)}` };
    } finally {
      clearTimeout(timeout);
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers?.get?.("location");
      if (!location) {
        return { ok: false, error: `HTTP ${response.status} redirect missing Location header.` };
      }
      try {
        currentUrl = new URL(location, currentUrl).href;
      } catch {
        return { ok: false, error: `Invalid redirect URL: ${location}` };
      }
      redirectCount++;
      if (redirectCount > MAX_REDIRECTS) {
        return { ok: false, error: `Too many redirects (exceeded limit of ${MAX_REDIRECTS}).` };
      }
      continue;
    }

    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status} ${response.statusText || "error"}`.trim() };
    }

    const contentType = String(response.headers?.get?.("content-type") || "").toLowerCase();
    const body = await response.text();
    const { title, text } = contentType.includes("text/plain")
      ? { title: "", text: String(body || "").trim() }
      : extractHtmlTitleAndText(body);

    if (!text || text.length < 50) {
      return {
        ok: false,
        error: "Fetched page did not contain enough readable job description text.",
      };
    }

    const sanitized = sanitizePosting(text);
    if (!sanitized.cleanedText || sanitized.cleanedText.length < 50) {
      return {
        ok: false,
        error: "Sanitized page content did not contain enough readable job description text.",
      };
    }

    return {
      ok: true,
      title: title || "Job Posting",
      content: sanitized.cleanedText,
      isClean: sanitized.isSafe,
      flags: sanitized.flags,
      url: currentUrl,
      source: "fetch_fallback",
    };
  }

  return { ok: false, error: "Too many redirects." };
}

/**
 * Reads a job posting URL using agent-reach's deep reader, falling back to
 * SSRF-validated HTTP fetch + HTML-to-text extraction when agent-reach is unavailable or fails.
 * @param {string} url - Target job posting URL
 * @param {object} [options]
 * @returns {Promise<{ ok: boolean, title?: string, content?: string, raw?: object, error?: string, source?: string }>}
 */
export async function readJobWithAgentReach(url, options = {}) {
  if (!url || typeof url !== "string") {
    return { ok: false, error: "Invalid URL provided." };
  }

  // SSRF guard: Ensure URL is public and does not point to internal/loopback/cloud metadata IPs
  const safeCheck = await validateSafeUrl(url, options);
  if (!safeCheck.safe) {
    return { ok: false, error: `URL blocked by security guardrail: ${safeCheck.reason}` };
  }

  let agentReachError = "";
  if (!options.skipAgentReach && isAgentReachAvailable()) {
    try {
      const res = await execFileAsync("agent-reach", ["read", url], {
        encoding: "utf8",
        shell: false,
        timeout: 20000,
        maxBuffer: 5 * 1024 * 1024,
      });
      const stdout = res.stdout || "";
      if (!stdout.trim()) {
        agentReachError = "agent-reach read failed (exit 0): Empty output";
      } else {
        const data = JSON.parse(stdout.trim());
        if (!data.ok) {
          agentReachError =
            data.error?.message || `agent-reach reported error: ${data.error?.code || "UNKNOWN"}`;
        } else {
          const item = Array.isArray(data.items) ? data.items[0] : data;
          const rawText = item?.text || data.text || "";
          const sanitized = sanitizePosting(rawText);
          if (sanitized.cleanedText && sanitized.cleanedText.length >= 50) {
            return {
              ok: true,
              title: item?.title || data.title || "Job Posting",
              content: sanitized.cleanedText,
              isClean: sanitized.isSafe,
              flags: sanitized.flags,
              url,
              source: "agent_reach",
            };
          }
          agentReachError = "agent-reach returned insufficient job description text.";
        }
      }
    } catch (err) {
      const errDetail = err.stderr?.slice(0, 150) || err.message || "Unknown error";
      agentReachError = `agent-reach read failed (exit ${err.code ?? 1}): ${errDetail}`;
      logger.warn(`readJobWithAgentReach agent-reach error: ${agentReachError}`);
    }
  } else {
    agentReachError = "agent-reach CLI is not available on this machine.";
  }

  const fallbackRes = await fetchJobWithFallback(url, options);
  if (fallbackRes.ok) {
    return fallbackRes;
  }

  const combinedError = `${agentReachError} Direct fetch fallback also failed: ${fallbackRes.error}`;
  logger.warn(`readJobWithAgentReach failed: ${combinedError}`);
  return { ok: false, error: combinedError };
}

export default {
  readJobWithAgentReach,
};
