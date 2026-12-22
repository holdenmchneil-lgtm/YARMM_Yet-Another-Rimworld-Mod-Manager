'use strict';
const { OFFICIAL_ORDER } = require('./modsconfig');

const rank = (id) => OFFICIAL_ORDER.indexOf(id);

/** Put one official id into an active list in its canonical place (after the official content that comes before it). */
function insertOfficial(active, id) {
  const r = rank(id);
  let at = -1;
  active.forEach((x, i) => {
    const rx = rank(x);
    if (rx >= 0 && rx < r) at = i;
  });
  if (at < 0) {
    const j = active.findIndex((x) => rank(x) > r);
    at = j < 0 ? 0 : j;
  } else at += 1;
  active.splice(at, 0, id);
}

/**
 * Official content (Core and every installed DLC) is active unless the user turned it off by hand.
 * `installed` = official package ids found in the game folder, `disabled` = ids the user switched off.
 * Mods already placed before the official content are left where they are. Returns { active, added }.
 */
function ensureOfficial(active, installed, disabled = []) {
  const out = [...active];
  const have = new Set(out);
  const off = new Set(disabled);
  const added = [];
  for (const id of OFFICIAL_ORDER) {
    if (!installed.includes(id) || have.has(id) || off.has(id)) continue;
    insertOfficial(out, id);
    added.push(id);
  }
  return { active: out, added };
}

module.exports = { ensureOfficial, insertOfficial };
