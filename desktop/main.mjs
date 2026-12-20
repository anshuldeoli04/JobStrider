import { app, BrowserWindow, shell, dialog } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import '../src/browserEnv.mjs';
import { getBrowserStatus, installChromium } from '../src/scrapers/browser/browserProvisioner.mjs';

// Prevent Chromium disk cache lockups / Access Denied issues on Windows
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

// Route workspace directory to the operating system's persistent user data folder (%APPDATA%/JobStrider/workspace)
const userDataDir = app.getPath('userData');
const workspaceDir = path.join(userDataDir, 'workspace');
if (!fs.existsSync(workspaceDir)) {
  fs.mkdirSync(workspaceDir, { recursive: true });
}

// Clean stale lockfile or corrupted cache folders from previous crashes
try {
  const lockfile = path.join(userDataDir, 'lockfile');
  if (fs.existsSync(lockfile)) fs.unlinkSync(lockfile);
} catch {}

if (!process.env.JOBSTRIDER_TEST_WORKSPACE) {
  process.env.JOBSTRIDER_TEST_WORKSPACE = workspaceDir;
}
process.env.HOST = '127.0.0.1';

const DEFAULT_DESKTOP_PORT = 3847;
const portConfigPath = path.join(userDataDir, 'desktop-port.json');

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '127.0.0.1');
  });
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : DEFAULT_DESKTOP_PORT;
      srv.close(() => resolve(port));
    });
  });
}

async function resolveDesktopPort() {
  if (process.env.PORT && process.env.PORT !== '0') {
    return Number(process.env.PORT);
  }
  let preferred = DEFAULT_DESKTOP_PORT;
  try {
    if (fs.existsSync(portConfigPath)) {
      const saved = JSON.parse(fs.readFileSync(portConfigPath, 'utf8'));
      if (Number.isInteger(saved?.port) && saved.port > 1024 && saved.port < 65535) {
        preferred = saved.port;
      }
    }
  } catch {}

  if (await isPortAvailable(preferred)) {
    try {
      fs.writeFileSync(portConfigPath, JSON.stringify({ port: preferred }), 'utf8');
    } catch {}
    return preferred;
  }

  const fallbackPort = await findFreePort();
  try {
    fs.writeFileSync(portConfigPath, JSON.stringify({ port: fallbackPort }), 'utf8');
  } catch {}
  return fallbackPort;
}

// Single-instance lock prevents multiple colliding desktop instances
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

const logPath = path.join(userDataDir, 'jobstrider.log');
function logDebug(msg) {
  try {
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {}
}

process.on('uncaughtException', (err) => {
  logDebug(`[process uncaughtException] ${err?.stack || err}`);
  console.error('[JobStrider uncaughtException]', err);
});
process.on('unhandledRejection', (err) => {
  logDebug(`[process unhandledRejection] ${err?.stack || err}`);
  console.error('[JobStrider unhandledRejection]', err);
});

let mainWindow = null;
let apiServer = null;

async function ensureBrowserEngine() {
  const status = getBrowserStatus();
  if (status.ready) return;

  const choice = await dialog.showMessageBox({
    type: 'info',
    title: 'JobStrider — Browser Setup',
    message: 'Playwright Chromium is needed for browser-based job boards and PDF export.',
    detail: 'No bundled or system browser (Chromium, Edge, Chrome) was detected. Would you like to download Chromium now (~150 MB)?',
    buttons: ['Download Now', 'Skip for Now'],
    defaultId: 0,
    cancelId: 1,
  });

  if (choice.response !== 0) return;

  const progressWin = new BrowserWindow({
    width: 480,
    height: 180,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: 'JobStrider — Downloading Chromium',
    backgroundColor: '#0f172a',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  progressWin.setMenuBarVisibility(false);
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;padding:24px;margin:0"><h3 style="margin:0 0 8px">Downloading Browser Engine...</h3><p id="msg" style="color:#94a3b8;font-size:13px;margin:0">Preparing Playwright Chromium download...</p></body></html>`;
  await progressWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

  try {
    await installChromium({
      onLog: (line) => {
        if (!progressWin.isDestroyed()) {
          progressWin.webContents.executeJavaScript(
            `document.getElementById('msg').textContent = ${JSON.stringify(line.slice(0, 120))};`
          ).catch(() => {});
        }
      },
    });
  } catch (err) {
    logDebug(`[browserProvisioner] ${err?.stack || err}`);
    dialog.showMessageBox({
      type: 'warning',
      title: 'Chromium Download Incomplete',
      message: 'Could not finish downloading Chromium.',
      detail: `${err?.message || 'Unknown error'}\n\nYou can still use ATS job boards (Greenhouse, Lever, Ashby) or retry later.`,
    }).catch(() => {});
  } finally {
    if (!progressWin.isDestroyed()) {
      progressWin.close();
    }
  }
}

async function startBackend() {
  const serverModule = await import('../frontend/server/index.js');
  return serverModule.server;
}

async function waitForServer(port, maxRetries = 40) {
  const url = `http://127.0.0.1:${port}/health`;
  for (let i = 0; i < maxRetries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // Socket not ready yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1300,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0f172a',
    title: 'JobStrider — Autonomous AI Career Copilot',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
    autoHideMenuBar: true,
  });

  mainWindow.webContents.on('console-message', (event) => {
    logDebug(`[Renderer L${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})`);
  });

  const appUrl = `http://127.0.0.1:${port}`;

  // Retry loadURL in case of transient network stack initialization delay
  let loaded = false;
  let lastErr = null;
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      await mainWindow.loadURL(appUrl);
      loaded = true;
      break;
    } catch (err) {
      lastErr = err;
      console.warn(`[JobStrider] Navigation attempt ${attempt} failed: ${err.message}`);
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  if (!loaded) {
    throw lastErr || new Error(`Failed to load ${appUrl}`);
  }

  mainWindow.show();
  mainWindow.focus();

  const allowedOrigin = `http://127.0.0.1:${port}`;
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const parsed = new URL(targetUrl);
      if (parsed.origin !== allowedOrigin) {
        event.preventDefault();
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          shell.openExternal(targetUrl).catch(() => {});
        }
      }
    } catch {
      event.preventDefault();
    }
  });

  // Open external links (affiliate links, course platforms, job listings) in the user's default system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        shell.openExternal(url).catch(() => {});
      }
    } catch {}
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

if (gotTheLock) {
  app.whenReady().then(async () => {
    try {
      const distIndexPath = path.join(repoRoot, 'frontend', 'dist', 'index.html');
      if (!fs.existsSync(distIndexPath)) {
        throw new Error(
          'Frontend UI bundle (frontend/dist/index.html) is missing. Please run "npm run ui:build" or reinstall the application.'
        );
      }

      const preferredPort = await resolveDesktopPort();
      process.env.PORT = String(preferredPort);

      apiServer = await startBackend();
      if (!apiServer) {
        throw new Error('JobStrider backend server failed to initialize.');
      }
      if (!apiServer.listening) {
        await new Promise((resolve, reject) => {
          apiServer.once('listening', resolve);
          apiServer.once('error', reject);
        });
      }
      const addr = apiServer.address();
      const port = (addr && typeof addr === 'object' ? addr.port : null) || preferredPort || 3001;
      const isReady = await waitForServer(port);
      if (!isReady) {
        throw new Error(`JobStrider backend server failed to bind to port ${port} within 10 seconds.`);
      }
      await ensureBrowserEngine();
      await createWindow(port);
    } catch (err) {
      logDebug(`[startup error] ${err?.stack || err}`);
      console.error('Failed to start JobStrider desktop application:', err);
      dialog.showErrorBox(
        'JobStrider Startup Error',
        `JobStrider could not start properly.\n\nDetails: ${err?.message || 'Unknown startup error'}\n\nDiagnostic details have been saved to:\n${logPath}`
      );
      app.quit();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        const addr = apiServer?.address?.();
        const port = (addr && typeof addr === 'object' ? addr.port : null) || 3001;
        createWindow(port);
      }
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (apiServer) {
    try { apiServer.closeAllConnections?.(); } catch {}
    if (typeof apiServer.close === 'function') {
      apiServer.close();
    }
  }
});
