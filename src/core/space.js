'use strict';

/**
 * Is there enough free disk space for a download?
 * required: bytes of mods still to download, largest: biggest single item,
 * free: free bytes on the game drive, freeStaging: free bytes where SteamCMD stages downloads.
 * Staging holds about one item at a time (items are moved into Mods as soon as they finish), so it only needs
 * room for the largest item, twice over to be safe. If staging shares the game drive, both needs add up.
 * A 10% margin is added to the required size because Workshop sizes are approximate.
 */
function spaceVerdict({ required = 0, largest = 0, free = null, freeStaging = null, sameDrive = true } = {}) {
  const need = Math.ceil(required * 1.1);
  if (free != null) {
    const want = sameDrive ? need + largest : need;
    if (want > free) return { ok: false, shortBy: want - free, where: 'game' };
  }
  if (!sameDrive && freeStaging != null && largest * 2 > freeStaging) return { ok: false, shortBy: largest * 2 - freeStaging, where: 'staging' };
  return { ok: true, shortBy: 0, where: '' };
}

module.exports = { spaceVerdict };
