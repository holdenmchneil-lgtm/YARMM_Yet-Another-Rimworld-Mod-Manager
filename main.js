'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const { spawn } = require('child_process');
const path = require('path');

const paths = require('./src/core/paths');
const { scanMods, indexById, validate, parseAbout } = require('./src/core/mods');
const { ensureOfficial } = require('./src/core/official');
const { findMissingDeps } = require('./src/core/deps');
const { DownloadQueue } = require('./src/core/queue');
const { spaceVerdict } = require('./src/core/space');
const { readConfig, writeConfig } = require('./src/core/modsconfig');
const { sortMods } = require('./src/core/sort');
const { createStore, planList, fillPackageIds } = require('./src/core/modlists');
const { importFolder, importZip } = require('./src/core/importer');
const steam = require('./src/core/steamcmd');
const workshop = require('./src/core/workshop');
const sources = require('./src/core/sources');

let win;
let cache = { mods: [], byId: new Map() };

// ---------- settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const loadSettings = () => {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch {
    return { gameDir: '', steamcmdPath: '' };
  }
};
const saveSettings = (s) => fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
const store = () => createStore(path.join(app.getPath('userData'), 'modlists'));

function ctx() {
  const s = loadSettings();
  if (!paths.isGameDir(s.gameDir)) throw new Error('Set your RimWorld folder in Settings first.');
  const version = paths.readGameVersion(s.gameDir);
  return {
    settings: s,
    gameDir: s.gameDir,
    modsDir: path.join(s.gameDir, 'Mods'),
    configFile: paths.modsConfigPath(),
    version,
    gameVer: paths.shortVersion(version),
  };
}

// Wrap handlers so errors reach the renderer as { error } instead of Electron's noisy rejection text.
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { data: await fn(...args) };
    } catch (err) {
      return { error: err && err.message ? err.message : String(err) };
    }
  });
}

const log = (line) => win && !win.isDestroyed() && win.webContents.send('dl:log', line);

// ---------- settings / detection ----------
handle('settings:get', () => {
  const s = loadSettings();
  return { ...s, configFile: paths.modsConfigPath(), detectedExe: paths.isGameDir(s.gameDir) ? paths.findExe(s.gameDir) : '' };
});
handle('settings:set', (patch) => {
  patch = { ...patch };
  if (patch.gameDir) {
    const dir = paths.resolveGameDir(patch.gameDir);
    if (!dir) throw new Error(`That folder does not look like a RimWorld install (no Data\\Core inside it): ${patch.gameDir}`);
    patch.gameDir = dir;
  }
  const s = { ...loadSettings(), ...patch };
  saveSettings(s);
  return s;
});
handle('gog:detect', () => paths.detectGog([app.getAppPath(), process.env.PORTABLE_EXECUTABLE_DIR, path.dirname(process.execPath)]));
handle('dialog:exe', async () => {
  const s = loadSettings();
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], defaultPath: s.gameDir || undefined, filters: [{ name: 'Game executable', extensions: ['exe'] }] });
  return r.canceled ? null : r.filePaths[0];
});
handle('dialog:folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

// ---------- library ----------
function scan() {
  const c = ctx();
  const mods = scanMods(c.gameDir);
  for (const m of mods) m.links = sources.detectLinks(m);
  const byId = indexById(mods);
  cache = { mods, byId };
  const cfg = readConfig(c.configFile);
  return {
    mods,
    active: cfg.active,
    gameDir: c.gameDir,
    gameVersion: c.gameVer,
    configExists: cfg.exists,
    issues: validate(cfg.active, byId, c.gameVer, mods),
  };
}
handle('mods:scan', scan);
handle('mods:check', (active) => {
  const c = ctx();
  return validate(active, cache.byId, c.gameVer, cache.mods);
});
handle('mods:sort', (active) => {
  const c = ctx();
  return sortMods(active, cache.byId, c.gameVer);
});
handle('mods:withOfficial', (active) => {
  ctx();
  const installed = cache.mods.filter((m) => m.source === 'official' && m.valid).map((m) => m.packageId);
  return ensureOfficial(active, installed, loadSettings().disabledOfficial || []);
});
handle('official:set', (id, enabled) => {
  const s = loadSettings();
  const off = new Set(s.disabledOfficial || []);
  if (enabled) off.delete(id);
  else off.add(id);
  saveSettings({ ...s, disabledOfficial: [...off] });
  return true;
});
handle('mods:apply', (active) => {
  const c = ctx();
  return writeConfig(c.configFile, active, { versionFallback: c.version });
});
handle('mods:remove', async (folder) => {
  const c = ctx();
  if (path.dirname(path.resolve(folder)) !== path.resolve(c.modsDir)) throw new Error('Refusing to delete outside the Mods folder.');
  await shell.trashItem(path.resolve(folder));
  return true;
});
handle('mods:importLocal', async (kind) => {
  const c = ctx();
  const r = await dialog.showOpenDialog(win, kind === 'zip' ? { properties: ['openFile'], filters: [{ name: 'Zip', extensions: ['zip'] }] } : { properties: ['openDirectory'] });
  if (r.canceled) return null;
  return kind === 'zip' ? importZip(r.filePaths[0], c.modsDir) : importFolder(r.filePaths[0], c.modsDir);
});

// ---------- modlists ----------
handle('lists:list', () => store().list());
handle('lists:save', (name, mods) => store().save(name, mods));
handle('lists:remove', (name) => store().remove(name));
handle('lists:plan', (name) => {
  const s = store();
  const list = s.get(name);
  const byWs = new Map();
  for (const m of cache.mods) if (m.workshopId && m.valid && !byWs.has(m.workshopId)) byWs.set(m.workshopId, m);
  const plan = planList(list, cache.byId, byWs);
  if (plan.resolved.length) s.save(name, fillPackageIds(list, plan.resolved)); // complete collection-born lists
  return plan;
});
handle('lists:get', (name) => store().get(name));
handle('lists:fromCollection', (name, items) => store().saveCollection(name, items));
handle('lists:workshopLinks', (name) => store().workshopLinks(name));
handle('lists:export', async (name) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: `${name}.json`, filters: [{ name: 'Modlist', extensions: ['json'] }] });
  if (r.canceled) return null;
  store().exportTo(name, r.filePath);
  return r.filePath;
});
handle('lists:import', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Modlist, ModsConfig or Workshop ids', extensions: ['json', 'xml', 'rml', 'txt'] }] });
  if (r.canceled) return null;
  return store().importFrom(r.filePaths[0]);
});

// ---------- workshop ----------
handle('workshop:meta', () => ({ sorts: workshop.SORTS, collectionSorts: workshop.COLLECTION_SORTS, periods: workshop.PERIODS, versions: workshop.VERSIONS, types: workshop.TYPES, dlcs: workshop.DLCS }));
handle('workshop:preview', (id) => workshop.preview(id));
handle('workshop:search', (opts) => workshop.search(opts));
handle('workshop:collection', (input) => workshop.collection(input));
handle('workshop:details', (id) => workshop.details(id));
handle('workshop:collectionDetail', (input) => workshop.collectionDetail(input));
handle('workshop:parseIds', (input) => workshop.parseInput(input));

// ---------- download queue ----------
/**
 * Where SteamCMD stages downloads. Next to the game folder (same drive, so finished mods are moved into Mods
 * instantly and no C: drive space is used). Falls back to the app data folder if that location is not writable.
 */
function contentDir() {
  const s = loadSettings();
  if (paths.isGameDir(s.gameDir)) {
    const cand = path.join(path.dirname(s.gameDir), '_yarmm_staging');
    try {
      fs.mkdirSync(cand, { recursive: true });
      const probe = path.join(cand, '.write-test');
      fs.writeFileSync(probe, 'x');
      fs.rmSync(probe);
      return cand;
    } catch {
      /* fall through */
    }
  }
  return path.join(app.getPath('userData'), 'steamcmd-content');
}
const freeBytes = (p) => {
  try {
    const s = fs.statfsSync(p);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
};
const driveRoot = (p) => path.parse(path.resolve(p)).root;

/** What is already installed, so missing requirements can be worked out after each install. */
function installedSets() {
  const mods = scanMods(ctx().gameDir);
  return { pkg: new Set(mods.map((m) => m.packageId).filter(Boolean)), ws: new Set(mods.map((m) => m.workshopId).filter(Boolean)) };
}

const queue = new DownloadQueue({
  downloadWorkshop: async (ids, onEvent) => {
    const c = ctx();
    const exe = await steam.ensureSteamCmd(path.join(app.getPath('userData'), 'steamcmd'), log, c.settings.steamcmdPath);
    log(`Downloading ${ids.length} item(s) with anonymous login...`);
    return steam.downloadItems({
      exe,
      contentDir: contentDir(),
      ids,
      log: (line) => {
        log(line);
        const ev = steam.parseEvent(line);
        if (ev) onEvent(ev);
      },
    });
  },
  // SteamCMD remembers what it "already installed" in an .acf file; we move finished mods out of staging, so forget it.
  afterBatch: () => fs.rmSync(path.join(contentDir(), 'steamapps', 'workshop', 'appworkshop_294100.acf'), { force: true }),
  installWorkshop: async (id) => steam.installFromContent(contentDir(), ctx().modsDir, id),
  installGithub: async (fullName) => sources.installGithub(fullName, ctx().modsDir, loadSettings().githubToken || ''),
  inspect: (folder) => {
    const c = ctx();
    const about = parseAbout(fs.readFileSync(path.join(folder, 'About', 'About.xml'), 'utf8'));
    if (!about) return null;
    const inst = installedSets();
    const r = findMissingDeps(about, c.gameVer, inst.pkg, inst.ws);
    for (const q of r.queue) log(`${about.name} requires ${q.title}: adding it to the queue`);
    for (const u of r.unresolved) log(`${about.name} requires ${u.displayName} but gives no Workshop link, so it cannot be fetched automatically`);
    return { title: about.name, ...r };
  },
});
queue.on('update', (snap) => win && !win.isDestroyed() && win.webContents.send('queue:update', snap));
queue.on('idle', (snap) => win && !win.isDestroyed() && win.webContents.send('queue:idle', snap));

handle('dl:enqueue', (entries) => {
  ctx(); // fail early with a clear message if the game folder is not set
  return queue.add(entries.map((e) => ({ kind: e.kind === 'github' ? 'github' : 'workshop', id: String(e.id), title: e.title, dep: false })));
});
handle('dl:snapshot', () => queue.snapshot());
handle('space:forIds', async (ids) => {
  const c = ctx();
  const inst = installedSets();
  const todo = ids.map(String).filter((id) => !inst.ws.has(id));
  const sizes = todo.length ? await workshop.sizes(todo) : new Map();
  let required = 0;
  let largest = 0;
  let unknown = 0;
  for (const id of todo) {
    const s = sizes.get(id) || 0;
    if (!s) unknown++;
    required += s;
    largest = Math.max(largest, s);
  }
  const stage = contentDir();
  const free = freeBytes(c.gameDir);
  const freeStaging = freeBytes(stage);
  const gameDrive = driveRoot(c.gameDir);
  const stagingDrive = driveRoot(stage);
  const sameDrive = gameDrive.toLowerCase() === stagingDrive.toLowerCase();
  return { count: todo.length, skipped: ids.length - todo.length, required, largest, unknown, free, freeStaging, sameDrive, gameDrive, stagingDrive, ...spaceVerdict({ required, largest, free, freeStaging, sameDrive }) };
});
handle('dl:cancel', (key) => queue.cancel(key));
handle('dl:clearFinished', (opts) => queue.clearFinished(opts || {}));

// ---------- github + cross-source ----------
const ghToken = () => loadSettings().githubToken || '';
handle('github:meta', () => ({ sorts: sources.GH_SORTS }));
handle('github:search', (opts) => sources.searchGithub({ ...opts, token: ghToken() }));
handle('github:install', (fullName) => sources.installGithub(fullName, ctx().modsDir, ghToken()));
handle('github:detail', (fullName) => sources.githubDetail(fullName, ghToken()));
handle('local:detail', (packageId) => {
  const m = cache.byId.get(packageId);
  if (!m) throw new Error('Mod not found');
  let image = '';
  for (const f of ['Preview.png', 'preview.png', 'Preview.jpg', 'preview.jpg']) {
    const p = path.join(m.folder, 'About', f);
    try {
      if (fs.statSync(p).size < 3e6) {
        image = `data:image/${/png$/i.test(f) ? 'png' : 'jpeg'};base64,${fs.readFileSync(p).toString('base64')}`;
        break;
      }
    } catch {
      /* no preview image */
    }
  }
  return {
    kind: 'local',
    id: m.packageId,
    title: m.name,
    image,
    author: m.author,
    links: m.links || {},
    meta: [
      ['Package id', m.packageId],
      ['Source', m.source],
      ['Supports', m.supportedVersions.join(', ')],
      ['Needs', m.dependencies.map((d) => d.displayName || d.packageId).join(', ')],
      ['Load after', m.loadAfter.join(', ')],
      ['Workshop id', m.workshopId],
      ['Folder', m.folder],
    ].filter(([, v]) => v),
    description: String(m.description || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    tags: [],
  };
});
handle('game:launch', async () => {
  const c = ctx();
  // A manually chosen executable (Settings) wins; otherwise look for RimWorldWin64.exe in the game folder.
  const manual = c.settings.exePath;
  const exe = manual && fs.existsSync(manual) ? manual : paths.findExe(c.gameDir);
  if (!exe) throw new Error(`Could not find the game executable in ${c.gameDir}. Choose it under Settings > Game executable.`);
  const child = spawn(exe, [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
  return exe;
});
handle('xcheck:github', (packageId) => {
  const m = cache.byId.get(packageId);
  if (!m) throw new Error('Mod not found');
  return sources.crossCheckGithub(m, ghToken());
});

handle('shell:open', (url) => {
  if (!/^https:\/\/(www\.)?(steamcommunity\.com|github\.com|ludeon\.com|nexusmods\.com)\//.test(url)) throw new Error('Blocked URL');
  return shell.openExternal(url);
});

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    backgroundColor: '#14161a',
    icon: path.join(__dirname, 'build', 'icon.png'),
    title: 'YARMM - Yet Another Rimworld Mod Manager',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
