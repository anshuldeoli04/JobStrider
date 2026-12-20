import { BaseScraper } from "../base.mjs";
import { pushIfExperienceFit } from "../../services/jobFilterService.mjs";
import { HEALTH } from "../../../health.mjs";
import { createStealthBrowserFromExisting } from "./browserLauncher.mjs";
import logger from "../../../logger.mjs";

export class WellfoundScraper extends BaseScraper {
  constructor() {
    super("Wellfound");
  }

  async scan(browser, keywords, experienceProfile, config) {
    const results = [];
    let totalRaw = 0;
    logger.info(`\nWellfound (startups, stealth)...`);
    let context;
    try {
      ({ context } = await createStealthBrowserFromExisting(browser));
      const page = await context.newPage();
      page.setDefaultTimeout(30000);
      await page.route("**/*.{png,jpg,jpeg,gif,svg,woff,woff2}", (r) => r.abort());

      for (const kw of keywords) {
        try {
          const sanitizedKw = kw.replace(/\//g, " ").replace(/\s+/g, " ").trim();
          const url = `https://wellfound.com/jobs?q=${encodeURIComponent(sanitizedKw)}&l=India&remote=true`;
          logger.info(`   "${sanitizedKw}"...`);
          await page.goto(url, { waitUntil: "domcontentloaded", timeout: 35000 });
          await page.waitForLoadState("domcontentloaded");
          await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {});
          await page.waitForSelector(
            '[data-test="StartupResult"], .styles_result__r7Tcf, [data-testid="startup-result"], a[href*="/jobs/"]',
            { timeout: 12000 }
          ).catch(() => {});
          await this.randomDelay(2500, 5000);

          const title = await page.title();
          const pageText = (await page.locator("body").innerText({ timeout: 5000 }).catch(() => "")).toLowerCase();
          if ((pageText.includes("sign in") && pageText.includes("continue")) || pageText.includes("just a moment") || title.toLowerCase().includes("attention required")) {
            logger.warn(`   login wall or challenge likely active - title: ${title.slice(0, 80)}`);
            results.blocked = true;
          }

          const jobs = await page.evaluate(() => {
            const results = [];
            let selector = null;

            // 1. Primary: parse structured Apollo state from Next.js __NEXT_DATA__
            try {
              const nextDataText = document.querySelector("#__NEXT_DATA__")?.textContent;
              if (nextDataText) {
                const parsed = JSON.parse(nextDataText);
                const apollo = parsed?.props?.pageProps?.apolloState?.data || parsed?.props?.pageProps?.__APOLLO_STATE__ || {};
                const entries = Object.entries(apollo);
                for (const [key, item] of entries) {
                  if (!key.startsWith("JobListing:") || !item || typeof item !== "object") continue;
                  const startupRef = item.startup?.__ref;
                  const startup = startupRef ? apollo[startupRef] : null;
                  const company = startup?.name?.trim();
                  const role = item.title?.trim();
                  if (!company || !role) continue;
                  const locList = Array.isArray(item.locationNames) ? item.locationNames.filter(Boolean) : [];
                  if (item.remote && !locList.some((l) => /remote/i.test(l))) {
                    locList.unshift("Remote");
                  }
                  const slugPart = item.slug ? `${item.id}-${item.slug}` : item.id;
                  const href = slugPart ? `https://wellfound.com/jobs/${slugPart}` : null;
                  results.push({
                    company,
                    role,
                    location: locList.join(", "),
                    href,
                    salary: item.compensation || undefined,
                  });
                }
                if (results.length) selector = "__NEXT_DATA__:JobListing";
              }
            } catch {}

            // 2. Fallback: parse rendered job cards via job detail links (/jobs/<id>-...)
            if (!results.length) {
              const seenHrefs = new Set();
              document.querySelectorAll('a[href*="/jobs/"]').forEach((link) => {
                const href = link.href || "";
                if (!/\/jobs\/\d+-/.test(href) || seenHrefs.has(href)) return;
                seenHrefs.add(href);
                const role = link.textContent?.replace(/\s+/g, " ").trim();
                if (!role || role.length >= 140) return;
                const card = link.closest("article, section, li, div")?.parentElement || link.closest("article, section, li, div");
                const lines = (card?.innerText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
                const metaLine = lines.find((l) => l !== role && l.includes("•")) || lines.find((l) => l !== role) || "";
                const parts = metaLine.split("•").map((p) => p.trim()).filter(Boolean);
                const company =
                  card?.querySelector('[data-test="startup-name"], [data-testid*="company"], h2, h3')?.textContent?.trim() ||
                  parts[0] ||
                  "";
                const locPart = parts.find((p, idx) => idx > 0 && !/^\$|^₹|equity|today|ago/i.test(p)) || "";
                const salaryPart = parts.find((p) => /₹|\$/.test(p)) || undefined;
                if (company) {
                  results.push({
                    company,
                    role,
                    location: locPart || (/remote/i.test(metaLine) ? "Remote" : ""),
                    href,
                    salary: salaryPart,
                  });
                }
              });
              if (results.length) selector = 'a[href*="/jobs/<id>"]';
            }

            // 3. Fallback: JSON-LD JobPosting
            if (!results.length) {
              document.querySelectorAll('script[type="application/ld+json"]').forEach((script) => {
                try {
                  const parsed = JSON.parse(script.textContent || "{}");
                  const items = Array.isArray(parsed) ? parsed : [parsed, ...(parsed["@graph"] || [])];
                  items.filter((item) => item["@type"] === "JobPosting").forEach((item) => {
                    results.push({
                      company: item.hiringOrganization?.name,
                      role: item.title,
                      location: item.jobLocation?.address?.addressLocality || item.applicantLocationRequirements?.name,
                      href: item.url,
                      salary: item.baseSalary?.value?.value || item.baseSalary?.value?.minValue,
                    });
                  });
                } catch {}
              });
              if (results.length) selector = "ld+json";
            }

            return { results, selector };
          });

          totalRaw += jobs.results.length;

          jobs.results.forEach((job) => {
            if (!job.company || job.company.toLowerCase() === "startup" || !job.role) return;
            pushIfExperienceFit(results, {
              source: "wellfound",
              company: job.company,
              role: job.role,
              location: job.location || null,
              url: job.href,
              salary: job.salary,
              scanned_at: new Date().toISOString(),
              status: "new",
            }, experienceProfile, config);
          });

          if (!jobs.results.length) {
            logger.warn(`Wellfound returned 0 jobs - selector changed, JS delayed, anti-bot, or login wall. title="${title.slice(0, 80)}" url=${page.url()}`);
          }
          logger.info(`   ${jobs.results.length} found${jobs.selector ? ` via ${jobs.selector}` : ""}`);
          await this.randomDelay(4000, 7000);
        } catch (error) {
          logger.warn(`   error (${error.message.slice(0, 80)})`);
        }
      }
      await context.close();
    } catch (e) {
      logger.error(`   Wellfound error: ${e.message.slice(0, 60)}`);
      if (context) await context.close().catch(() => {});
      results.failed = true;
    }
    if (results.length > 0) {
      results.healthStatus = HEALTH.HEALTHY;
    } else if (results.blocked) {
      results.healthStatus = HEALTH.BLOCKED;
    } else if (results.failed) {
      results.healthStatus = HEALTH.ERROR;
    } else if (totalRaw > 0) {
      results.healthStatus = HEALTH.DEGRADED;
    } else {
      results.healthStatus = HEALTH.EMPTY;
    }
    results.rawCount = totalRaw;
    return results;
  }
}
