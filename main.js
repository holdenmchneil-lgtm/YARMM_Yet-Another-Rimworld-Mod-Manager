'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');

const paths = require('./src/core/paths');
const { scanMods, indexById, validate } = require('./src/core/mods');
const { readConfig, writeConfig } = require('./src/core/modsconfig');
const { sortMods } = require('./src/core/sort');
const { createStore, planList } = require('./src/core/modlists');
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
handle('settings:get', () => ({ ...loadSettings(), configFile: paths.modsConfigPath() }));
handle('settings:set', (patch) => {
  const s = { ...loadSettings(), ...patch };
  saveSettings(s);
  return s;
});
handle('gog:detect', () => paths.detectGog());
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
handle('lists:get', (name) => store().get(name));
handle('lists:save', (name, mods) => store().save(name, mods));
handle('lists:remove', (name) => store().remove(name));
handle('lists:plan', (name) => planList(store().get(name), cache.byId));
handle('lists:export', async (name) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: `${name}.json`, filters: [{ name: 'Modlist', extensions: ['json'] }] });
  if (r.canceled) return null;
  store().exportTo(name, r.filePath);
  return r.filePath;
});
handle('lists:import', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Modlist or ModsConfig', extensions: ['json', 'xml', 'rml'] }] });
  if (r.canceled) return null;
  return store().importFrom(r.filePaths[0]);
});

// ---------- workshop ----------
handle('workshop:meta', () => ({ sorts: workshop.SORTS, periods: workshop.PERIODS, versions: workshop.VERSIONS, types: workshop.TYPES }));
handle('workshop:search', (opts) => workshop.search(opts));
handle('workshop:collection', (input) => workshop.collection(input));
handle('workshop:parseIds', (input) => workshop.parseInput(input));

let downloading = false;
handle('dl:start', async (ids) => {
  if (downloading) throw new Error('A download is already running.');
  const c = ctx();
  if (!ids.length) throw new Error('No Workshop ids given.');
  downloading = true;
  try {
    const exe = await steam.ensureSteamCmd(path.join(app.getPath('userData'), 'steamcmd'), log, c.settings.steamcmdPath);
    const contentDir = path.join(app.getPath('userData'), 'steamcmd-content');
    log(`Downloading ${ids.length} item(s) with anonymous login...`);
    const res = await steam.downloadItems({ exe, contentDir, ids, log });
    const installed = [];
    for (const id of res.ok) {
      try {
        steam.installFromContent(contentDir, c.modsDir, id);
        installed.push(id);
        log(`Installed ${id} into Mods/`);
      } catch (err) {
        res.failed.push({ id, reason: err.message });
      }
    }
    for (const f of res.failed) log(`FAILED ${f.id}: ${f.reason}`);
    return { installed, failed: res.failed };
  } finally {
    downloading = false;
  }
});

// ---------- github + cross-source ----------
const ghToken = () => loadSettings().githubToken || '';
handle('github:meta', () => ({ sorts: sources.GH_SORTS }));
handle('github:search', (opts) => sources.searchGithub({ ...opts, token: ghToken() }));
handle('github:install', (fullName) => sources.installGithub(fullName, ctx().modsDir, ghToken()));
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
    title: 'RimWorld Mod Manager',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
