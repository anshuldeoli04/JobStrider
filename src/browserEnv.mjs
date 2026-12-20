import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..");

/**
 * Resolve bundled browser binaries shipped alongside the packaged desktop app
 * or staged in the repository's local browsers/ directory.
 */
export function resolveBundledBrowsersDir() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, "browsers"));
  }
  candidates.push(path.join(REPO_ROOT, "browsers"));

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        const entries = fs.readdirSync(candidate, { withFileTypes: true });
        const hasChromium = entries.some(
          (e) => e.isDirectory() && (e.name.startsWith("chromium-") || e.name.startsWith("chromium_headless_shell-"))
        );
        if (hasChromium) return candidate;
      }
    } catch {
      // Ignore inaccessible candidate directories
    }
  }
  return null;
}

/**
 * Resolve the standard user-level Playwright browser cache directory.
 */
export function resolveUserBrowsersDir() {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "ms-playwright");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Caches", "ms-playwright");
  }
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "ms-playwright");
}

/**
 * Determine the active Playwright browsers directory before Playwright loads.
 * Priority: explicit env var -> bundled app resources -> user cache.
 */
export function resolveBrowsersPath() {
  const explicit = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (explicit && String(explicit).trim()) {
    return String(explicit).trim();
  }
  const bundled = resolveBundledBrowsersDir();
  if (bundled) {
    return bundled;
  }
  return resolveUserBrowsersDir();
}

const bundledDir = resolveBundledBrowsersDir();
const activePath = resolveBrowsersPath();
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = activePath;
}

export const BROWSERS_BUNDLED = Boolean(bundledDir);
export const ACTIVE_BROWSERS_PATH = activePath;
