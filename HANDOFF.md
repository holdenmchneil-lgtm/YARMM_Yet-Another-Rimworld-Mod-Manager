# HANDOFF: RimWorld Mod Manager (milestone 1, MVP)

Single handoff file. If you are a new model/session picking this up, read this file and replace it (do not add a second one) at the next milestone.

## Goal (from the user)
A quick Windows desktop app that downloads, enables/disables mods and modlists for RimWorld, manages a **GOG** install, searches mods with the normal filters, pulls from **all sources** (Steam Workshop, GitHub, Ludeon forums, Nexus), and **cross-checks** which platforms each mod exists on (e.g. Mod A on all, Mod B only on Ludeon forums + Nexus).

## Decisions already made
- Electron, vanilla JS renderer, CommonJS, no bundler. Windows is the target.
- Workshop downloads: **SteamCMD with anonymous login** (`+login anonymous +workshop_download_item 294100 <id>`), then copy into `<game>/Mods/<id>`. SteamCMD is auto-downloaded from Valve on Windows (path overridable in Settings).
- GOG has no Steam client, so no Steam subscriptions are used; we write `Config/ModsConfig.xml` directly.
- Core logic is plain Node under `src/core` with no Electron imports so it can be unit tested anywhere.

## Status
| Area | State |
|---|---|
| GOG detection (registry + common folders), manual folder picker | built, **untested on Windows** (registry parser is unit tested on a fixture) |
| Scan mods (About.xml, PublishedFileId.txt, Data/ official content) | built, tested |
| Read/write ModsConfig.xml (keeps version/knownExpansions, .bak backup, core/DLC first) | built, tested |
| Auto-sort (dependencies, loadAfter, loadBefore, Harmony-before-core) + validation (missing deps with Workshop id, version mismatch, duplicates) | built, tested |
| Modlists (save/load/export/import JSON, import from any XML with `<activeMods>`) + "download missing" on load | built, tested (UI untested) |
| Import local zip/folder (zip-slip guarded) | built, tested |
| Steam Workshop search (sort, period, game version, type) + collection import + download by id/URL | built, parsers tested **only against fixtures**; live markup unverified (see below) |
| SteamCMD download + install | built, **never run** (needs Windows) |
| GitHub search + install latest release/branch zip | built, search verified live, install untested |
| Cross-source badges (Steam/GitHub/Forums/Nexus) from About.xml `<url>`, description links, workshopId; "Look on GitHub" button; availability filter in Library | built, tested |
| **Ludeon forums search/download** | **NOT built** |
| **Nexus Mods search/download** | **NOT built** |
| Electron UI (renderer, IPC) | written, syntax checked only, **never launched** (no Electron binary/GUI in the build sandbox) |

## Layout
```
main.js                 Electron main: settings, IPC handlers (all return {data}|{error})
preload.js              exposes window.api.call(channel,...args) and api.onLog
renderer/               index.html, styles.css, renderer.js (tabs: Library, Modlists, Browse, Settings)
src/core/paths.js       config dir, GOG detection, game version
src/core/mods.js        About.xml parsing, scan, validate (parseTagValue:false keeps "1.10" a string)
src/core/modsconfig.js  ModsConfig.xml read/write, OFFICIAL_ORDER, finalOrder
src/core/sort.js        stable topological sort
src/core/modlists.js    JSON modlist store, planList
src/core/importer.js    zip/folder import (importZip(zip, modsDir, nameOverride))
src/core/steamcmd.js    ensureSteamCmd, downloadItems (retries once: first run self-updates), installFromContent
src/core/workshop.js    URL builder, HTML parsers (cheerio), collection parser, id parser
src/core/sources.js     detectLinks (cross-source), GitHub search/install, similar()
test/core.test.js       17 node:test tests (`npm test`)
```

## Run
```
npm install
npm start          # launches Electron
npm test
```
Packaging (not set up): add `electron-builder` and a `build` config for a Windows portable/NSIS target.

## First things to do on a Windows machine (nothing below has been run)
1. `npm start`; confirm the window opens and GOG detection finds the install (else pick the folder containing `Data` and `Mods`).
2. Close RimWorld, Apply a small list, launch the game, confirm the list is honoured. A `ModsConfig.xml.bak` is written first.
3. Download one Workshop mod. **Verify anonymous SteamCMD actually serves RimWorld items.** If it returns "Failure"/no subscription, add an authenticated login option (Steam username + Steam Guard) in `steamcmd.js` `build()`.
4. Open Browse. **Verify the Workshop parser returns tiles.** I could not read Steam's raw HTML in the build sandbox. `parseBrowse` expects `.workshopItem`, `a.ugc|a.item_link`, `.workshopItemTitle`, `.workshopItemAuthorName a`, `img.workshopItemPreviewImage`, and falls back to scanning `filedetails/?id=` links. The page text confirmed: 30 per page, "N entries matching filters", type tags Mod/Translation/Scenario, version tags up to 1.7. Fix selectors against the real DOM if empty.

## Known gaps / next milestones
1. **Ludeon forums provider** (SMF forum, mod releases boards; search likely needs login, so consider scraping board listings or Google-style site search). Add `src/core/` provider + a `wsSource` option. Downloads are usually attachments or external links, so likely "open topic" first, install later.
2. **Nexus provider.** Needs a user API key (add Settings field). Nexus downloads for non-Premium users must go through the website, so likely search/link only.
3. Real cross-source matching: today it is link-based (About.xml `url`/description) plus an on-demand GitHub name search (`similar()` is loose and can return noisy hits, top result is usually right). Better: search every provider by packageId/name and store a matrix per mod; cache results in userData.
4. Missing Workshop filters: "Required DLC", "Show incompatible items", "Filter by Date" beyond the trending period. Steam's query parameter names for these are unverified, so inspect the real filter form.
5. Mod update checking (Workshop `time_updated` via `ISteamRemoteStorage/GetPublishedFileDetails` needs no key) and an "Update all" button.
6. Per-mod incompatibility warnings (`incompatibleWith` is already parsed but not validated), save-game mod list matching.
7. Handoff rule: user wants a handoff doc at every build stage, as one file replacing the previous one.

## Gotchas learned
- About.xml workshop URLs look like `steam://url/CommunityFilePage/<id>`, not `?id=`. Both are handled.
- `fast-xml-parser` must use `parseTagValue:false` or `1.10` becomes `1.1`.
- Electron has no `window.prompt()`; the UI uses a `<dialog>` (`askText`). In that form, put the OK button first in DOM order so Enter submits OK.
- `node --test test/` fails on Node 22; the script uses `test/*.test.js`.
- Harmony has `loadBefore ludeon.rimworld`, so the sorter must not force official content first; it prefers predecessors of official content, then official, then original order.
