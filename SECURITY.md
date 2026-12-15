# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 4.x     | :white_check_mark: |
| < 4.0   | :x:                |

## Reporting a Vulnerability
Please do not open a public issue for security problems.
Use GitHub's **Security > Report a vulnerability** (Private Vulnerability Reporting) on this repository.
We acknowledge reports within 72 hours and aim to publish a fix or advisory within 14 days.

## Local Security Architecture

JobStrider is a **single-user, local-first** application. Both the CLI and the web/desktop bridge are built for one person on one machine.

- **Process Isolation**: Every child pipeline process (scan, evaluate, resume, ATS verify, interview prep) is spawned with an allow-listed environment via `sanitizeChildEnv` (`process-runner.mjs`), used inside `getIsolatedChildEnv()` in `frontend/server/zeroApi.js`. Session signing material, workspace encryption material and `DB_*` variables are stripped before the child starts.
- **Secrets & Credentials**: Bring Your Own Key (BYOK). API keys live in `.env`; never commit `.env` or `config.local.json` to version control. `.gitleaks.toml` and CI secret scanning back this up.
- **Untrusted job postings**: `src/security/postingGuard.mjs` strips zero-width characters, HTML comments, script tags and homoglyph scripts, and scores prompt-injection patterns. `scan-evaluate.mjs` quarantines (never sends to a model) any posting scoring >= 50.

### Authentication model (read this before exposing the bridge)

The Express bridge (`frontend/server/index.js`) is **not** a multi-user server:

| Aspect | Actual behaviour |
|---|---|
| Identity | Single local user. `POST /api/auth/local` issues one shared session token to allowed local origins. |
| Mutations (`POST`/`PATCH`/`DELETE`) | Require `Authorization: Bearer <token>`. |
| Reads (`GET`/`HEAD`) | **Intentionally unauthenticated** — they serve the local dashboard, which is on loopback. |
| Transport | HTTP on `127.0.0.1` by default. There is no TLS, no per-user isolation and no CSRF story because there is only one user. |
| File downloads | `/files/:folder/:filename` is confined to the workspace directory (realpath + prefix check) and requires no token. |

**Do not bind the bridge to a public interface or put it behind a reverse proxy without adding authentication.** The server logs a warning if `HOST` is not loopback, but the safest configuration is to leave it on `127.0.0.1`.

If you need multi-user hosting, that is a different product surface: it requires real accounts, per-user workspace isolation, per-request authorization, and rate limiting per identity.
