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

/**
 * Reads a job posting URL using agent-reach's deep reader.
 * @param {string} url - Target job posting URL
 * @returns {Promise<{ ok: boolean, title?: string, content?: string, raw?: object, error?: string }>}
 */
export async function readJobWithAgentReach(url) {
  if (!url || typeof url !== "string") {
    return { ok: false, error: "Invalid URL provided." };
  }

  // SSRF guard: Ensure URL is public and does not point to internal/loopback/cloud metadata IPs
  const safeCheck = await validateSafeUrl(url);
  if (!safeCheck.safe) {
    return { ok: false, error: `URL blocked by security guardrail: ${safeCheck.reason}` };
  }

  if (!isAgentReachAvailable()) {
    return { ok: false, error: "agent-reach CLI is not available on this machine." };
  }

  try {
    let stdout = "";
    try {
      const res = await execFileAsync("agent-reach", ["read", url], {
        encoding: "utf8",
        shell: false,
        timeout: 20000,
        maxBuffer: 5 * 1024 * 1024,
      });
      stdout = res.stdout || "";
    } catch (execErr) {
      const errDetail = execErr.stderr?.slice(0, 150) || execErr.message || "Empty output";
      return {
        ok: false,
        error: `agent-reach read failed (exit ${execErr.code ?? 1}): ${errDetail}`,
      };
    }

    if (!stdout.trim()) {
      return {
        ok: false,
        error: "agent-reach read failed (exit 0): Empty output",
      };
    }

    const data = JSON.parse(stdout.trim());
    if (!data.ok) {
      return {
        ok: false,
        error: data.error?.message || `agent-reach reported error: ${data.error?.code || "UNKNOWN"}`,
      };
    }

    const item = Array.isArray(data.items) ? data.items[0] : data;
    const rawText = item?.text || data.text || "";
    const sanitized = sanitizePosting(rawText);

    return {
      ok: true,
      title: item?.title || data.title || "Job Posting",
      content: sanitized.cleanedText,
      isClean: sanitized.isSafe,
      flags: sanitized.flags,
      url,
    };
  } catch (err) {
    logger.warn(`readJobWithAgentReach error: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

export default {
  readJobWithAgentReach,
};
