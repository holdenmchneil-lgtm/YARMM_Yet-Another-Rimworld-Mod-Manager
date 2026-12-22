'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const isGameDir = (d) => !!d && fs.existsSync(path.join(d, 'Data', 'Core'));

/** Folder holding ModsConfig.xml and the game's settings. */
function configDir() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    return path.join(home, 'AppData', 'LocalLow', 'Ludeon Studios', 'RimWorld by Ludeon Studios', 'Config');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'RimWorld', 'Config');
  }
  return path.join(home, '.config', 'unity3d', 'Ludeon Studios', 'RimWorld by Ludeon Studios', 'Config');
}

const modsConfigPath = () => path.join(configDir(), 'ModsConfig.xml');

/**
 * The game executable inside an install folder. Tried in order:
 *  1. GOG's goggame-*.info file, which names the primary play task;
 *  2. the usual names (RimWorldWin64.exe, RimWorldWin.exe);
 *  3. any .exe that has a matching Unity data folder next to it (<name>_Data), whatever it is called;
 *  4. any other .exe with "rimworld" in its name (never an uninstaller or crash handler).
 */
function findExe(gameDir) {
  if (!gameDir) return '';
  let names = [];
  try {
    names = fs.readdirSync(gameDir);
  } catch {
    return '';
  }
  const isFile = (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  for (const n of names.filter((x) => /^goggame-.*\.info$/i.test(x))) {
    try {
      const info = JSON.parse(fs.readFileSync(path.join(gameDir, n), 'utf8'));
      const tasks = (info.playTasks || []).filter((t) => t && t.path && /\.exe$/i.test(t.path));
      const task = tasks.find((t) => t.isPrimary) || tasks[0];
      if (task) {
        const p = path.join(gameDir, task.path);
        if (isFile(p)) return p;
      }
    } catch {
      /* unreadable info file: fall through to the other checks */
    }
  }
  const lower = new Map(names.map((n) => [n.toLowerCase(), n]));
  for (const n of ['rimworldwin64.exe', 'rimworldwin.exe']) if (lower.has(n)) return path.join(gameDir, lower.get(n));
  const exes = names.filter((n) => /\.exe$/i.test(n) && !/^(unins|uninstall|unitycrashhandler|crashreport|vcredist|dxsetup)/i.test(n));
  const withData = exes.find((n) => lower.has(n.replace(/\.exe$/i, '').toLowerCase() + '_data'));
  if (withData) return path.join(gameDir, withData);
  const named = exes.find((n) => /rimworld/i.test(n));
  return named ? path.join(gameDir, named) : '';
}

function readGameVersion(gameDir) {
  try {
    return fs.readFileSync(path.join(gameDir, 'Version.txt'), 'utf8').split(/\r?\n/)[0].trim();
  } catch {
    return '';
  }
}

/** "1.5.4297 rev1078" -> "1.5" */
function shortVersion(v) {
  const m = String(v || '').match(/^v?(\d+\.\d+)/);
  return m ? m[1] : '';
}

const DRIVES = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => `${d}:\\`).filter((d) => {
  try {
    return fs.existsSync(d);
  } catch {
    return false;
  }
});

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

/** Well-known install spots on every drive. */
function commonCandidates() {
  if (process.platform !== 'win32') return [];
  const out = [];
  for (const d of DRIVES) {
    for (const rel of [
      'GOG Games\\RimWorld', 'Games\\GOG Games\\RimWorld', 'Program Files (x86)\\GOG Galaxy\\Games\\RimWorld', 'Program Files\\GOG Galaxy\\Games\\RimWorld',
      'Games\\RimWorld', 'RimWorld', 'Games\\Rimworld\\RimWorld', 'Program Files (x86)\\Steam\\steamapps\\common\\RimWorld',
      'Program Files\\Steam\\steamapps\\common\\RimWorld', 'SteamLibrary\\steamapps\\common\\RimWorld', 'Steam\\steamapps\\common\\RimWorld', 'Games\\Steam\\steamapps\\common\\RimWorld',
    ]) out.push(d + rel);
  }
  return out;
}

/** Folders named like "RimWorld" up to `depth` levels under the given roots (e.g. E:\Games\Rimworld, E:\Games\GOG Games\RimWorld). */
function searchByName(roots, depth = 2) {
  const out = [];
  const walk = (dir, d) => {
    for (const sub of listDirs(dir)) {
      if (/rim\s*world/i.test(path.basename(sub))) out.push(sub);
      if (d > 1 && !/^(windows|\$recycle\.bin|system volume information|node_modules)$/i.test(path.basename(sub))) walk(sub, d - 1);
    }
  };
  for (const r of roots) walk(r, depth);
  return out;
}

/** Folders above (and next to) where this app runs, since the app is often kept inside the game's folder tree. */
function nearbyCandidates(starts) {
  const out = [];
  for (const start of starts.filter(Boolean)) {
    let dir = path.resolve(start);
    for (let i = 0; i < 6; i++) {
      out.push(dir, path.join(dir, 'RimWorld'), path.join(dir, 'Rimworld'));
      for (const sib of listDirs(dir)) if (/rim\s*world/i.test(path.basename(sib))) out.push(sib);
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return out;
}

/** Steam library folders from libraryfolders.vdf. */
function steamLibraries() {
  if (process.platform !== 'win32') return [];
  const out = [];
  for (const d of DRIVES) {
    for (const rel of ['Program Files (x86)\\Steam', 'Program Files\\Steam', 'Steam']) {
      try {
        const t = fs.readFileSync(path.join(d + rel, 'steamapps', 'libraryfolders.vdf'), 'utf8');
        for (const m of t.matchAll(/"path"\s+"([^"]+)"/g)) out.push(path.join(m[1].replace(/\\\\/g, '\\'), 'steamapps', 'common', 'RimWorld'));
      } catch {
        /* no Steam here */
      }
    }
  }
  return out;
}

/**
 * Given any folder the user points at, find the RimWorld install it means: the folder itself, a RimWorld folder inside it,
 * the parent (if they picked Data, Mods or similar), or a child that holds the game. Returns '' if none is found.
 */
function resolveGameDir(dir) {
  if (!dir) return '';
  const cands = [dir, path.join(dir, 'RimWorld'), path.join(dir, 'Rimworld'), path.dirname(dir), ...listDirs(dir)];
  for (const sub of listDirs(dir)) cands.push(...listDirs(sub).filter((x) => /rim\s*world/i.test(path.basename(x))));
  return cands.find(isGameDir) || '';
}

/** Parse `reg query ... /s` output into { path, exe } for each key whose gameName mentions RimWorld. */
function parseRegEntries(out) {
  const entries = {};
  let cur = null;
  for (const raw of String(out).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^HKEY_/i.test(line)) {
      cur = line;
      entries[cur] = {};
      continue;
    }
    const m = line.match(/^(\w+)\s+REG_\w+\s+(.*)$/);
    if (m && cur) entries[cur][m[1].toLowerCase()] = m[2].trim();
  }
  return Object.values(entries)
    .filter((e) => /rimworld/i.test(e.gamename || '') && e.path)
    .map((e) => ({ path: e.path, exe: e.exe || '' }));
}
const parseRegOutput = (out) => parseRegEntries(out).map((e) => e.path);

function registryPaths() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(
      'reg',
      ['query', 'HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games', '/s'],
      { maxBuffer: 1 << 24, windowsHide: true },
      (err, stdout) => resolve(err ? [] : parseRegEntries(stdout))
    );
  });
}

/** Every RimWorld install folder we can find (GOG registry, Steam libraries, common spots, folders named RimWorld, near this app). */
async function detectGog(extraStarts = []) {
  const found = new Set();
  const reg = await registryPaths();
  const cands = [
    ...reg.map((e) => e.path),
    ...steamLibraries(),
    ...commonCandidates(),
    ...nearbyCandidates(extraStarts),
    ...searchByName([...DRIVES, ...DRIVES.map((d) => d + 'Games'), ...DRIVES.map((d) => d + 'GOG Games')], 2),
  ];
  for (const p of cands) if (isGameDir(p)) found.add(path.normalize(p));
  return [...found];
}

module.exports = {
  isGameDir,
  configDir,
  modsConfigPath,
  readGameVersion,
  findExe,
  shortVersion,
  parseRegOutput,
  parseRegEntries,
  resolveGameDir,
  detectGog,
};
