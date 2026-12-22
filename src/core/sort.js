'use strict';
const { depsFor, loadAfterFor, aliasesOf } = require('./mods');
const { OFFICIAL_ORDER } = require('./modsconfig');

/**
 * Load-order sort modelled on RimSort / RimPy:
 *  1. mods that must load before core (loadBefore core, e.g. Harmony) and everything they need;
 *  2. core, then official DLC in canonical order;
 *  3. everything else as a topological order over modDependencies, loadAfter, loadBefore (and forceLoad*);
 *     among mods that are free to go, shallower mods (frameworks / libraries) come before deeper ones (patches and
 *     add-ons that sit on top of other mods), and ties are broken alphabetically by name, so the result is stable
 *     and does not depend on the order the list was in.
 * A dependency that is not active but has an active alternativePackageId is ordered against the alternative.
 * Returns { order, cycles }; mods that form a loop are appended in their original order.
 */
function sortMods(active, byId, gameVer) {
  const ids = [...new Set(active.map((s) => String(s).trim().toLowerCase()).filter(Boolean))];
  const set = new Set(ids);
  const idx = new Map(ids.map((id, i) => [id, i]));
  const rank = (id) => {
    const i = OFFICIAL_ORDER.indexOf(id);
    return i < 0 ? Infinity : i;
  };
  const nameOf = (id) => ((byId.get(id) && byId.get(id).name) || id).toLowerCase();

  const after = new Map(ids.map((id) => [id, new Set()])); // a -> mods that must come after a
  // an id in a rule may be written without the suffix RimWorld adds to Workshop copies (_steam), so match any spelling that is active
  const activeFor = (id) => aliasesOf(id).filter((x) => set.has(x));
  const addEdge = (a, b) => {
    for (const x of activeFor(a)) for (const y of activeFor(b)) if (x !== y) after.get(x).add(y);
  };
  for (const id of ids) {
    const m = byId.get(id);
    if (!m) continue;
    for (const d of depsFor(m, gameVer)) {
      if (activeFor(d.packageId).length) addEdge(d.packageId, id);
      else for (const alt of d.alternatives || []) addEdge(alt, id);
    }
    for (const a of loadAfterFor(m, gameVer)) addEdge(a, id);
    for (const b of m.loadBefore) addEdge(id, b);
  }

  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const bs of after.values()) for (const b of bs) indeg.set(b, indeg.get(b) + 1);
  const before = new Map(ids.map((id) => [id, new Set()]));
  for (const [a, bs] of after) for (const b of bs) before.get(b).add(a);

  // Mods that must load before official content go first, along with what they need.
  const pre = new Set();
  const queue = ids.filter((id) => rank(id) !== Infinity);
  while (queue.length) {
    for (const p of before.get(queue.pop())) {
      if (!pre.has(p)) {
        pre.add(p);
        queue.push(p);
      }
    }
  }

  // Depth = longest chain of mods that must come before this one (0 for a mod nothing constrains).
  const depth = new Map();
  const visiting = new Set();
  const depthOf = (id) => {
    if (depth.has(id)) return depth.get(id);
    if (visiting.has(id)) return 0; // loop: cut it here, the main pass reports it
    visiting.add(id);
    let d = 0;
    for (const p of before.get(id)) d = Math.max(d, depthOf(p) + 1);
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  ids.forEach(depthOf);

  const better = (a, b) => {
    if (pre.has(a) !== pre.has(b)) return pre.has(a);
    if (rank(a) !== rank(b)) return rank(a) < rank(b);
    if (depth.get(a) !== depth.get(b)) return depth.get(a) < depth.get(b);
    const na = nameOf(a);
    const nb = nameOf(b);
    if (na !== nb) return na < nb;
    return idx.get(a) < idx.get(b);
  };
  const order = [];
  const done = new Set();
  let cycles = [];
  while (order.length < ids.length) {
    let pick = null;
    for (const id of ids) {
      if (done.has(id) || indeg.get(id) > 0) continue;
      if (pick === null || better(id, pick)) pick = id;
    }
    if (pick === null) {
      // Only loops are left. Break the loop at the mod with the fewest unmet requirements and carry on,
      // so one bad pair of rules cannot leave the rest of the list unsorted.
      for (const id of ids) {
        if (done.has(id)) continue;
        if (pick === null || indeg.get(id) < indeg.get(pick) || (indeg.get(id) === indeg.get(pick) && better(id, pick))) pick = id;
      }
      if (!cycles.length) cycles = ids.filter((id) => !done.has(id)); // everything caught in or behind the loop
    }
    done.add(pick);
    order.push(pick);
    for (const b of after.get(pick)) indeg.set(b, indeg.get(b) - 1);
  }
  return { order, cycles };
}

module.exports = { sortMods };
