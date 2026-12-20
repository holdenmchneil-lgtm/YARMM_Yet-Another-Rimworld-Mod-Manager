'use strict';
const fs = require('fs');
const path = require('path');
const { parseActiveFromXml } = require('./modsconfig');

const safeName = (n) => String(n || '').trim().replace(/[^\w .-]/g, '_').slice(0, 80) || 'modlist';

/** Saved modlists live as one JSON file each: { name, saved, mods: [{packageId, name, workshopId}] } */
function createStore(dir) {
  const file = (name) => path.join(dir, `${safeName(name)}.json`);
  return {
    list() {
      if (!fs.existsSync(dir)) return [];
      return fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => {
          try {
            const l = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
            return { name: l.name, saved: l.saved, count: l.mods.length };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    get(name) {
      return JSON.parse(fs.readFileSync(file(name), 'utf8'));
    },
    save(name, mods) {
      fs.mkdirSync(dir, { recursive: true });
      const list = {
        name: String(name).trim(),
        saved: new Date().toISOString(),
        mods: mods.map((m) => ({ packageId: m.packageId, name: m.name || m.packageId, workshopId: m.workshopId || '' })),
      };
      fs.writeFileSync(file(name), JSON.stringify(list, null, 2));
      return list;
    },
    remove(name) {
      fs.rmSync(file(name), { force: true });
    },
    exportTo(name, dest) {
      fs.copyFileSync(file(name), dest);
    },
    /** Accepts our JSON, or any XML with an <activeMods> block (ModsConfig.xml, shared lists). */
    importFrom(src) {
      const raw = fs.readFileSync(src, 'utf8');
      const base = path.basename(src, path.extname(src));
      let list;
      if (raw.trimStart().startsWith('{')) {
        const j = JSON.parse(raw);
        if (!Array.isArray(j.mods)) throw new Error('Not a modlist file');
        list = { name: j.name || base, mods: j.mods };
      } else {
        const ids = parseActiveFromXml(raw);
        if (!ids.length) throw new Error('No active mods found in that file');
        list = { name: base, mods: ids.map((packageId) => ({ packageId, name: packageId, workshopId: '' })) };
      }
      return this.save(list.name, list.mods);
    },
  };
}

/** Split a modlist into what is installed (in list order) and what is missing. */
function planList(list, byId) {
  const active = [];
  const missing = [];
  for (const m of list.mods) {
    const id = String(m.packageId).toLowerCase();
    if (byId.has(id)) active.push(id);
    else missing.push(m);
  }
  return { active, missing };
}

module.exports = { createStore, planList };
