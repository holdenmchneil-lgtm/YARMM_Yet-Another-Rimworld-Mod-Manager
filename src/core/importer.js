'use strict';
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const sanitize = (s) => String(s).replace(/[^\w .-]/g, '_').trim() || 'mod';

/** Copy a mod folder (must contain About/About.xml) into the game's Mods folder. */
function importFolder(src, modsDir) {
  if (!fs.existsSync(path.join(src, 'About', 'About.xml'))) throw new Error('That folder has no About/About.xml, so it is not a RimWorld mod.');
  const dest = path.join(modsDir, sanitize(path.basename(src)));
  fs.mkdirSync(modsDir, { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
  return { folder: dest };
}

/** Extract a mod zip into Mods/. Finds About/About.xml at the root or one folder down. Guards against zip-slip. */
function importZip(zipPath, modsDir, nameOverride = '') {
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  const unify = (e) => e.entryName.replace(/\\/g, '/');
  const abouts = entries.filter((e) => !e.isDirectory && /(^|\/)About\/About\.xml$/i.test(unify(e)));
  if (!abouts.length) throw new Error('No About/About.xml found in that zip.');
  abouts.sort((a, b) => unify(a).length - unify(b).length);
  const aboutName = unify(abouts[0]);
  const prefix = aboutName.slice(0, aboutName.length - 'About/About.xml'.length); // '' or 'ModName/'
  const folderName = nameOverride || (prefix ? prefix.split('/').filter(Boolean).pop() : path.basename(zipPath, path.extname(zipPath)));
  const dest = path.resolve(modsDir, sanitize(folderName));
  fs.mkdirSync(dest, { recursive: true });
  for (const e of entries) {
    const name = unify(e);
    if (!name.startsWith(prefix)) continue;
    const rel = name.slice(prefix.length);
    if (!rel) continue;
    const target = path.resolve(dest, rel);
    if (target !== dest && !target.startsWith(dest + path.sep)) continue; // zip-slip: skip anything escaping dest
    if (e.isDirectory) {
      fs.mkdirSync(target, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, e.getData());
    }
  }
  return { folder: dest };
}

module.exports = { importFolder, importZip };
