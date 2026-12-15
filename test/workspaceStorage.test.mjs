import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const {
  initStorage,
  closeStorage,
  listApplications,
  replaceAllApplications,
  countApplications,
  listScanResults,
  replaceAllScanResults,
  countScanResults,
  importFromJsonIfEmpty,
  exportJsonSnapshots,
  clearAll,
} = await import("../frontend/server/storage.mjs");

function freshWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobstrider-storage-"));
  const dbFile = path.join(dir, "job-ops.db");
  const appsJson = path.join(dir, "applications.json");
  const scanJson = path.join(dir, "scan-results.json");
  initStorage({ dbfile: dbFile, appsJson, scanJson });
  return { dir, dbFile, appsJson, scanJson };
}

function app(id, overrides = {}) {
  return {
    id,
    company: "Razorpay",
    role: "Backend Engineer",
    location: "Bengaluru",
    score: 8.2,
    grade: "A",
    status: "evaluated",
    url: `https://example.com/${id}`,
    timestamp: "2026-01-01T00:00:00.000Z",
    strengths: ["Node.js"],
    ...overrides,
  };
}

function scan(url, overrides = {}) {
  return {
    url,
    company: "Acme",
    role: "SWE",
    location: "Remote",
    status: "new",
    source: "greenhouse",
    ...overrides,
  };
}

test("storage: empty database reads as an empty list", () => {
  freshWorkspace();
  assert.deepEqual(listApplications(), []);
  assert.deepEqual(listScanResults(), []);
  assert.equal(countApplications(), 0);
  closeStorage();
});

test("storage: applications round-trip with extra fields preserved", () => {
  freshWorkspace();
  replaceAllApplications([app("a1"), app("a2", { grade: "B", score: 7.1 })]);

  assert.equal(countApplications(), 2);
  const rows = listApplications();
  assert.equal(rows.length, 2);
  const first = rows.find((r) => r.id === "a1");
  assert.equal(first.company, "Razorpay");
  assert.equal(first.grade, "A");
  assert.deepEqual(first.strengths, ["Node.js"], "raw_data fields must survive");
  closeStorage();
});

test("storage: replacing with a shorter list deletes the missing rows", () => {
  freshWorkspace();
  replaceAllApplications([app("a1"), app("a2"), app("a3")]);
  replaceAllApplications([app("a1")]);

  assert.equal(countApplications(), 1);
  assert.equal(listApplications()[0].id, "a1");
  closeStorage();
});

test("storage: scan results key on url and reconcile too", () => {
  freshWorkspace();
  replaceAllScanResults([scan("https://x/1"), scan("https://x/2")]);
  assert.equal(countScanResults(), 2);

  replaceAllScanResults([scan("https://x/2", { status: "evaluated", grade: "B" })]);
  assert.equal(countScanResults(), 1);
  assert.equal(listScanResults()[0].status, "evaluated");
  closeStorage();
});

test("storage: rows without a key are skipped instead of crashing", () => {
  freshWorkspace();
  replaceAllApplications([app("a1"), {}, null, { company: "no id" }]);
  assert.equal(countApplications(), 1);
  replaceAllScanResults([scan("https://x/1"), {}, null]);
  assert.equal(countScanResults(), 1);
  closeStorage();
});

test("storage: mutations never write JSON (export only)", () => {
  const ws = freshWorkspace();
  replaceAllApplications([app("a1")]);
  replaceAllScanResults([scan("https://x/1")]);

  assert.equal(fs.existsSync(ws.appsJson), false, "applications.json must not appear on mutation");
  assert.equal(fs.existsSync(ws.scanJson), false, "scan-results.json must not appear on mutation");

  const result = exportJsonSnapshots();
  assert.equal(result.applications, 1);
  assert.equal(result.scan_results, 1);

  const apps = JSON.parse(fs.readFileSync(ws.appsJson, "utf8"));
  assert.equal(apps.length, 1);
  assert.equal(apps[0].id, "a1");

  const scans = JSON.parse(fs.readFileSync(ws.scanJson, "utf8"));
  assert.equal(scans.length, 1);
  assert.equal(scans[0].url, "https://x/1");
  closeStorage();
});

test("storage: legacy JSON is imported exactly once", () => {
  const ws = freshWorkspace();
  closeStorage();

  fs.writeFileSync(ws.appsJson, JSON.stringify([app("legacy-1"), app("legacy-2")]), "utf8");
  fs.writeFileSync(ws.scanJson, JSON.stringify([scan("https://x/legacy")]), "utf8");

  initStorage({ dbfile: ws.dbFile, appsJson: ws.appsJson, scanJson: ws.scanJson });
  const imported = importFromJsonIfEmpty();
  assert.equal(imported.applications, 2);
  assert.equal(imported.scan_results, 1);
  assert.equal(countApplications(), 2);

  // Second call must not re-import or duplicate anything.
  const again = importFromJsonIfEmpty();
  assert.equal(again.applications, 0);
  assert.equal(countApplications(), 2);
  closeStorage();
});

test("storage: import never overwrites data already in the database", () => {
  const ws = freshWorkspace();
  replaceAllApplications([app("db-row")]);
  fs.writeFileSync(ws.appsJson, JSON.stringify([app("json-row")]), "utf8");

  const imported = importFromJsonIfEmpty();
  assert.equal(imported.applications, 0);
  const ids = listApplications().map((r) => r.id);
  assert.deepEqual(ids, ["db-row"]);
  closeStorage();
});

test("storage: clearAll empties both tables", () => {
  freshWorkspace();
  replaceAllApplications([app("a1")]);
  replaceAllScanResults([scan("https://x/1")]);
  clearAll();
  assert.equal(countApplications(), 0);
  assert.equal(countScanResults(), 0);
  closeStorage();
});

test("storage: data survives closing and reopening the handle", () => {
  const ws = freshWorkspace();
  replaceAllApplications([app("persisted")]);
  closeStorage();

  initStorage({ dbfile: ws.dbFile, appsJson: ws.appsJson, scanJson: ws.scanJson });
  assert.equal(countApplications(), 1);
  assert.equal(listApplications()[0].id, "persisted");
  closeStorage();
});
