'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');

const APPID = '294100'; // RimWorld
const STEAMCMD_ZIP = 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip';

const exeName = () => (process.platform === 'win32' ? 'steamcmd.exe' : 'steamcmd.sh');

/** Returns the steamcmd executable, downloading it from Valve on Windows if needed. */
async function ensureSteamCmd(dir, log = () => {}, override = '') {
  if (override) {
    if (!fs.existsSync(override)) throw new Error(`SteamCMD not found at ${override}`);
    return override;
  }
  const exe = path.join(dir, exeName());
  if (fs.existsSync(exe)) return exe;
  if (process.platform !== 'win32') {
    throw new Error('Automatic SteamCMD install is Windows-only for now. Install steamcmd yourself and set its path in Settings.');
  }
  fs.mkdirSync(dir, { recursive: true });
  log('Downloading SteamCMD from Valve...');
  const res = await fetch(STEAMCMD_ZIP);
  if (!res.ok) throw new Error(`SteamCMD download failed: HTTP ${res.status}`);
  new AdmZip(Buffer.from(await res.arrayBuffer())).extractAllTo(dir, true);
  return exe;
}

/** Interpret SteamCMD output lines. */
function parseLine(line, state) {
  let m = line.match(/Success\. Downloaded item (\d+)/i);
  if (m) state.ok.add(m[1]);
  m = line.match(/ERROR! Download item (\d+) failed \(([^)]*)\)/i);
  if (m) state.failed.set(m[1], m[2]);
}

/** Structured events from a SteamCMD output line: start | percent | ok | fail. */
function parseEvent(line) {
  let m;
  if ((m = line.match(/Success\. Downloaded item (\d+)/i))) return { type: 'ok', id: m[1] };
  if ((m = line.match(/ERROR! Download item (\d+) failed \(([^)]*)\)/i))) return { type: 'fail', id: m[1], reason: m[2] };
  if ((m = line.match(/Downloading item (\d+)/i))) return { type: 'start', id: m[1] };
  if ((m = line.match(/progress:\s*([\d.]+)/i))) return { type: 'percent', percent: Math.min(100, Number(m[1])) };
  return null;
}

function runOnce(exe, args, log) {
  return new Promise((resolve, reject) => {
    const state = { ok: new Set(), failed: new Map(), code: null };
    const child = spawn(exe, args, { windowsHide: true });
    let buf = '';
    const onData = (d) => {
      buf += d.toString();
      const lines = buf.split(/\r\n|\n|\r/);
      buf = lines.pop();
      for (const l of lines) {
        if (!l.trim()) continue;
        log(l);
        parseLine(l, state);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', reject);
    child.on('close', (code) => {
      if (buf.trim()) {
        log(buf);
        parseLine(buf, state);
      }
      state.code = code;
      resolve(state);
    });
  });
}

/**
 * Download Workshop items anonymously into contentDir/steamapps/workshop/content/294100/<id>.
 * SteamCMD updates itself on first run and may exit before downloading, so ids that report neither
 * success nor failure are retried once.
 */
async function downloadItems({ exe, contentDir, ids, log = () => {} }) {
  fs.mkdirSync(contentDir, { recursive: true });
  const build = (list) => {
    const a = ['+force_install_dir', contentDir, '+login', 'anonymous'];
    for (const id of list) a.push('+workshop_download_item', APPID, id);
    a.push('+quit');
    return a;
  };
  const ok = new Set();
  const failed = new Map();
  let todo = [...ids];
  for (let attempt = 0; attempt < 2 && todo.length; attempt++) {
    const r = await runOnce(exe, build(todo), log);
    r.ok.forEach((id) => ok.add(id));
    r.failed.forEach((reason, id) => failed.set(id, reason));
    todo = ids.filter((id) => !ok.has(id) && !failed.has(id));
    if (todo.length) log('SteamCMD ended before finishing, retrying...');
  }
  for (const id of todo) failed.set(id, 'no result from SteamCMD');
  return { ok: [...ok], failed: [...failed].map(([id, reason]) => ({ id, reason })) };
}

/** Copy a downloaded item into <game>/Mods/<id>, replacing any previous copy. */
function installFromContent(contentDir, modsDir, id) {
  const src = path.join(contentDir, 'steamapps', 'workshop', 'content', APPID, id);
  if (!fs.existsSync(src)) throw new Error(`Downloaded files for ${id} not found`);
  const dest = path.join(modsDir, id);
  fs.mkdirSync(modsDir, { recursive: true });
  fs.rmSync(dest, { recursive: true, force: true });
  try {
    fs.renameSync(src, dest); // same drive: instant, and no second copy is left behind
  } catch {
    fs.cpSync(src, dest, { recursive: true }); // different drive (or file locked): copy, then remove the staged copy
    fs.rmSync(src, { recursive: true, force: true });
  }
  const idFile = path.join(dest, 'About', 'PublishedFileId.txt');
  if (!fs.existsSync(idFile) && fs.existsSync(path.join(dest, 'About'))) fs.writeFileSync(idFile, id);
  return dest;
}

module.exports = { parseEvent, APPID, ensureSteamCmd, downloadItems, installFromContent, parseLine };
