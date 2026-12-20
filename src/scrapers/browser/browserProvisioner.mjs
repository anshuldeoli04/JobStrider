import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  REPO_ROOT,
  ACTIVE_BROWSERS_PATH,
  BROWSERS_BUNDLED,
  resolveBrowsersPath,
} from "../../browserEnv.mjs";

export { ACTIVE_BROWSERS_PATH, BROWSERS_BUNDLED, resolveBrowsersPath };

const SYSTEM_BROWSER_PATHS = {
  win32: {
    msedge: [
      path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Edge", "Application", "msedge.exe"),
    ],
    chrome: [
      path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
      path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
      path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
    ],
  },
  darwin: {
    msedge: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
    chrome: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  },
  linux: {
    msedge: ["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable"],
    chrome: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"],
  },
};

function candidateChromiumSubpaths() {
  if (process.platform === "win32") {
    return [
      path.join("chrome-win64", "chrome.exe"),
      path.join("chrome-win", "chrome.exe"),
      path.join("chrome-headless-shell-win64", "chrome-headless-shell.exe"),
      path.join("chrome-headless-shell-win32", "chrome-headless-shell.exe"),
    ];
  }
  if (process.platform === "darwin") {
    return [
      path.join("chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
      path.join("chrome-mac", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
      path.join("chrome-headless-shell-mac-arm64", "chrome-headless-shell"),
      path.join("chrome-headless-shell-mac-x64", "chrome-headless-shell"),
    ];
  }
  return [
    path.join("chrome-linux64", "chrome"),
    path.join("chrome-linux", "chrome"),
    path.join("chrome-headless-shell-linux64", "chrome-headless-shell"),
  ];
}

/**
 * Find an installed Playwright Chromium executable under the given browsers root.
 */
export function findChromiumExecutable(root = resolveBrowsersPath()) {
  if (!root || !fs.existsSync(root)) return null;
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }

  const dirs = entries
    .filter((entry) => entry.isDirectory() && (entry.name.startsWith("chromium-") || entry.name.startsWith("chromium_headless_shell-")))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));

  const subpaths = candidateChromiumSubpaths();
  for (const dir of dirs) {
    for (const sub of subpaths) {
      const full = path.join(root, dir, sub);
      if (fs.existsSync(full)) {
        return full;
      }
    }
  }
  return null;
}

/**
 * Detect system-installed Edge or Chrome executables as fallback browsers.
 */
export function detectSystemBrowsers() {
  const platformPaths = SYSTEM_BROWSER_PATHS[process.platform] || SYSTEM_BROWSER_PATHS.linux;
  const detected = [];
  for (const [channel, paths] of Object.entries(platformPaths)) {
    const found = paths.find((candidate) => candidate && fs.existsSync(candidate));
    if (found) {
      detected.push({ channel, path: found });
    }
  }
  return detected;
}

/**
 * Return current browser availability for scraping and PDF export.
 */
export function getBrowserStatus() {
  const browsersPath = resolveBrowsersPath();
  const chromiumExecutable = findChromiumExecutable(browsersPath);
  const systemBrowsers = detectSystemBrowsers();
  const ready = Boolean(chromiumExecutable || systemBrowsers.length > 0);
  return {
    ready,
    bundled: BROWSERS_BUNDLED,
    browsersPath,
    chromiumExecutable,
    systemBrowsers,
    recommendedAction: ready ? "ready" : "install_chromium",
  };
}

let activeInstallPromise = null;

/**
 * Install Playwright Chromium into the active browsers directory.
 * Uses a single-flight lock to avoid concurrent downloads.
 */
export function installChromium({ onLog = () => {}, extraArgs = [] } = {}) {
  if (activeInstallPromise) {
    return activeInstallPromise;
  }

  activeInstallPromise = new Promise((resolve, reject) => {
    const cliCandidates = [
      path.join(REPO_ROOT, "node_modules", "playwright", "cli.js"),
      path.join(REPO_ROOT, "node_modules", "playwright-core", "cli.js"),
    ];
    const cliPath = cliCandidates.find((p) => fs.existsSync(p));
    if (!cliPath) {
      activeInstallPromise = null;
      reject(new Error("Playwright CLI was not found in node_modules."));
      return;
    }

    const targetDir = resolveBrowsersPath();
    fs.mkdirSync(targetDir, { recursive: true });

    const env = {
      ...process.env,
      PLAYWRIGHT_BROWSERS_PATH: targetDir,
      ELECTRON_RUN_AS_NODE: "1",
    };

    const child = spawn(process.execPath, [cliPath, "install", "chromium", ...extraArgs], {
      cwd: REPO_ROOT,
      env,
      windowsHide: true,
    });

    const output = [];
    const handleChunk = (chunk) => {
      const lines = String(chunk).split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) {
          output.push(trimmed);
          onLog(trimmed);
        }
      }
    };

    child.stdout?.on("data", handleChunk);
    child.stderr?.on("data", handleChunk);

    child.on("error", (err) => {
      activeInstallPromise = null;
      reject(err);
    });

    child.on("close", (code) => {
      activeInstallPromise = null;
      const status = getBrowserStatus();
      if (code === 0 && status.chromiumExecutable) {
        resolve({ ok: true, status, logs: output });
      } else {
        reject(new Error(`Chromium installation failed (exit ${code}). ${output.slice(-3).join(" | ")}`));
      }
    });
  });

  return activeInstallPromise;
}
