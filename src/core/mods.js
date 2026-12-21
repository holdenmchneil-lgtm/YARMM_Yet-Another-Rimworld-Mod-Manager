'use strict';
const fs = require('fs');
const path = require('path');
const { XMLParser } = require('fast-xml-parser');

// parseTagValue:false keeps "1.10" a string instead of becoming the number 1.1
const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true });

const arr = (x) => (x == null || x === '' ? [] : Array.isArray(x) ? x : [x]);
const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();
const text = (x) => (typeof x === 'string' ? x.trim() : x && typeof x === 'object' && '#text' in x ? String(x['#text']).trim() : '');
const normVer = (v) => {
  const m = String(v).match(/(\d+\.\d+)/);
  return m ? m[1] : null;
};

const liStrings = (node) => arr(node && node.li).map(text).filter(Boolean);
const liDeps = (node) =>
  arr(node && node.li)
    .filter((li) => li && typeof li === 'object')
    .map((li) => ({
      packageId: norm(li.packageId),
      displayName: text(li.displayName),
      url: text(li.steamWorkshopUrl) || text(li.downloadUrl),
      alternatives: liStrings(li.alternativePackageIds).map(norm),
    }))
    .filter((d) => d.packageId);

function byVersion(node, fn) {
  const out = {};
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      const ver = normVer(k);
      if (ver) out[ver] = fn(v);
    }
  }
  return out;
}

/** Parse About.xml text into a plain object. Returns null if it is not a ModMetaData file. */
function parseAbout(xml) {
  const doc = parser.parse(xml);
  const m = doc && doc.ModMetaData;
  if (!m || typeof m !== 'object') return null;
  const authors = liStrings(m.authors);
  return {
    name: text(m.name),
    author: text(m.author) || authors.join(', '),
    packageId: norm(text(m.packageId)),
    description: text(m.description),
    url: text(m.url),
    supportedVersions: liStrings(m.supportedVersions).map(normVer).filter(Boolean),
    dependencies: liDeps(m.modDependencies),
    dependenciesByVersion: byVersion(m.modDependenciesByVersion, liDeps),
    loadAfter: [...liStrings(m.loadAfter), ...liStrings(m.forceLoadAfter)].map(norm),
    loadAfterByVersion: byVersion(m.loadAfterByVersion, (n) => liStrings(n).map(norm)),
    loadBefore: [...liStrings(m.loadBefore), ...liStrings(m.forceLoadBefore)].map(norm),
    incompatibleWith: liStrings(m.incompatibleWith).map(norm),
  };
}

/** Dependencies / loadAfter that apply to a given game version ("1.5"). */
function depsFor(mod, gameVer) {
  return [...mod.dependencies, ...((mod.dependenciesByVersion || {})[gameVer] || [])];
}
function loadAfterFor(mod, gameVer) {
  return [...mod.loadAfter, ...((mod.loadAfterByVersion || {})[gameVer] || [])];
}

function readWorkshopId(modDir) {
  try {
    const t = fs.readFileSync(path.join(modDir, 'About', 'PublishedFileId.txt'), 'utf8').trim();
    return /^\d+$/.test(t) ? t : '';
  } catch {
    return '';
  }
}

function scanDir(root, defaultSource) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = path.join(root, e.name);
    const aboutFile = path.join(dir, 'About', 'About.xml');
    if (!fs.existsSync(aboutFile)) continue;
    let about;
    try {
      about = parseAbout(fs.readFileSync(aboutFile, 'utf8'));
    } catch {
      about = null;
    }
    if (!about) continue;
    let workshopId = readWorkshopId(dir);
    if (!workshopId && defaultSource !== 'official' && /^\d{6,}$/.test(e.name)) workshopId = e.name;
    out.push({
      ...about,
      name: about.name || e.name,
      folder: dir,
      folderName: e.name,
      workshopId,
      source: defaultSource === 'official' ? 'official' : workshopId ? 'workshop' : 'local',
      valid: !!about.packageId,
    });
  }
  return out;
}

/** All mods the game can see: official content under Data/, everything under Mods/. */
function scanMods(gameDir) {
  return [...scanDir(path.join(gameDir, 'Data'), 'official'), ...scanDir(path.join(gameDir, 'Mods'), 'mods')];
}

function indexById(mods) {
  const map = new Map();
  for (const m of mods) if (m.packageId && !map.has(m.packageId)) map.set(m.packageId, m);
  return map;
}

// Handles steam://url/CommunityFilePage/<id> (what About.xml usually has) and ...filedetails/?id=<id>
const workshopIdFromUrl = (url) => {
  const m = String(url || '').match(/CommunityFilePage\/(\d+)/i) || String(url || '').match(/[?&]id=(\d+)/);
  return m ? m[1] : '';
};

/** Problems with an active list: not installed, missing dependencies, version mismatch, duplicates. */
function validate(active, byId, gameVer, allMods = []) {
  const issues = [];
  const set = new Set(active.map(norm));
  for (const id of set) {
    const m = byId.get(id);
    if (!m) {
      issues.push({ level: 'error', id, msg: `${id} is active but not installed` });
      continue;
    }
    if (gameVer && m.source !== 'official' && m.supportedVersions.length && !m.supportedVersions.includes(gameVer)) {
      issues.push({ level: 'warn', id, msg: `${m.name} does not list support for ${gameVer} (supports ${m.supportedVersions.join(', ')})` });
    }
    for (const d of depsFor(m, gameVer)) {
      if (!set.has(d.packageId) && !(d.alternatives || []).some((a) => set.has(a))) {
        issues.push({
          level: 'error',
          id,
          msg: `${m.name} needs ${d.displayName || d.packageId}, which is not active`,
          fix: { packageId: d.packageId, workshopId: workshopIdFromUrl(d.url) },
        });
      }
    }
  }
  const seen = new Map();
  for (const m of allMods) {
    if (!m.packageId) continue;
    if (seen.has(m.packageId)) {
      issues.push({ level: 'warn', id: m.packageId, msg: `${m.packageId} is installed twice (${seen.get(m.packageId)} and ${m.folderName})` });
    } else seen.set(m.packageId, m.folderName);
  }
  return issues;
}

module.exports = { parseAbout, scanMods, indexById, validate, depsFor, loadAfterFor, workshopIdFromUrl, norm, normVer };
