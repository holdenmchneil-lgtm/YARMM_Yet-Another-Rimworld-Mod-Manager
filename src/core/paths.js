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

/** The game executable inside the install folder (GOG and Steam both use RimWorldWin64.exe). */
function findExe(gameDir) {
  for (const n of ['RimWorldWin64.exe', 'RimWorldWin.exe']) {
    const p = path.join(gameDir || '', n);
    if (gameDir && fs.existsSync(p)) return p;
  }
  return '';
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

function gogCandidates() {
  if (process.platform !== 'win32') return [];
  const out = [];
  for (const d of 'CDEFG'.split('')) {
    out.push(`${d}:\\GOG Games\\RimWorld`);
    out.push(`${d}:\\Program Files (x86)\\GOG Galaxy\\Games\\RimWorld`);
    out.push(`${d}:\\Games\\GOG Games\\RimWorld`);
  }
  return out;
}

/** Parse `reg query ... /s` output, return install paths of keys whose gameName mentions RimWorld. */
function parseRegOutput(out) {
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
    .map((e) => e.path);
}

function registryPaths() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(
      'reg',
      ['query', 'HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games', '/s'],
      { maxBuffer: 1 << 24, windowsHide: true },
      (err, stdout) => resolve(err ? [] : parseRegOutput(stdout))
    );
  });
}

/** Returns every RimWorld install folder we can find that looks like a GOG (or any) install. */
async function detectGog() {
  const found = new Set();
  for (const p of [...(await registryPaths()), ...gogCandidates()]) {
    if (isGameDir(p)) found.add(path.normalize(p));
  }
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
  detectGog,
};
