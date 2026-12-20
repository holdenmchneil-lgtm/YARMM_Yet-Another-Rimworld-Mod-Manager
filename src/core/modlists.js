'use strict';
const fs = require('fs');
const path = require('path');
const { parseActiveFromXml } = require('./modsconfig');

const safeName = (n) => String(n || '').trim().replace(/[^\w .-]/g, '_').slice(0, 80) || 'modlist';
const wsLink = (id) => `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`;

/**
 * A modlist is the same thing as a Workshop collection: an ordered list of mods.
 * Entries: { packageId, name, workshopId }. Entries that came from a collection start with an empty
 * packageId and are matched through workshopId once the mod is installed (see planList / fillPackageIds).
 */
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
        mods: mods.map((m) => ({ packageId: String(m.packageId || '').toLowerCase(), name: m.name || m.packageId || m.workshopId, workshopId: m.workshopId ? String(m.workshopId) : '' })),
      };
      fs.writeFileSync(file(name), JSON.stringify(list, null, 2));
      return list;
    },
    /** Save a Workshop collection's items as a modlist. */
    saveCollection(name, items) {
      return this.save(name, items.map((i) => ({ packageId: '', name: i.title || i.id, workshopId: i.id })));
    },
    remove(name) {
      fs.rmSync(file(name), { force: true });
    },
    exportTo(name, dest) {
      fs.copyFileSync(file(name), dest);
    },
    /** One Workshop link per line for every entry that has a Workshop id. */
    workshopLinks(name) {
      const l = this.get(name);
      const withId = l.mods.filter((m) => m.workshopId);
      return { text: withId.map((m) => wsLink(m.workshopId)).join('\n'), count: withId.length, skipped: l.mods.length - withId.length };
    },
    /** Accepts our JSON, any XML with <activeMods>, or a text file of Workshop ids/links. */
    importFrom(src) {
      const raw = fs.readFileSync(src, 'utf8');
      const base = path.basename(src, path.extname(src));
      if (raw.trimStart().startsWith('{')) {
        const j = JSON.parse(raw);
        if (!Array.isArray(j.mods)) throw new Error('Not a modlist file');
        return this.save(j.name || base, j.mods);
      }
      const ids = parseActiveFromXml(raw);
      if (ids.length) return this.save(base, ids.map((packageId) => ({ packageId, name: packageId, workshopId: '' })));
      const wsIds = require('./workshop').parseInput(raw);
      if (wsIds.length) return this.save(base, wsIds.map((id) => ({ packageId: '', name: id, workshopId: id })));
      throw new Error('No mods found in that file');
    },
  };
}

/**
 * Split a modlist into what is installed (in list order) and what is missing.
 * Entries match by packageId, or by workshopId through the byWorkshop map (workshopId -> mod).
 * `resolved` lists the workshopId -> packageId pairs discovered, so the stored list can be completed.
 */
function planList(list, byId, byWorkshop = new Map()) {
  const active = [];
  const missing = [];
  const resolved = [];
  for (const m of list.mods) {
    const id = String(m.packageId || '').toLowerCase();
    if (id && byId.has(id)) {
      active.push(id);
      continue;
    }
    const hit = m.workshopId && byWorkshop.get(String(m.workshopId));
    if (hit) {
      active.push(hit.packageId);
      resolved.push({ workshopId: String(m.workshopId), packageId: hit.packageId });
      continue;
    }
    missing.push(m);
  }
  return { active, missing, resolved };
}

/** Fill empty packageIds from resolved pairs. */
function fillPackageIds(list, resolved) {
  const map = new Map(resolved.map((r) => [r.workshopId, r.packageId]));
  return list.mods.map((m) => (!m.packageId && m.workshopId && map.has(String(m.workshopId)) ? { ...m, packageId: map.get(String(m.workshopId)) } : m));
}

module.exports = { createStore, planList, fillPackageIds };
