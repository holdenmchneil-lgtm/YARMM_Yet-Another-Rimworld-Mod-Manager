'use strict';
const { depsFor, loadAfterFor } = require('./mods');
const { OFFICIAL_ORDER } = require('./modsconfig');

/**
 * Stable topological sort of an active list using dependencies, loadAfter and loadBefore.
 * Among mods that are free to go, official content goes first (in canonical order), then the
 * original order is kept. Explicit loadBefore wins, so Harmony (loadBefore core) can still go first.
 * Returns { order, cycles } where cycles lists ids that could not be ordered (appended in original order).
 */
function sortMods(active, byId, gameVer) {
  const ids = [...new Set(active.map((s) => String(s).trim().toLowerCase()).filter(Boolean))];
  const set = new Set(ids);
  const idx = new Map(ids.map((id, i) => [id, i]));
  const rank = (id) => {
    const i = OFFICIAL_ORDER.indexOf(id);
    return i < 0 ? Infinity : i;
  };

  const after = new Map(ids.map((id) => [id, new Set()])); // a -> mods that must come after a
  const addEdge = (a, b) => {
    if (a !== b && set.has(a) && set.has(b)) after.get(a).add(b);
  };
  for (const id of ids) {
    const m = byId.get(id);
    if (!m) continue;
    for (const d of depsFor(m, gameVer)) addEdge(d.packageId, id);
    for (const a of loadAfterFor(m, gameVer)) addEdge(a, id);
    for (const b of m.loadBefore) addEdge(id, b);
  }

  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const bs of after.values()) for (const b of bs) indeg.set(b, indeg.get(b) + 1);

  // Mods that must load before official content (e.g. Harmony, loadBefore core) go first, then core/DLC, then the rest.
  const before = new Map(ids.map((id) => [id, new Set()]));
  for (const [a, bs] of after) for (const b of bs) before.get(b).add(a);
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
  const better = (a, b) => {
    if (pre.has(a) !== pre.has(b)) return pre.has(a);
    return rank(a) !== rank(b) ? rank(a) < rank(b) : idx.get(a) < idx.get(b);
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
      cycles = ids.filter((id) => !done.has(id));
      order.push(...cycles);
      break;
    }
    done.add(pick);
    order.push(pick);
    for (const b of after.get(pick)) indeg.set(b, indeg.get(b) - 1);
  }
  return { order, cycles };
}

module.exports = { sortMods };
