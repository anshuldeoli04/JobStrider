import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.DISABLE_SERVER_LISTEN = "1";
process.env.JOBSTRIDER_TEST_WORKSPACE = "test/tmp/child-env-ws";

// Values that must never reach a child pipeline process.
process.env.SESSION_SECRET = "super-secret-session-signing-material-32+chars";
process.env.ENCRYPTION_KEY = "super-secret-workspace-encryption-material-32+chars";
process.env.ENCRYPTION_SALT = "salt-value-that-must-not-leak";
process.env.DB_PASSWORD = "postgres-password-that-must-not-leak";

const { getIsolatedChildEnv } = await import("../frontend/server/zeroApi.js");

const env = getIsolatedChildEnv();

test("child env: session signing material is not inherited", () => {
  assert.equal(env.SESSION_SECRET, undefined);
});

test("child env: workspace encryption material is not inherited", () => {
  assert.equal(env.ENCRYPTION_KEY, undefined);
  assert.equal(env.ENCRYPTION_SALT, undefined);
  assert.equal(env.API_KEY_ENCRYPTION_SECRET, undefined);
});

test("child env: database credentials are not inherited", () => {
  assert.equal(env.DB_PASSWORD, undefined);
  for (const key of Object.keys(env)) {
    assert.ok(!/^DB_/i.test(key), `unexpected DB_* var leaked: ${key}`);
    assert.ok(!/^DATABASE_/i.test(key), `unexpected DATABASE_* var leaked: ${key}`);
  }
});

test("child env: pipeline still gets everything it needs", () => {
  // Workspace wiring (children resolve their data/cv/output paths from these).
  assert.ok(env.JOBSTRIDER_TEST_WORKSPACE, "workspace root must be passed");
  assert.ok(env.JOBSTRIDER_DATA_DIR, "data dir must be passed");
  assert.ok(env.JOB_OPS_DATA_DIR, "legacy data dir alias must be passed");
  assert.ok(env.JOBSTRIDER_CV_FILE, "cv path must be passed");
  assert.ok(env.JOBSTRIDER_CONFIG_LOCAL_FILE, "config path must be passed");
  assert.ok(env.JOBSTRIDER_ENV_FILE, "env file path must be passed");
  assert.ok(env.JOBSTRIDER_OUTPUT_DIR, "output dir must be passed");
  assert.ok(env.JOBSTRIDER_REPORTS_DIR, "reports dir must be passed");

  // Runtime flags.
  assert.equal(env.JOBSTRIDER_ISOLATED, "1");
  assert.equal(env.CI, "1");
  assert.equal(env.FORCE_COLOR, "0");
});

test("child env: process spawning still works (PATH / SystemRoot survive)", () => {
  assert.ok(env.PATH || env.Path, "PATH must survive sanitization");
  if (process.platform === "win32") {
    assert.ok(env.SystemRoot || env.SYSTEMROOT, "SystemRoot must survive on Windows");
  }
});

test("child env: caller overrides still win", () => {
  const withOverride = getIsolatedChildEnv({ GEMINI_MODEL: "custom-model-x" });
  assert.equal(withOverride.GEMINI_MODEL, "custom-model-x");
});
