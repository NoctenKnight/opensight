import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

export function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

export function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function slugify(str) {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'target';
}

export async function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export async function execCmd(cmd, args = [], opts = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      maxBuffer: 20 * 1024 * 1024,
      ...opts,
    });
    return { ok: true, code: 0, stdout, stderr };
  } catch (err) {
    return {
      ok: false,
      code: err.code ?? 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? err.message,
    };
  }
}

export function createRunContext(target, explicitOut) {
  const baseDir = explicitOut
    ? path.resolve(explicitOut)
    : path.resolve(process.cwd(), '.opensight');
  const runsDir = path.join(baseDir, 'runs');
  ensureDir(runsDir);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = slugify(path.basename(target.replace(/\/+$/, '')) || 'inspect');
  const runDir = path.join(runsDir, `${stamp}_${name}`);
  ensureDir(runDir);

  const latestPath = path.join(baseDir, 'latest.json');
  // latest.json is the last run of anything; baselines/ keeps the last run per target.
  const baselinesDir = ensureDir(path.join(baseDir, 'baselines'));
  const targetKey = /^https?:\/\//i.test(target) ? target : path.resolve(target);
  const baselinePath = path.join(
    baselinesDir,
    `${createHash('sha256').update(targetKey).digest('hex').slice(0, 16)}.json`
  );
  let previousRun = null;
  if (fileExists(baselinePath)) {
    try {
      previousRun = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    } catch {
      previousRun = null;
    }
  }

  return { baseDir, runDir, latestPath, baselinePath, previousRun };
}

export function saveRunResult(ctx, result) {
  const manifestPath = path.join(ctx.runDir, 'report.json');
  const payload = {
    ...result,
    runDir: ctx.runDir,
    reportPath: manifestPath,
    timestamp: new Date().toISOString(),
  };
  fs.writeFileSync(manifestPath, JSON.stringify(payload, null, 2));
  fs.writeFileSync(ctx.latestPath, JSON.stringify(payload, null, 2));
  fs.writeFileSync(ctx.baselinePath, JSON.stringify(payload, null, 2));
  return payload;
}

function findOnPath(names) {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  for (const name of names) {
    try {
      const out = execFileSync(cmd, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first && fileExists(first)) return first;
    } catch {
      // not on PATH
    }
  }
  return null;
}

export function findChromeBinary() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [
    process.env.OPENSIGHT_CHROME,
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    localAppData ? path.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe') : '',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);

  for (const c of candidates) {
    if (fileExists(c)) return c;
  }
  return findOnPath(['google-chrome', 'chromium', 'chromium-browser', 'chrome', 'msedge']);
}

export function findGodotBinary() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [
    process.env.OPENSIGHT_GODOT,
    '/Applications/Godot.app/Contents/MacOS/Godot',
    '/Applications/Godot_mono.app/Contents/MacOS/Godot',
    '/usr/local/bin/godot',
    '/opt/homebrew/bin/godot',
    '/usr/bin/godot',
    '/usr/bin/godot4',
    'C:\\Program Files\\Godot\\Godot.exe',
    localAppData ? path.join(localAppData, 'Godot\\Godot.exe') : '',
  ].filter(Boolean);

  for (const c of candidates) {
    if (fileExists(c)) return c;
  }
  return findOnPath(['godot4', 'godot', 'Godot', 'godot.exe']);
}

export function openInDefaultApp(target) {
  const platform = process.platform;
  const cmd = platform === 'darwin' ? 'open' : platform === 'win32' ? 'start' : 'xdg-open';
  return execCmd(cmd, [target]);
}

export function parseDurationSeconds(val, defaultSeconds = null) {
  if (val === undefined || val === null || val === '') return defaultSeconds;
  const s = String(val).trim().toLowerCase();
  if (s.endsWith('ms')) return Number(s.slice(0, -2)) / 1000;
  if (s.endsWith('m')) return Number(s.slice(0, -1)) * 60;
  if (s.endsWith('h')) return Number(s.slice(0, -1)) * 3600;
  if (s.endsWith('s')) return Number(s.slice(0, -1));
  const n = Number(s);
  return Number.isFinite(n) ? n : defaultSeconds;
}
