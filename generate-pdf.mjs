#!/usr/bin/env node
/**
 * PDF generator for JobStrider resume builder.
 * Uses the project's Playwright dependency so Windows users do not need
 * Python WeasyPrint/native GTK libraries just to export a resume PDF.
 */

import "./src/browserEnv.mjs";
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { chromium } from "playwright";
import { findChromiumExecutable, getBrowserStatus, resolveBrowsersPath } from "./src/scrapers/browser/browserProvisioner.mjs";

export function buildPdfLaunchPlan(sandboxArgs = []) {
  const args = ["--headless=new", ...sandboxArgs];
  const attempts = [];
  const explicitChromium = findChromiumExecutable(resolveBrowsersPath());
  if (explicitChromium) {
    attempts.push({
      label: `Playwright Chromium (${explicitChromium})`,
      options: { executablePath: explicitChromium, headless: true, args },
    });
  }
  attempts.push({ label: "Playwright Chromium", options: { headless: true, args } });
  attempts.push({ label: "Microsoft Edge", options: { channel: "msedge", headless: true, args } });
  attempts.push({ label: "Google Chrome", options: { channel: "chrome", headless: true, args } });
  return attempts;
}

async function launchBrowserWithFallback(sandboxArgs) {
  const attempts = buildPdfLaunchPlan(sandboxArgs);

  const errors = [];
  for (const attempt of attempts) {
    try {
      return await chromium.launch(attempt.options);
    } catch (error) {
      errors.push(`${attempt.label}: ${error.message}`);
    }
  }

  const status = getBrowserStatus();
  throw new Error(
    `Unable to launch Chromium, Microsoft Edge, or Google Chrome for PDF generation (checked ${status.browsersPath}). ` +
    `Download Chromium from Settings or run "npx playwright install chromium". Details: ${errors.join(" | ")}`
  );
}

async function main() {
  const [, , htmlFileArg, pdfFileArg] = process.argv;

  if (!htmlFileArg || !pdfFileArg) {
    throw new Error("Usage: node generate-pdf.mjs input.html output.pdf");
  }

  const htmlFile = path.resolve(htmlFileArg);
  const pdfFile = path.resolve(pdfFileArg);

  if (!fs.existsSync(htmlFile)) {
    throw new Error(`HTML file not found: ${htmlFile}`);
  }

  fs.mkdirSync(path.dirname(pdfFile), { recursive: true });

  const sandboxArgs = (
    process.env.DISABLE_BROWSER_SANDBOX === "1" ||
    process.env.CI === "true" ||
    process.env.CODESPACES === "true" ||
    fs.existsSync("/.dockerenv")
  ) ? ["--no-sandbox", "--disable-setuid-sandbox"] : [];

  const browser = await launchBrowserWithFallback(sandboxArgs);
  try {
    const page = await browser.newPage({ viewport: { width: 1240, height: 1754 } });
    await page.goto(pathToFileURL(htmlFile).href, { waitUntil: "load" });
    await page.emulateMedia({ media: "print" });
    await page.pdf({
      path: pdfFile,
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      margin: { top: "0", right: "0", bottom: "0", left: "0" },
    });
  } finally {
    await browser.close();
  }

  const stats = fs.statSync(pdfFile);
  if (stats.size < 1000) {
    throw new Error(`PDF generated but looks empty: ${pdfFile}`);
  }

  console.log(`SUCCESS: ${pdfFile}`);
}

export { main };

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  main().catch((error) => {
    console.error(`ERROR: ${error.message}`);
    process.exit(1);
  });
}
