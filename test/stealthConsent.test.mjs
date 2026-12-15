import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";
process.env.DISABLE_SERVER_LISTEN = "1";
process.env.JOBSTRIDER_TEST_WORKSPACE = "test/tmp/stealth-consent-ws";

const { app } = await import("../frontend/server/index.js");

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer(app);
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

async function post(baseUrl, route, body) {
  const res = await fetch(baseUrl + route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, body: json };
}

test("default configuration is ATS-only", async () => {
  const srv = await startServer();
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const res = await fetch(`${baseUrl}/api/config`);
    const cfg = await res.json();
    const disabled = (cfg.disabled_sources || []).map((s) => String(s).toLowerCase());
    for (const stealth of ["wellfound", "naukri", "internshala", "reach_linkedin", "foundit", "indeed"]) {
      assert.ok(disabled.includes(stealth), `${stealth} should be disabled by default`);
    }
    // Official board APIs must stay enabled out of the box.
    for (const allowed of ["greenhouse", "lever", "ashby"]) {
      assert.ok(!disabled.includes(allowed), `${allowed} must not be disabled by default`);
    }
  } finally {
    srv.close();
  }
});

test("stealth sources are refused without per-run consent", async () => {
  const srv = await startServer();
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const res = await post(baseUrl, "/api/scan", { sources: ["naukri"], mode: "scan" });
    assert.equal(res.status, 428, "must be a precondition-required response");
    assert.equal(res.body?.code, "STEALTH_CONSENT_REQUIRED");
    assert.deepEqual(res.body?.sources, ["naukri"]);
    assert.match(res.body?.error || "", /terms of service/i);
  } finally {
    srv.close();
  }
});

test("every stealth source is gated, and the response lists them all", async () => {
  const srv = await startServer();
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const res = await post(baseUrl, "/api/scan", {
      sources: ["wellfound", "internshala", "foundit", "indeed", "reach_linkedin"],
      mode: "scan",
    });
    assert.equal(res.status, 428);
    assert.deepEqual(res.body?.sources.sort(), [
      "foundit",
      "indeed",
      "internshala",
      "reach_linkedin",
      "wellfound",
    ]);
  } finally {
    srv.close();
  }
});

test("an ATS-only request is not blocked by the consent gate", async () => {
  const srv = await startServer();
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // Empty source list cannot spawn a scan, but still exercises the gate.
    const res = await post(baseUrl, "/api/scan", { sources: [], mode: "scan" });
    assert.notEqual(res.body?.code, "STEALTH_CONSENT_REQUIRED");
  } finally {
    srv.close();
  }
});
