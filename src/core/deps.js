'use strict';
const { depsFor, workshopIdFromUrl } = require('./mods');

// Fallback Workshop ids for very common requirements whose About.xml has no steamWorkshopUrl.
const KNOWN_WORKSHOP = {
  'brrainz.harmony': '2009463077',
  'unlimitedhugs.hugslib': '818773962',
};

const isOfficial = (id) => id === 'ludeon.rimworld' || id.startsWith('ludeon.rimworld.');

/**
 * Which of a freshly installed mod's required mods still need downloading?
 * `about` is the parsed About.xml (see mods.parseAbout), installedPkgs / installedWs are Sets of
 * packageIds and Workshop ids already in the Mods folder.
 * Returns { queue: [{kind:'workshop', id, title, dep:true}], unresolved: [{packageId, displayName}] }.
 * "unresolved" are requirements we cannot fetch because no Workshop link is known.
 */
function findMissingDeps(about, gameVer, installedPkgs, installedWs) {
  const queue = [];
  const unresolved = [];
  const seen = new Set();
  for (const d of depsFor(about, gameVer)) {
    const pkg = d.packageId;
    if (!pkg || isOfficial(pkg) || installedPkgs.has(pkg) || seen.has(pkg)) continue;
    seen.add(pkg);
    const ws = workshopIdFromUrl(d.url) || KNOWN_WORKSHOP[pkg] || '';
    if (!ws) unresolved.push({ packageId: pkg, displayName: d.displayName || pkg });
    else if (!installedWs.has(ws)) queue.push({ kind: 'workshop', id: ws, title: d.displayName || pkg, dep: true });
  }
  return { queue, unresolved };
}

module.exports = { findMissingDeps, KNOWN_WORKSHOP, isOfficial };
