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
    // Track sockets so shutdown is deterministic: fetch() keeps connections alive
    // and Server.close() alone waits for them forever, which hangs the test runner.
    const sockets = new Set();
    srv.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    srv.__sockets = sockets;
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

async function stopServer(srv) {
  if (!srv) return;
  // Node >= 18.2: drop idle keep-alive sockets.
  try { srv.closeIdleConnections?.(); } catch { /* older node */ }
  try { srv.closeAllConnections?.(); } catch { /* older node */ }
  for (const socket of srv.__sockets || []) {
    try { socket.destroy(); } catch { /* already gone */ }
  }
  await new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      srv.close(done);
    } catch {
      done();
    }
    // Never let a stuck handle block the suite.
    setTimeout(done, 1000).unref?.();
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
    await stopServer(srv);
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
    await stopServer(srv);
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
    await stopServer(srv);
  }
});

test("the consent gate does not fire for non-stealth input", async () => {
  const srv = await startServer();
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // Deliberately an unknown board: it exercises the source validation path and
    // returns 400 without ever spawning a scanner child process. Posting a valid
    // ATS source here would start a real scan and keep the child (and the test
    // runner) alive, which is exactly the hang this file used to cause.
    const res = await post(baseUrl, "/api/scan", { sources: ["not-a-real-board"], mode: "scan" });
    assert.equal(res.status, 400);
    assert.notEqual(res.body?.code, "STEALTH_CONSENT_REQUIRED");
  } finally {
    await stopServer(srv);
  }
});

test("stealth source names are matched case-insensitively", async () => {
  const srv = await startServer();
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const res = await post(baseUrl, "/api/scan", { sources: ["NAUKRI", "Wellfound"], mode: "scan" });
    assert.equal(res.status, 428);
    assert.deepEqual(res.body?.sources.sort(), ["naukri", "wellfound"]);
  } finally {
    await stopServer(srv);
  }
});
