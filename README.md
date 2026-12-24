<div align="center">

<img src="./assets/readme/hero.svg" alt="JobStrider — Your job hunt, automated. Local-first. Zero cloud leak." width="100%" />

<br />

[![Version: 4.1.4](https://img.shields.io/badge/version-v4.1.4-6366f1.svg)](https://github.com/anshuldeoli04/JobStrider/releases/latest)
[![CI](https://github.com/anshuldeoli04/JobStrider/actions/workflows/ci.yml/badge.svg)](https://github.com/anshuldeoli04/JobStrider/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org)
[![Platform: Windows x64](https://img.shields.io/badge/platform-Windows%20x64-0ea5e9.svg)](https://github.com/anshuldeoli04/JobStrider/releases/latest/download/JobStrider-4.1.4-x64.exe)
[![Website](https://img.shields.io/badge/website-live-success.svg)](https://anshuldeoli04.github.io/JobStrider/)

<p>
  <strong>Autonomous, local-first AI job pipeline and control room for scanning, scoring, and tailoring ATS resumes at zero operating cost.</strong>
</p>

<p>
  <a href="#-quick-start">Quick Start</a> •
  <a href="#-pipeline-overview">Pipeline</a> •
  <a href="#-why-jobstrider">Why JobStrider?</a> •
  <a href="#-key-features">Features</a> •
  <a href="#-supported-sources">Sources</a> •
  <a href="#-deep-dive-reference">Architecture &amp; CLI</a> •
  <a href="#-security--privacy">Security</a>
</p>

</div>

---

## ⚡ Pipeline Overview

<div align="center">
  <a href="https://anshuldeoli04.github.io/JobStrider/pipeline.html">
    <img src="./assets/readme/pipeline.webp" alt="JobStrider 5-Stage Pipeline — Discover, Pre-Filter, Posting Guard, AI Fit Score, Tailor ATS PDF, and Track &amp; Prep" width="100%" />
  </a>
  <p><sub>🔍 <a href="https://anshuldeoli04.github.io/JobStrider/pipeline.html"><strong>Open interactive pipeline diagram</strong></a> (live trace motion, light/dark theme, node inspection)</sub></p>
</div>

1. **Discover** — Harvests roles from public ATS APIs (`greenhouse`, `lever`, `ashby`), optional REST/Agent Reach channels, and opt-in stealth browser scrapers.
2. **Pre-Filter** — Deduplicates URLs, filters titles/experience/locations at zero token cost, and quarantines prompt-injection postings before any LLM call.
3. **AI Fit Score** — Evaluates candidate fit (`A+`–`F`), strengths, and skill gaps via your own Gemini (`gemini-2.5-flash`) &amp; Groq (`openai/gpt-oss-120b`) keys.
4. **Tailor ATS PDF** — Rewrites targeted summary/skills strictly grounded in `cv.md`, renders an A4 PDF via Playwright, and audits readability (0–100 ATS score).
5. **Track &amp; Prep** — Persists applications in local SQLite (WAL mode), generates STAR interview dossiers, and surfaces follow-up drafts in the Web Cockpit or CLI.

---

## 🆚 Why JobStrider?

| Capability | Paid Cloud Job Bots | JobStrider (Local-First) |
|---|---|---|
| **Operating Cost** | $29–$99/mo subscriptions | **$0/mo** — MIT open source with free-tier BYOK keys |
| **Data &amp; CV Privacy** | Resume &amp; history uploaded to vendor clouds | **100% Local** — SQLite WAL (`data/jobstrider.db`) &amp; local PDFs |
| **AI Model Control** | Opaque, locked-in prompts &amp; models | **BYOK Router** — Gemini 2.5 Flash + Groq `openai/gpt-oss-120b` |
| **Hallucination Guard** | Often invents skills or experience | **Fact Validator** — enforces strict grounding against `cv.md` |
| **Prompt-Injection Defense** | Rarely sanitized before LLM scoring | **Posting Guard** — strips hidden HTML/homoglyphs; quarantines risk `>= 50` |
| **ATS Output Verification** | Generic templates with no layout audit | **Binary ATS Verifier** — `pdf-parse` stream audit &amp; page-spill check |
| **How You Run It** | Web-only SaaS | **Windows `.exe` (v4.1.4)**, **Web Cockpit (`npm run ui`)**, or **CLI** |

---

## 🚀 Quick Start

### Option 1: Windows Desktop App (Zero Setup)

> **No Node.js or terminal required.** Download the standalone installer and launch the local control room immediately:
>
> 📥 **[Download JobStrider v4.1.4 (.exe)](https://github.com/anshuldeoli04/JobStrider/releases/latest/download/JobStrider-4.1.4-x64.exe)** *(Windows 10/11 x64)* • 🌐 **[Web Overview](https://anshuldeoli04.github.io/JobStrider/)**
>
> *Note: Because the open-source binary is unsigned, Windows SmartScreen may prompt on first launch — click **More info** → **Run anyway**.*

### Option 2: Web Cockpit &amp; CLI (3 Steps)

#### Step 1 — Install &amp; Run Guided Setup
```bash
npm install
npm run setup
node setup-check.mjs
```
<details>
<summary>Manual setup alternative (without wizard)</summary>

```bash
npm install
npx playwright install chromium
cp config.example.json config.local.json
cp env.example .env
cp cv.example.md cv.md
node setup-check.mjs
```

</details>

#### Step 2 — Add Your BYOK Key &amp; Master CV
1. Create a free API key in [Google AI Studio](https://aistudio.google.com/apikey) (and optionally [Groq Console](https://console.groq.com/) for fast pre-screening &amp; interview prep).
2. Add your key to `.env`:
   ```env
   GEMINI_API_KEY=your_actual_key_here
   # Optional: GROQ_API_KEY=your_groq_key_here
   ```
3. Copy [`cv.example.md`](./cv.example.md) to `cv.md` (if not created by the wizard) and populate it with your real experience, skills, and projects.

#### Step 3 — Launch Web Cockpit or Autonomous CLI
```bash
# Launch the React Web Cockpit (http://localhost:3000) + Express Bridge (:3001)
npm run ui

# Or run the full end-to-end autonomous pipeline in your terminal
node autoflow.mjs
```

---

## ✨ Key Features

- **Dual Control Room (Web + CLI + Desktop)**: Drive the pipeline from the Vite/React Web Cockpit (`npm run ui`), the Electron Windows app (`npm run desktop`), or `node autoflow.mjs` with two-stage human-in-the-loop checkpoints.
- **Multi-Source Discovery &amp; Health State Machine**: Queries official ATS APIs by default (`greenhouse`, `lever`, `ashby`), with opt-in REST/Agent Reach (`freehire`, `reach_linkedin`, `foundit`, `indeed`) and stealth Playwright scrapers. `sourceVerifier.mjs` logs 7 health states (`HEALTHY`, `DEGRADED`, `EMPTY`, `SELECTOR_BROKEN`, `BLOCKED`, `THROTTLED_TIMEOUT`, `ERROR`) to `data/health-log.jsonl`.
- **Zero-Cost Pre-Filter &amp; Adversarial Posting Guard**: Deduplicates canonical URLs (`jobIdentity.mjs`), applies title/experience/location filters (`jobFilterService.mjs`), and sanitizes JDs (`src/security/postingGuard.mjs`)—quarantining any posting with risk score `>= 50` before it ever touches an LLM.
- **BYOK Dual-Model AI Router (`llm/llmClient.mjs`)**: Routes `score_job`, `tailor_resume`, and `score_report` through Gemini `gemini-2.5-flash` (with automatic fallbacks) and `pre_screen_job`, `compress_jd`, and `interview_prep` through Groq `openai/gpt-oss-120b` (with automatic fallbacks), backed by quota tracking and circuit breakers.
- **CV-Grounded Tailoring &amp; Binary ATS Verifier**: `llm/factValidator.mjs` ensures every tailored claim originates in `cv.md`. `generate-pdf.mjs` renders print-ready A4 PDFs via Playwright, and `atsVerifier.mjs` scores binary PDF text readability (`0–100`) and detects page-2 overflow spills.
- **Interview Prep &amp; Outreach Tracker**: `interview-prep.mjs` builds role-specific STAR stories and skill-gap bridges under `reports/interview-prep/`, while `tracker.mjs` manages application statuses and drafts follow-ups for stale applications.

---

## 🔍 Supported Sources

| Source | Channel Type | Default State | Notes |
|---|---|---|---|
| **Greenhouse** | Public Boards API (`/v1/boards/<slug>/jobs`) | Active (Default) | Zero-browser fast REST |
| **Lever** | Public Postings API (`/v0/postings/<slug>`) | Active (Default) | Zero-browser fast REST |
| **Ashby** | Public Posting API (`/posting-api/job-board/<slug>`) | Active (Default) | Zero-browser fast REST |
| **FreeHire** | REST API (`src/scrapers/freehire.mjs`) | Opt-in (`--sources=freehire`) | Global remote SWE roles |
| **Agent Reach** | `agent-reach` CLI (`src/scrapers/agentReach.mjs`) | Opt-in (`reach_linkedin`, `foundit`, `indeed`) | Credential-free deep discovery |
| **Careers Pages** | Playwright Chromium + JSON-LD | Opt-in (`disabled_sources`) | Company career sites |
| **Internshala / Naukri / Wellfound** | Playwright Chromium + Stealth | Opt-in (`disabled_sources`) | Portal scrapers |

<details>
<summary>How to enable browser-based sources (<code>careers_page</code>, <code>naukri</code>, <code>internshala</code>, <code>wellfound</code>)</summary>

1. Install Playwright Chromium:
   ```bash
   npm run install:browsers
   ```
2. Remove the desired sources from `disabled_sources` in `config.local.json` (or `config.json`), or target them directly in a run:
   ```bash
   node scanner.mjs --sources=naukri,internshala
   ```

</details>

---

## 🏗️ System Architecture

<div align="center">
  <a href="https://anshuldeoli04.github.io/JobStrider/architecture.html">
    <img src="./assets/readme/architecture.webp" alt="JobStrider System Architecture — Local-first Electron/Express control plane, AutoFlow v4, Posting Guard, BYOK LLM Router, and SQLite WAL storage" width="100%" />
  </a>
  <p><sub>🔍 <a href="https://anshuldeoli04.github.io/JobStrider/architecture.html"><strong>Open interactive architecture diagram</strong></a> (live trace motion, light/dark theme, subsystem details)</sub></p>
</div>

---

## 📚 Deep-Dive Reference

<details>
<summary><strong>1. Full System Architecture (Mermaid Diagrams &amp; Subsystems)</strong></summary>

### End-to-End Pipeline Workflow

```mermaid
flowchart TD
    subgraph S1["1. Multi-Board Discovery"]
        CLI["💻 CLI or Web UI<br/><code>jobstrider</code> / Web Dashboard"] --> SCAN["🔍 Scanner Engine<br/><code>scanner.mjs</code>"]
        BOARDS[("🌐 Public Job Boards<br/>Greenhouse • Lever • Ashby • Careers Pages")] --> SCAN
    end

    subgraph S2["2. Smart Pre-Filtering & Pre-Ranking"]
        SCAN --> FILTER{"⚡ Fast Filter<br/>Title stoplist • Slug regex • Experience fit"}
        FILTER -- "Pass" --> RANK["📊 Batch Pre-Ranker<br/>Deterministic keyword & title scoring"]
        FILTER -- "Reject" --> DROP1["❌ Drop (Zero API Cost)"]
    end

    subgraph S3["3. AI Candidate Fit Evaluation"]
        RANK --> GEMINI["🤖 Gemini 2.5 Flash & Groq<br/>Fit Score • Grade A/B/C/D • Strengths & Gaps"]
        GEMINI -- "Daily Limit / 429" --> PAUSE["⏸️ Rate Limit / Cooldown<br/>Pauses or stops at daily quota limit"]
        GEMINI -- "Grade C/D/F" --> DROP2["💾 Save to Scan Cache (Skip Resume)"]
    end

    subgraph S4["4. Resume Tailoring"]
        GEMINI -- "Grade A/B Match" --> TAILOR["📝 Resume Tailor<br/><code>resume-builder.mjs</code><br/>Targeted summary • Skill alignment • CV-grounded"]
    end

    subgraph S5["5. PDF Generation & Application Tracking"]
        TAILOR --> PDF["📄 Playwright Engine<br/><code>generate-pdf.mjs</code><br/>Pixel-perfect ATS PDF"]
        PDF --> DATA[("🗄️ Local SQLite (WAL)<br/><code>data/jobstrider.db</code>")]
        DATA --> TRACKER["🎯 Interactive Tracker & Web UI<br/>Terminal & React Dashboard"]
    end

    classDef primary fill:#1e293b,stroke:#3b82f6,stroke-width:2px,color:#f8fafc;
    classDef ai fill:#1e1b4b,stroke:#8b5cf6,stroke-width:2px,color:#f8fafc;
    classDef success fill:#064e3b,stroke:#10b981,stroke-width:2px,color:#f8fafc;
    classDef drop fill:#3f1818,stroke:#ef4444,stroke-width:1px,color:#fca5a5;

    class CLI,SCAN,FILTER,RANK primary;
    class GEMINI,PAUSE ai;
    class TAILOR,PDF,DATA,TRACKER success;
    class DROP1,DROP2 drop;
```

### Five-Zone System Architecture

```mermaid
flowchart LR
    subgraph S1["🖥️ Client Presentation & CLI Cockpit"]
        USER["👤 Job Seeker / Dev"]
        COCKPIT["⚡ Web Cockpit<br/><code>frontend/src/App.jsx</code><br/>React + Vite SPA"]
        CLI["💻 AutoFlow CLI<br/><code>autoflow.mjs</code><br/>Interactive CLI Driver"]
    end

    subgraph S2["⚙️ Local Node.js Orchestrator & Harvester"]
        BRIDGE["🌉 Express Bridge<br/><code>frontend/server/zeroApi.js</code><br/>REST APIs & SSE Hub :3001"]
        RUNNER["⏱️ Process Runner<br/><code>process-runner.mjs</code><br/>Sanitized Subprocess Runner"]
        HEALTH["🩺 Source Health<br/><code>sourceVerifier.mjs</code><br/>Circuit Breaker State Machine"]
        ATS_SCAN["⚡ ATS API Scrapers<br/><code>src/scrapers/</code><br/>Greenhouse • Lever • Ashby • FreeHire"]
        STEALTH["🕵️ Stealth Scrapers<br/><code>src/scrapers/browser/browserLauncher.mjs</code><br/>Playwright Chromium + Stealth"]
        REACH["🌐 Deep Job Reader<br/><code>src/services/deepJobReader.mjs</code><br/>Agent Reach CLI Integration"]
    end

    subgraph EXT["🌐 External Platforms & APIs"]
        BOARDS[("🏛️ Public ATS Boards<br/>Greenhouse • Lever • Ashby")]
        PORTALS[("📑 Job Portals<br/>LinkedIn • Naukri • Internshala")]
        AI_CLOUD[("☁️ BYOK AI Cloud<br/>Gemini 2.5 Flash • Groq gpt-oss-120b")]
    end

    subgraph S3["🛡️ Zero-Cost Security & Pre-Filter Sandbox"]
        GUARD["🛡️ Adversarial Posting Guard<br/><code>postingGuard.mjs</code><br/>Strips injections, HTML & homoglyphs"]
        FILTER["⚡ Pre-Rank & Filter<br/><code>jobFilterService.mjs</code><br/>Stoplist • Experience • Location Fit"]
        IDENT["🔑 Job Identity<br/><code>jobIdentity.mjs</code><br/>Canonical URL & Dedup Hash"]
    end

    subgraph S4["🤖 AI Fit Evaluation & ATS Compilation"]
        LLM["🧠 LLM Provider Router<br/><code>llmClient.mjs</code><br/>BYOK Key Manager & Breakers"]
        VALIDATOR["🔍 Fact Validator<br/><code>factValidator.mjs</code><br/>Strict Grounding against cv.md"]
        TAILOR["📝 Resume Tailor<br/><code>resume-builder.mjs</code><br/>Tailors summary, skills & projects"]
        PDF["📄 Playwright PDF<br/><code>generate-pdf.mjs</code><br/>Pixel-perfect ATS A4 printer"]
        VERIFIER["✅ Binary ATS Verifier<br/><code>atsVerifier.mjs</code><br/>0-100 ATS Score • Spill Audit"]
    end

    subgraph S5["💾 Local-First Storage & Artifact Repository"]
        SQLITE[("🗄️ SQLite Engine<br/><code>src/storage/db.mjs</code><br/>WAL Mode • Indexed Queries")]
        ATOMIC[("📁 Export Snapshots<br/><code>src/utils/fileLock.mjs</code><br/>applications.json • scan-results.json")]
        REPOS[("📦 Output Artifacts<br/><code>output/resumes/</code><br/><code>reports/interview-prep/</code>")]
    end

    USER -->|"Browser UI"| COCKPIT
    USER -->|"Terminal Exec"| CLI
    COCKPIT -->|"REST & SSE"| BRIDGE
    CLI -->|"Exec Pipeline"| RUNNER
    BRIDGE -->|"Spawn Subproc"| RUNNER

    HEALTH -.->|"Circuit State"| ATS_SCAN
    ATS_SCAN <-->|"REST APIs"| BOARDS
    RUNNER --> ATS_SCAN
    RUNNER --> STEALTH
    RUNNER --> REACH
    REACH <-->|"Reach Scrape"| PORTALS
    STEALTH <-->|"Playwright Scrape"| PORTALS

    ATS_SCAN -->|"Discovered Jobs"| FILTER
    STEALTH -->|"Browser Jobs"| FILTER
    REACH -->|"Parsed Jobs"| FILTER
    FILTER -->|"Deduplicate"| IDENT
    FILTER -->|"Pass Filter"| GUARD

    GUARD -->|"Sanitized JDs"| LLM
    LLM <-->|"BYOK Prompts"| AI_CLOUD
    LLM -->|"Fit Score & Gaps"| VALIDATOR

    VALIDATOR -->|"Grade A/B Matches"| TAILOR
    TAILOR -->|"HTML Template"| PDF
    PDF -->|"Compiled PDF"| VERIFIER

    TAILOR -->|"Save Application"| SQLITE
    VERIFIER -->|"Export JSON"| ATOMIC
    VERIFIER -->|"Write PDF & Dossier"| REPOS

    classDef client fill:#0f172a,stroke:#38bdf8,stroke-width:1.5px,color:#f8fafc;
    classDef runtime fill:#1e293b,stroke:#818cf8,stroke-width:1.5px,color:#f8fafc;
    classDef security fill:#2e1065,stroke:#c084fc,stroke-width:1.5px,color:#f8fafc;
    classDef ai fill:#052e16,stroke:#34d399,stroke-width:1.5px,color:#f8fafc;
    classDef storage fill:#1c1917,stroke:#fb923c,stroke-width:1.5px,color:#f8fafc;
    classDef external fill:#18181b,stroke:#a1a1aa,stroke-dasharray:3 3,color:#e4e4e7;

    class USER,COCKPIT,CLI client;
    class BRIDGE,RUNNER,HEALTH,ATS_SCAN,STEALTH,REACH runtime;
    class GUARD,FILTER,IDENT security;
    class LLM,VALIDATOR,TAILOR,PDF,VERIFIER ai;
    class SQLITE,ATOMIC,REPOS storage;
    class BOARDS,PORTALS,AI_CLOUD external;
```

</details>

<details>
<summary><strong>2. CLI Commands, Flags &amp; npm Scripts Reference</strong></summary>

### npm Scripts (`package.json`)

| Script | Command | Purpose |
|---|---|---|
| `npm run ui` / `npm start` | `node scripts/start-ui.mjs` | Launch Express bridge (`:3001`) + Vite cockpit (`:3000`) |
| `npm run ui:build` | `npm --prefix frontend run build` | Build production React bundle |
| `npm run desktop` | `electron desktop/main.mjs` | Launch Electron desktop app locally |
| `npm run desktop:build` | `npm run ui:build && electron-builder --win` | Package Windows x64 `.exe` installer |
| `npm run setup` | `node setup-wizard.mjs` | Interactive onboarding wizard |
| `npm run setup-check` | `node setup-check.mjs` | Verify Node, keys, config, and Chromium |
| `npm run install:browsers` | `npx playwright install chromium` | Install Playwright Chromium |
| `npm run autoflow` | `node autoflow.mjs` | Run full end-to-end pipeline |
| `npm run scanner` | `node scanner.mjs` | Scan job boards |
| `npm run scan-eval` | `node scan-evaluate.mjs` | Batch evaluate scanned jobs |
| `npm run retry-errors` | `node scan-evaluate.mjs --retry-errors --mode=all` | Re-evaluate errored jobs |
| `npm run evaluate` | `node evaluate.mjs` | Evaluate a single JD or URL |
| `npm run resume` | `node resume-builder.mjs` | Generate tailored ATS PDF resume |
| `npm run interview` | `node interview-prep.mjs` | Generate interview prep dossier |
| `npm run tracker` | `node tracker.mjs` | Launch terminal application tracker |
| `npm test` / `npm run smoke` | `node test/runner.mjs` / `node test/smoke.test.mjs` | Run test suite or smoke check |

### CLI Flags

- **`autoflow.mjs`** (`jobstrider` / `job-ops`):
  `--sources=<list>`, `--keywords=<list>`, `--limit=<number>` (default `12`), `--tailor-top=<number>` (default `3`), `--strong-grades=<list>` (default `A,B`), `--auto-tailor`, `--yes` / `-y`, `--skip-scan`, `--non-interactive`, `--help` / `-h`
  *Exit codes:* `0` success, `1` error, `2` daily quota limit / aborted.
- **`scanner.mjs`**:
  `--sources=a,b` (or `--source=`), `--keywords=a,b` (or `--keyword=`), `--companies=<path>`, `--experience-years=<n>`, `--verify-sources`, `--non-interactive`, `--headless[=false]` (default `true`), `--show-filtered`, `--skip-evaluate-prompt`, `--help` / `-h`
- **`scan-evaluate.mjs`**:
  `--mode=auto|all|retry-errors`, `--limit=<n>`, `--offset=<n>`, `--retry-errors`, `--non-interactive`, `--verbose`
- **`evaluate.mjs`**:
  `--url=<url>`, `--jd-file=<path>`, `--json`, `--non-interactive`
- **`resume-builder.mjs`**:
  `--job-id=<id>`, `--jd-file=<path>`, `--non-interactive` (`--job-id` or `--jd-file` required in non-interactive mode)
- **`interview-prep.mjs`**:
  `--job-id=<id>`, `--latest`, `--json`, `--non-interactive`
- **`tracker.mjs`**:
  `--list`, `--help` / `-h`

</details>

<details>
<summary><strong>3. Repository Structure</strong></summary>

```text
jobstrider/
├── autoflow.mjs              # End-to-end CLI pipeline orchestrator
├── scanner.mjs               # Multi-board job discovery runner
├── scan-evaluate.mjs         # Batch JD sanitization & AI fit evaluator
├── evaluate.mjs              # Single JD / URL deep fit evaluator
├── resume-builder.mjs        # CV-grounded HTML & PDF resume tailor
├── generate-pdf.mjs          # Playwright A4 PDF compiler + ATS verifier hook
├── interview-prep.mjs        # Role-specific STAR & technical prep generator
├── tracker.mjs               # Interactive terminal application tracker
├── process-runner.mjs        # Sanitized subprocess runner (sanitizeChildEnv)
├── jobIdentity.mjs           # Canonical URL & content hash deduplication
├── setup-wizard.mjs          # Guided first-run setup CLI
├── setup-check.mjs           # Environment & dependency diagnostics
├── desktop/                  # Electron main process & desktop packaging
├── frontend/                 # React + Vite Web Cockpit & Express bridge (:3001)
├── llm/                      # BYOK Gemini/Groq client, prompt router & factValidator
├── src/
│   ├── config/               # Runtime config loaders & schema defaults
│   ├── scrapers/             # Greenhouse, Lever, Ashby, FreeHire, Agent Reach, sourceVerifier & browser/
│   ├── security/             # postingGuard.mjs (injection, HTML & homoglyph sanitizer)
│   ├── services/             # Job filtering, experience, deepJobReader & atsVerifier
│   ├── storage/              # SQLite WAL engine (db.mjs)
│   └── utils/                # File locks & shared helpers
├── templates/                # ATS resume HTML/CSS templates
├── test/                     # Automated unit & smoke tests
├── bench/                    # Evaluation benchmark harness
├── assets/readme/            # Original SVG visuals for README
├── docs/                     # GitHub Pages site + interactive architecture.html & pipeline.html
├── data/                     # Local SQLite DB (jobstrider.db), health logs & exports
├── output/                   # Rendered tailored PDFs & HTML resumes
└── reports/                  # Interview prep dossiers
```

</details>

---

## 🛡️ Security & Privacy

- **Adversarial Posting Guard (`src/security/postingGuard.mjs`)**: Strips invisible zero-width Unicode characters, HTML comments, `<script>`/`<style>`/`<iframe>` tags, event handlers, and cross-script homoglyphs. `scan-evaluate.mjs` enforces `QUARANTINE_RISK_THRESHOLD = 50`—any posting scoring `>= 50` is quarantined and never sent to an LLM.
- **Subprocess Environment Isolation (`process-runner.mjs`)**: Both the CLI and the Express bridge (`getIsolatedChildEnv()` in `frontend/server/zeroApi.js`) spawn child processes with an allow-listed environment via `sanitizeChildEnv`, scrubbing `SESSION_SECRET`, `ENCRYPTION_*`, `API_KEY_ENCRYPTION_SECRET`, `DB_*`, and `DATABASE_*`.
- **Single-User Local Control Room**: The bridge binds to `127.0.0.1` (`:3001` web, `:3847` desktop). `POST /api/auth/local` issues a session token; state-changing mutations require `Authorization: Bearer <token>`, while loopback reads are intentionally unauthenticated. Review [SECURITY.md](./SECURITY.md) before exposing it beyond loopback.
- **SQLite WAL Persistence (`src/storage/db.mjs`)**: `better-sqlite3` with `journal_mode = WAL`, `synchronous = NORMAL`, and `busy_timeout = 10000`. `applications.json` and `scan-results.json` are export/import snapshots only.
- **BYOK Only**: Prompts go directly from your machine to your configured Gemini or Groq API keys with zero middleman servers or telemetry.

---

## ⚖️ Disclaimers & Legal Notice

- **Third-Party Platform Terms**: Users are solely responsible for complying with each job platform's terms of service, `robots.txt` directives, and applicable local laws. Provided strictly for personal, non-commercial job-seeking automation.
- **LLM Data Privacy**: Resumes and job descriptions are sent to Google Gemini and Groq APIs when you invoke AI stages. Review [Google AI Studio Terms of Service](https://ai.google.dev/terms) and [Groq Terms](https://groq.com) regarding free-tier data policies.

## 📄 License & Community

- **License**: [MIT](./LICENSE)
- **Security Policy**: [SECURITY.md](./SECURITY.md)
- **Contributing**: [CONTRIBUTING.md](./CONTRIBUTING.md)
- **Code of Conduct**: [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)
