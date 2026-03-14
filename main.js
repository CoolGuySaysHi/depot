const { app, BrowserWindow, ipcMain, Notification, shell } = require('electron');
const { execFile, spawn } = require('child_process');
const path = require('path');
const https = require('https');
const fs = require('fs');
const os = require('os');

let mainWindow;
let autoUpdateTimer = null;

// ─── Settings ─────────────────────────────────────────────────────────────────

const SETTINGS_PATH = path.join(app.getPath('userData'), 'settings.json');

const DEFAULT_SETTINGS = {
  autoUpdate: false,
  autoUpdateInterval: 24, // hours
  startupOnBoot: false,
  notifications: true,
  theme: 'dark',
  hiddenTools: [],
};

function loadSettings() {
  try {
    if (fs.existsSync(SETTINGS_PATH)) {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')) };
    }
  } catch {}
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(s) {
  try { fs.writeFileSync(SETTINGS_PATH, JSON.stringify(s, null, 2)); } catch {}
}

let settings = loadSettings();

// ─── Window ───────────────────────────────────────────────────────────────────

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 800,
    minHeight: 560,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#0d0d0f',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  mainWindow.loadFile('index.html');
}

app.whenReady().then(() => {
  createWindow();
  applyStartup(settings.startupOnBoot);
  scheduleAutoUpdate();
});
app.on('window-all-closed', () => app.quit());

// ─── Helpers ──────────────────────────────────────────────────────────────────

function runCommand(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000, windowsHide: true, shell: true, ...options }, (err, stdout, stderr) => {
      resolve(err ? null : (stdout || stderr || '').trim());
    });
  });
}

function readRegistry(key, value) {
  return runCommand('reg', ['query', key, '/v', value]);
}

function parseRegValue(raw) {
  if (!raw) return null;
  const m = raw.match(/REG_SZ\s+(\S+)/);
  return m ? m[1] : null;
}

function httpsGet(url, headers = {}) {
  return new Promise((resolve) => {
    const opts = { headers: { 'User-Agent': 'depot-app/1.0', ...headers } };
    https.get(url, opts, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302) return resolve(httpsGet(res.headers.location, headers));
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve(null); } });
    }).on('error', () => resolve(null));
  });
}

// ─── Version detection ────────────────────────────────────────────────────────

const VERSION_COMMANDS = {
  nodejs:    { cmd: 'node',      args: ['--version'],        parse: v => v.trim().replace(/^v/, '') },
  npm:       { cmd: 'npm',       args: ['--version'],        parse: v => v.trim() },
  git:       { cmd: 'git',       args: ['--version'],        parse: v => v.match(/(\d+\.\d+\.\d+)/)?.[1] || null },
  python:    { cmd: 'python',    args: ['--version'],        parse: v => v.match(/(\d+\.\d+\.\d+)/)?.[1] || null },
  bun:       { cmd: 'bun',       args: ['--version'],        parse: v => v.trim() },
  rust:      { cmd: 'rustc',     args: ['--version'],        parse: v => v.match(/(\d+\.\d+\.\d+)/)?.[1] || null },
  go:        { cmd: 'go',        args: ['version'],          parse: v => v.match(/go(\d+\.\d+\.?\d*)/)?.[1] || null },
  pnpm:      { cmd: 'pnpm',      args: ['--version'],        parse: v => v.trim() },
  yarn:      { cmd: 'yarn',      args: ['--version'],        parse: v => v.trim() },
  deno:      { cmd: 'deno',      args: ['--version'],        parse: v => v.match(/deno (\d+\.\d+\.\d+)/)?.[1] || null },
  volta:     { cmd: 'volta',     args: ['--version'],        parse: v => v.trim() },
  terraform: { cmd: 'terraform', args: ['version', '-json'], parse: v => { try { return JSON.parse(v).terraform_version; } catch { return v.match(/(\d+\.\d+\.\d+)/)?.[1] || null; } } },
  kubectl:   { cmd: 'kubectl',   args: ['version', '--client', '--output=json'], parse: v => { try { return JSON.parse(v).clientVersion?.gitVersion?.replace(/^v/, ''); } catch { return v.match(/(\d+\.\d+\.\d+)/)?.[1] || null; } } },
};

async function getVSCodeVersion() {
  const fromPath = await runCommand('code', ['--version']);
  if (fromPath) return fromPath.split('\n')[0].trim();
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
  const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  for (const base of [local, pf, pf86]) {
    const pkg = path.join(base, 'Programs', 'Microsoft VS Code', 'resources', 'app', 'package.json');
    const pkg2 = path.join(base, 'Microsoft VS Code', 'resources', 'app', 'package.json');
    for (const p of [pkg, pkg2]) {
      if (fs.existsSync(p)) {
        try { const j = JSON.parse(fs.readFileSync(p, 'utf8')); if (j.version) return j.version; } catch {}
      }
    }
  }
  for (const key of [
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{EA457B21-F73E-494C-ACAB-524FDE069978}_is1',
    'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{771FD6B0-FA20-440A-A002-3B3BAC16DC50}_is1',
    'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{D628A17A-9713-46BF-8D57-E671B46A741E}_is1',
  ]) {
    const v = parseRegValue(await readRegistry(key, 'DisplayVersion'));
    if (v) return v;
  }
  return null;
}

async function getDockerVersion() {
  const fromPath = await runCommand('docker', ['--version']);
  if (fromPath) return fromPath.match(/(\d+\.\d+\.\d+)/)?.[1] || null;
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  for (const p of ['C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe', path.join(local, 'Docker', 'resources', 'bin', 'docker.exe')]) {
    if (fs.existsSync(p)) {
      const raw = await runCommand(`"${p}"`, ['--version']);
      if (raw) return raw.match(/(\d+\.\d+\.\d+)/)?.[1] || null;
    }
  }
  for (const key of ['HKEY_LOCAL_MACHINE\\SOFTWARE\\Docker Inc.\\Docker Desktop', 'HKEY_CURRENT_USER\\SOFTWARE\\Docker Inc.\\Docker Desktop']) {
    const v = parseRegValue(await readRegistry(key, 'Version'));
    if (v) return v;
  }
  return null;
}

ipcMain.handle('get-installed-versions', async () => {
  const results = {};
  await Promise.all(Object.entries(VERSION_COMMANDS).map(async ([id, { cmd, args, parse }]) => {
    const raw = await runCommand(cmd, args);
    results[id] = raw ? parse(raw) : null;
  }));
  [results.vscode, results.docker] = await Promise.all([getVSCodeVersion(), getDockerVersion()]);
  return results;
});

// ─── Latest versions ──────────────────────────────────────────────────────────

async function getLatestGithub(owner, repo) {
  try {
    const d = await httpsGet(`https://api.github.com/repos/${owner}/${repo}/releases/latest`);
    return d?.tag_name?.replace(/^v/, '') || null;
  } catch { return null; }
}

async function getLatestNpm(pkg) {
  try {
    const d = await httpsGet(`https://registry.npmjs.org/${pkg}/latest`);
    return d?.version || null;
  } catch { return null; }
}

async function getLatestNodejs() {
  try {
    const d = await httpsGet('https://nodejs.org/dist/index.json');
    const lts = Array.isArray(d) && d.find(r => r.lts);
    return lts?.version?.replace(/^v/, '') || null;
  } catch { return null; }
}

ipcMain.handle('get-latest-versions', async () => {
  const [nodejs, npm, git, python, vscode, docker, bun, rust, go, pnpm, yarn, deno, volta, terraform, kubectl] =
    await Promise.all([
      getLatestNodejs(),
      getLatestNpm('npm'),
      getLatestGithub('git-for-windows', 'git'),
      getLatestGithub('python', 'cpython'),
      getLatestGithub('microsoft', 'vscode'),
      getLatestGithub('docker', 'compose'),
      getLatestGithub('oven-sh', 'bun'),
      getLatestGithub('rust-lang', 'rust'),
      getLatestGithub('golang', 'go').then(v => v?.replace(/^go/, '')),
      getLatestNpm('pnpm'),
      getLatestNpm('yarn'),
      getLatestGithub('denoland', 'deno'),
      getLatestGithub('volta-cli', 'volta'),
      getLatestGithub('hashicorp', 'terraform'),
      getLatestGithub('kubernetes', 'kubernetes').then(v => v?.replace(/^v/, '')),
    ]);
  return { nodejs, npm, git, python, vscode, docker, bun, rust, go, pnpm, yarn, deno, volta, terraform, kubectl };
});

// ─── Winget search ────────────────────────────────────────────────────────────

ipcMain.handle('winget-search', async (_, query) => {
  const raw = await runCommand('winget', ['search', query, '--accept-source-agreements', '--disable-interactivity'], { timeout: 15000 });
  if (!raw) return [];
  const results = [];
  const lines = raw.split('\n').slice(2); // skip header rows
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('-')) continue;
    // winget columns: Name, Id, Version, Match, Source
    const parts = trimmed.split(/\s{2,}/);
    if (parts.length >= 2) {
      results.push({ name: parts[0], id: parts[1], version: parts[2] || '', source: parts[4] || 'winget' });
    }
  }
  return results.slice(0, 12);
});

// ─── Install ──────────────────────────────────────────────────────────────────

const WINGET_IDS = {
  nodejs: 'OpenJS.NodeJS.LTS', git: 'Git.Git', python: 'Python.Python.3',
  vscode: 'Microsoft.VisualStudioCode', docker: 'Docker.DockerDesktop',
  bun: 'Oven-sh.Bun', rust: 'Rustlang.Rustup', go: 'GoLang.Go',
  deno: 'DenoLand.Deno', volta: 'Volta.Volta', terraform: 'Hashicorp.Terraform',
  kubectl: 'Kubernetes.kubectl',
};
const NPM_GLOBAL = { npm: 'npm', pnpm: 'pnpm', yarn: 'yarn' };

ipcMain.on('install-tool', (event, toolId, customWingetId) => {
  const wingetId = customWingetId || WINGET_IDS[toolId];
  const npmPkg = NPM_GLOBAL[toolId];
  let proc;
  if (wingetId) {
    proc = spawn('winget', ['install', '--id', wingetId, '-e', '--accept-source-agreements', '--accept-package-agreements'], { shell: true, windowsHide: false });
  } else if (npmPkg) {
    proc = spawn('npm', ['install', '-g', npmPkg], { shell: true, windowsHide: true });
  } else {
    try { if (!event.sender.isDestroyed()) { event.sender.send('install-output', toolId, '[error] No install method configured.\n'); event.sender.send('install-done', toolId, false); } } catch {}
    return;
  }
  const safeSend = (channel, ...args) => {
    try {
      if (event.sender && !event.sender.isDestroyed()) {
        event.sender.send(channel, ...args);
      }
    } catch {}
  };

  proc.stdout.on('data', d => safeSend('install-output', toolId, d.toString()));
  proc.stderr.on('data', d => safeSend('install-output', toolId, d.toString()));
  proc.on('close', code => safeSend('install-done', toolId, code === 0));
  proc.on('error', err => { safeSend('install-output', toolId, `[error] ${err.message}\n`); safeSend('install-done', toolId, false); });
});

// ─── Settings IPC ────────────────────────────────────────────────────────────

ipcMain.handle('get-settings', () => settings);

ipcMain.handle('save-settings', (_, newSettings) => {
  const prevAutoUpdate = settings.autoUpdate;
  const prevInterval = settings.autoUpdateInterval;
  const prevStartup = settings.startupOnBoot;
  settings = { ...settings, ...newSettings };
  saveSettings(settings);
  if (settings.startupOnBoot !== prevStartup) applyStartup(settings.startupOnBoot);
  if (settings.autoUpdate !== prevAutoUpdate || settings.autoUpdateInterval !== prevInterval) scheduleAutoUpdate();
  return settings;
});

// ─── Startup on boot (Windows registry) ──────────────────────────────────────

function applyStartup(enable) {
  const key = 'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run';
  const exePath = process.execPath;
  if (enable) {
    runCommand('reg', ['add', key, '/v', 'Depot', '/t', 'REG_SZ', '/d', `"${exePath}"`, '/f']);
  } else {
    runCommand('reg', ['delete', key, '/v', 'Depot', '/f']);
  }
}

// ─── Auto-update scheduler ────────────────────────────────────────────────────

function scheduleAutoUpdate() {
  if (autoUpdateTimer) { clearInterval(autoUpdateTimer); autoUpdateTimer = null; }
  if (!settings.autoUpdate) return;
  const ms = (settings.autoUpdateInterval || 24) * 60 * 60 * 1000;
  autoUpdateTimer = setInterval(() => {
    try {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('trigger-auto-update');
      }
    } catch {}
  }, ms);
}

// ─── Notifications ────────────────────────────────────────────────────────────

ipcMain.on('notify-updates', (_, count) => {
  if (!settings.notifications) return;
  if (!Notification.isSupported()) return;
  new Notification({
    title: 'Depot',
    body: `${count} tool update${count !== 1 ? 's' : ''} available`,
    silent: false,
  }).show();
});

// ─── Window controls ──────────────────────────────────────────────────────────
ipcMain.on('window-minimize', () => mainWindow.minimize());
ipcMain.on('window-maximize', () => mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize());
ipcMain.on('window-close',    () => mainWindow.close());