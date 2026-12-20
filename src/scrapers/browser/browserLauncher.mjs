import "../../browserEnv.mjs";
import fs from "fs";
import { chromium } from "playwright-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import UserAgent from "user-agents";
import { findChromiumExecutable, getBrowserStatus, resolveBrowsersPath } from "./browserProvisioner.mjs";

chromium.use(StealthPlugin());

export function shouldDisableBrowserSandbox() {
  return (
    process.env.DISABLE_BROWSER_SANDBOX === "1" ||
    process.env.CI === "true" ||
    process.env.CODESPACES === "true" ||
    fs.existsSync("/.dockerenv")
  );
}

export function buildLaunchPlan({ headless = true } = {}) {
  const sandboxArgs = shouldDisableBrowserSandbox()
    ? ["--no-sandbox", "--disable-setuid-sandbox"]
    : [];
  const baseArgs = [
    ...sandboxArgs,
    "--disable-blink-features=AutomationControlled",
  ];
  const attempts = [];
  const explicitChromium = findChromiumExecutable(resolveBrowsersPath());
  if (explicitChromium) {
    attempts.push({
      label: `Playwright Chromium (${explicitChromium})`,
      options: { executablePath: explicitChromium, headless, args: baseArgs },
    });
  }
  attempts.push({ label: "Playwright Chromium", options: { headless, args: baseArgs } });
  attempts.push({ label: "Microsoft Edge", options: { channel: "msedge", headless, args: baseArgs } });
  attempts.push({ label: "Google Chrome", options: { channel: "chrome", headless, args: baseArgs } });
  return attempts;
}

export async function createStealthBrowser({ headless = true } = {}) {
  const attempts = buildLaunchPlan({ headless });

  const errors = [];
  for (const attempt of attempts) {
    try {
      const browser = await chromium.launch(attempt.options);
      return { browser };
    } catch (error) {
      errors.push(`${attempt.label}: ${error.message}`);
    }
  }

  const status = getBrowserStatus();
  throw new Error(
    `Unable to launch Chromium, Microsoft Edge, or Google Chrome (checked ${status.browsersPath}). ` +
    `Download Chromium from Settings or run "npx playwright install chromium". Details: ${errors.join(" | ")}`
  );
}

export async function createStealthBrowserFromExisting(browser) {
  const ua = new UserAgent({ deviceCategory: "desktop" });
  const context = await browser.newContext({
    userAgent: ua.toString(),
    viewport: { width: 1366, height: 768 },
    locale: "en-IN",
    timezoneId: "Asia/Kolkata",
    extraHTTPHeaders: {
      "Accept-Language": "en-IN,en;q=0.9,hi;q=0.8",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    },
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    Object.defineProperty(navigator, "plugins", { get: () => [1, 2, 3] });
    window.chrome = { runtime: {} };
  });
  return { context };
}
