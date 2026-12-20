'use strict';
const fs = require('fs');
const path = require('path');

const OFFICIAL_ORDER = [
  'ludeon.rimworld',
  'ludeon.rimworld.royalty',
  'ludeon.rimworld.ideology',
  'ludeon.rimworld.biotech',
  'ludeon.rimworld.anomaly',
  'ludeon.rimworld.odyssey',
];

const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function liList(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  if (!m) return [];
  return [...m[1].matchAll(/<li>\s*([^<]*?)\s*<\/li>/g)].map((x) => unesc(x[1]).toLowerCase()).filter(Boolean);
}

/** Active mod ids from any XML text that has an <activeMods> block (ModsConfig.xml, shared lists). */
const parseActiveFromXml = (xml) => liList(xml, 'activeMods');

function readConfig(file) {
  if (!fs.existsSync(file)) return { exists: false, version: '', active: [], known: [] };
  const xml = fs.readFileSync(file, 'utf8');
  const v = xml.match(/<version>([^<]*)<\/version>/);
  return { exists: true, version: v ? v[1].trim() : '', active: liList(xml, 'activeMods'), known: liList(xml, 'knownExpansions') };
}

/** Core first, then official DLC in canonical order, then everything else in the order given. De-duplicated. */
function finalOrder(active) {
  const clean = [...new Set(active.map((s) => String(s).trim().toLowerCase()).filter(Boolean))];
  if (!clean.includes('ludeon.rimworld')) clean.unshift('ludeon.rimworld');
  const official = OFFICIAL_ORDER.filter((id) => clean.includes(id));
  return [...official, ...clean.filter((id) => !OFFICIAL_ORDER.includes(id))];
}

const block = (tag, ids) => `<${tag}>\n${ids.map((id) => `    <li>${esc(id)}</li>`).join('\n')}\n  </${tag}>`;

/**
 * Write the active list into ModsConfig.xml. Everything else in the file (version, knownExpansions)
 * is preserved. A .bak copy of the previous file is kept next to it. Returns the ids written.
 */
function writeConfig(file, active, { versionFallback = '' } = {}) {
  const ids = finalOrder(active);
  let out;
  if (fs.existsSync(file)) {
    fs.copyFileSync(file, file + '.bak');
    const xml = fs.readFileSync(file, 'utf8');
    const nl = xml.includes('\r\n') ? '\r\n' : '\n';
    const b = block('activeMods', ids);
    if (/<activeMods\s*\/>|<activeMods>[\s\S]*?<\/activeMods>/.test(xml)) {
      out = xml.replace(/<activeMods\s*\/>|<activeMods>[\s\S]*?<\/activeMods>/, b);
    } else {
      out = xml.replace('</ModsConfigData>', `  ${b}${nl}</ModsConfigData>`);
    }
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const dlc = ids.filter((id) => OFFICIAL_ORDER.includes(id) && id !== 'ludeon.rimworld');
    out =
      `<?xml version="1.0" encoding="utf-8"?>\n<ModsConfigData>\n` +
      (versionFallback ? `  <version>${esc(versionFallback)}</version>\n` : '') +
      `  ${block('activeMods', ids)}\n` +
      (dlc.length ? `  ${block('knownExpansions', dlc)}\n` : '') +
      `</ModsConfigData>\n`;
  }
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, out, 'utf8');
  fs.renameSync(tmp, file);
  return ids;
}

module.exports = { OFFICIAL_ORDER, readConfig, writeConfig, parseActiveFromXml, finalOrder };
