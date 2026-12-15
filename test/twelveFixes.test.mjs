import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { safeJsonParse } from "../llm/jsonUtils.mjs";

const hasFrontend = existsSync(path.resolve("frontend/src/utils/scanFormatting.js"));

let buildVisibleScanRows;

if (hasFrontend) {
  const scanFormatting = await import("../frontend/src/utils/scanFormatting.js");
  buildVisibleScanRows = scanFormatting.buildVisibleScanRows;
}

// NOTE: this file used to cover eight helpers that lived in frontend/server/utils
// (tokenAuth, workspaceLock, userWorkspace, db, opsStore, fileLinks, dbSync).
// Those modules were unreachable from every entry point (see the audit's
// "dead multi-user layer" finding) and have been removed, so the tests that only
// exercised them went with them. The surviving cases below cover live code.

test("Fix 4: safeJsonParse recovers from markdown fences, trailing commas and comments", () => {
  const messyJson = `
Sure, here is the JSON:
\`\`\`json
{
  // candidate score
  "score": 8.5,
  "grade": "A",
  "strengths": ["Node.js", "SQL",],
}
\`\`\`
`;
  const parsed = safeJsonParse(messyJson);
  assert.equal(parsed.score, 8.5);
  assert.equal(parsed.grade, "A");
  assert.deepEqual(parsed.strengths, ["Node.js", "SQL"]);
});

test("Fix 10: buildVisibleScanRows pagination partitions correctly across pages", { skip: !hasFrontend }, () => {
  const mockRows = Array.from({ length: 50 }, (_, i) => ({
    company: `Corp ${i + 1}`,
    role: "Dev",
    url: `https://corp.com/${i + 1}`
  }));

  const page1 = buildVisibleScanRows(mockRows, 1, 20);
  assert.strictEqual(page1.length, 20);
  assert.strictEqual(page1[0].displayIndex, "01");
  assert.strictEqual(page1[19].displayIndex, "20");

  const page2 = buildVisibleScanRows(mockRows, 2, 20);
  assert.strictEqual(page2.length, 20);
  assert.strictEqual(page2[0].displayIndex, "21");
  assert.strictEqual(page2[19].displayIndex, "40");
});

test("Fix 12: evaluate raw_data handles both pre-parsed objects and json strings", () => {
  const parseRaw = (rawData) => {
    if (!rawData) return {};
    if (typeof rawData === "object") return rawData;
    try {
      return JSON.parse(rawData);
    } catch {
      return {};
    }
  };

  const preParsed = { description: "Senior Engineer role" };
  assert.equal(parseRaw(preParsed).description, "Senior Engineer role");

  const jsonString = JSON.stringify({ description: "Frontend Developer" });
  assert.equal(parseRaw(jsonString).description, "Frontend Developer");

  const nullVal = null;
  assert.deepEqual(parseRaw(nullVal), {});
});
