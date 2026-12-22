# HANDOFF (single file, replaced each milestone)

Repo: https://github.com/holdenmchneil-lgtm/YARMM_Yet-Another-Rimworld-Mod-Manager (PUBLIC since v0.2.6, branch master). Local folder: E:\Games\Rimworld\modmanager\rimworld-modmgr (folder name is only local).

## Dependency/CI state (Dec 22, v0.2.8)
- `npm audit` = 0 vulnerabilities. package.json: electron ^45.8.2 (supersedes the Dependabot Electron 42 PR; close it), fast-xml-parser ^5.12.1, and an `overrides` block: parse5 ^8.1.1 and css-what ^8.1.0 (under cheerio 1.2.0, which still pins vulnerable ones) plus tar ^8.0.2, minimatch ^11.0.2, plist ^5.0.1, semver ^7.8.6 (under electron-builder 26.18, dev tooling only, never shipped). Overrides force majors the parents did not declare, so they are a deliberate workaround: when electron-builder/cheerio release versions that depend on patched ranges, delete the matching override. Do NOT run `npm audit fix --force` (it wants to downgrade electron-builder to 24 and cheerio to 0.22).
- Verified in sandbox: `npm ci`, 46 tests pass, `electron-builder --linux dir` produces app.asar with the overrides (same as without), Electron 45 starts headless under Xvfb. NOT verified: the real Windows `npm run dist` (NSIS + portable), a real window, live Steam pages with parse5 8 / css-what 8. If the GitHub release build fails after v0.2.8, first remove the tar/minimatch/plist/semver overrides (build tool only); if Workshop browsing breaks, remove the parse5/css-what overrides. Then `npm install`.
- master also has Dependabot bumps (adm-zip 0.6.1, electron-builder 26.18) and CodeQL autofixes (main.js `description` escaping, exact-host check in test, `permissions: contents: read` in ci.yml). NEVER overwrite the user's package.json/lock with older copies; this working copy is synced to master.

## Milestone 13 (v0.2.6)
- Publisher/author is `BubbaNak-LLM (holdenmchneil-lgtm)` (package.json `author`, `build.copyright`, LICENSE). It is only file/installer metadata: the exes are still unsigned, so SmartScreen can still warn. Repo is now public.
- Standing rule from the user: every change updates README (features, text) AND the README changelog, and Claude bumps the version itself.

## Milestone 12 (v0.2.5)
- Official content (Core + installed DLC) is on by default at all times: `ensureOfficial` in `src/core/official.js`, called through IPC `mods:withOfficial` on library load, when loading a modlist/collection, and when enabling an official mod. Only a manual disable (the - button) turns one off; that is remembered in settings.json as `disabledOfficial` (`official:set`). "Disable all" and bulk disable never touch official content.
- `writeConfig`/`finalOrder` (`src/core/modsconfig.js`) no longer force Core and DLC to the top or add Core: the order given is written exactly, so mods with loadBefore core stay before it. If Core is off, the Problems panel shows an error.
- README rewritten for GitHub (icon, features, download link, LLM/open-source note, changelog); MIT `LICENSE` added. Keep the README changelog updated with each release.
- Tests: 46 passing.

## Milestone 11 (, v0.2.4; v0.2.3 failed CI on a Windows case-sensitivity test, fixed)
- Library search (`#libFilter`) now filters BOTH Active and Available (name, author, id). Select-all acts on what is shown.
- Game folder/exe detection rewritten (`src/core/paths.js`): `findExe` reads GOG `goggame-*.info` primary play task, then RimWorldWin64.exe/RimWorldWin.exe (case-insensitive), then any .exe with a sibling `<name>_Data` folder, then any non-uninstaller .exe containing "rimworld". `resolveGameDir` accepts the install folder, a parent, a child, or Data/Mods (used by `settings:set`). `detectGog` now also checks the GOG registry (path + exe), Steam `libraryfolders.vdf`, common spots on every drive, folders named like RimWorld up to 2 levels under each drive/Games/GOG Games, and folders around where YARMM itself runs.
- Sorter: ids match `_steam` spellings; a load-order loop no longer leaves the rest unsorted (loop is broken at the least-constrained mod, all affected mods are reported in `cycles`).
- Validation (`validate` in `src/core/mods.js`) now returns `kind` per issue: core missing, missing-mod, dependency, conflict (incompatibleWith), order (load after/before violations, with `fix.sort`), version, duplicate. Library has a Problems panel above the lists (grouped, click a message to jump to the mod, "Auto-sort now" for order), and the header status shows error/warning counts.
- Tests: 45 passing. Not verified on a real install: detection on the user's machine, the order checks against a real 240-mod list.

## Milestone 9 (includes the full rename to YARMM)
- Renamed to YARMM - Yet Another Rimworld Mod Manager (window title, header, README, package productName). npm package name is `yarmm`; settings, modlists and SteamCMD live in `%APPDATA%\YARMM` (the old `%APPDATA%\rimworld-modmgr` folder is no longer used and can be deleted; settings must be re-entered). SteamCMD staging folder is `_yarmm_staging` next to the game folder.
- Release pipeline: `electron-builder` config in package.json (`npm run dist` -> `dist/YARMM-<ver>-portable.exe` + `YARMM-Setup-<ver>.exe`, unsigned). `.github/workflows/ci.yml` runs tests on push/PR; `.github/workflows/release.yml` builds and publishes a GitHub Release when a `v*` tag is pushed. Version is 0.2.6 (the v0.2.0 release build failed: `${target}` is not a valid electron-builder macro, fixed with per-target artifactName). NOT run yet (sandbox is Linux with no GitHub Actions), so the first tag push is the real test. `.gitignore` added (node_modules, dist).
- App icon: `YARMM-Icon.png` (1024px source, transparent corners) -> `build/icon.ico` (16-256) for the exe/installer (`build.win.icon`) and `build/icon.png` for the window (`main.js`). Regenerate both from the PNG if the art changes.
- Collection detail never shows Subscribers (filtered in `collectionDetail`).
- Mac version: NOT built. Notes: electron-builder `--mac` on a macos-latest runner; GOG/Steam detection in `src/core/paths.js` is Windows registry based; Mac ModsConfig is `~/Library/Application Support/RimWorld/Config`; game is an .app bundle (`Contents/MacOS/RimWorldMac`); SteamCMD needs the osx tarball + `steamcmd.sh` in `src/core/steamcmd.js`; `driveRoot` in main.js is Windows-specific; unsigned apps hit Gatekeeper (right-click Open) unless notarized ($99/yr Apple Developer account); needs a Mac tester.

## Milestone 8
- Collection/mod details: star rating + ratings count scraped from the item page (`pageRating`/`parseRatingPage` in workshop.js; selectors `.fileRatingDetails img`, `.numRatings` are UNVERIFIED live; hidden if unreadable). Contents list has a search box (`contentsBlock` in renderer.js), also used for saved lists.
- Modlists (Workshop collections) tab: Exclude DLC filter removed (Steam's own filter does not work). It remains on Browse mods.
- Library: checkboxes with shift-click ranges, Select all, "Enable selected", "Disable selected", "Enable all (N)" (acts on the filtered Available list; confirms above 20). Core/official DLC are never bulk-disabled.
- Sorter rewritten (`src/core/sort.js`) after RimSort/RimPy: pre-core mods, core+DLC, then topological order by depth (frameworks before patches) with alphabetical tie-break, so result is independent of input order. Reads `forceLoadBefore/After` and `alternativePackageIds` (also satisfies the missing-dependency check).
- Tests: 41 passing. Not covered: community sort rules (RimSort loadTop/loadBottom database), incompatibleWith.

## Milestone 7
- Collection hover tile and detail show Favorited (not Subscribers; Steam reports none for collections). `preview()` returns `favorites`.
- Detail dialog: description now above Contents; fixed literal "null" text (replaceChildren stringified nulls); dialog is 80vw x 80vh, contents in columns, description capped at 38vh.
- Collections browser: game version filter (`#clVersion`, sends `requiredtags[0]`), also applied to the Most popular pool and its cache key.
- Tests: 39 passing. Steam-facing behaviour still unverified live.

## Milestone 6
Changes:
- DLC exclude now sends Steam's real parameter `excluded_appids_required_for_use[]=<DLC appid>` (was `excludedtags`, which did nothing). `DLC_APPIDS` in `src/core/workshop.js`. Anomaly 2380740 and Odyssey 3022790 are confirmed from Steam's own URL. Royalty 1149640, Ideology 1392840 and Biotech 1826140 are from memory and UNVERIFIED. The user reports Steam's own collections filter does not seem to work, so this may have no effect on collections even though the request is identical to Steam's.
- "Most popular" for collections is ranked by us (`popularCollections` in workshop.js): pool of up to 5 Steam pages (150 items, sequential, 10 min cache). All time uses the `toprated` source. A time frame uses `lastupdated` and keeps items updated inside the window. Each item is enriched via GetPublishedFileDetails (`lifetime_favorited`). Score = (stars, 3 if unknown) * log10(1 + favorites). Text searches keep Steam's ordering.
- Star rating is parsed from the tile's `img.fileRating` src with `starRating()`. The filename format is UNVERIFIED (null if it does not match). Cards show stars and favorites via `statLine`.
- Manual game executable: Settings > Game executable (Browse / Auto-detect). Stored as `exePath` in settings.json. `game:launch` uses it if it exists, otherwise `findExe`. `settings:get` returns `detectedExe`.
- Tests: 39 passing.

Still unverified live (the build sandbox cannot reach Steam): SteamCMD download path and output wording, anonymous login for RimWorld, Steam API shapes, collection browse markup, `toprated` sort value, DLC filter params, star image filename, launch button, GOG detection.

Next ideas: speed options (bigger batches, parallel SteamCMD, per-item checkboxes in the collection dialog), Ludeon forums and Nexus providers, update checking, incompatibleWith validation, packaging.

## Milestone 5 (this one): DLC exclude, Steam-style collection sorts, hover preview
- **Exclude DLC** multi-select (`#wsDlc`, `#clDlc`; Royalty, Ideology, Biotech, Anomaly, Odyssey) on Browse mods (Workshop only, hidden for GitHub) and Workshop collections. Sent as Steam `excludedtags[i]` in `workshop.buildUrl`. **Unverified live**: the tag names come from the Required DLC list on the RimWorld workshop page and `excludedtags` is the parameter I believe Steam uses. If ticking a box changes nothing or empties the list, check the real filter form's parameter names.
- **Collection sorts** (`workshop.COLLECTION_SORTS`): Top rated (all time) = `browsesort=toprated`, Most popular = `trend` with the time-frame select (`days`), Most recent, Last updated. Browse mods also gained "Top rated (all time)" and "Most popular" is the new label for `trend`. `toprated` is the sort value I believe Steam uses (unverified).
- **Hover preview tile** (`#hoverTile`, `attachHover`/`showHover`/`renderHover` in renderer.js): 350 ms dwell, then `workshop:preview` -> `workshop.preview(id)` (cached, max 200). Collections show description, "Contains N items" with up to 9 thumbnails and a "+N" tile, and "Has N linked collections" (children with `filetype` 2) with thumbnails. Mods show description, subscribers/size/updated and tags. GitHub cards use data already on the card. Costs about 3 Steam API calls per new collection hover, none when cached.

## Milestone 4: page sizes, disk-space check, staging
- **Per-page choice 10/20/50/100** on Browse mods and Workshop collections (`#wsPer`, `#clPer`, remembered in localStorage, default 20). Steam always serves 30 per page and its page-size parameter is undocumented, so `workshop.search` builds any size from Steam's 30-item pages (sequential requests, 5-minute in-memory page cache). GitHub uses its native `per_page` (max 100; only the first 1000 results exist).
- **Disk space** shown for collections and saved lists in the detail dialog, in the "Download all" button (confirm if short) and in the "Load list" confirm: `space:forIds` (main.js) sums Workshop `file_size` for items not yet installed, reads free bytes with `fs.statfsSync` for the game drive and the staging drive, and `src/core/space.js` `spaceVerdict` decides (10% margin; same-drive staging adds the largest item). Sizes are approximate; requirements discovered later are not counted.
- **Staging**: SteamCMD now stages in `<parent of game folder>\_yarmm_staging` (same drive as the game; falls back to app data if not writable). `installFromContent` moves the finished mod into `Mods` (rename; copy+delete across drives) so no second copy is left. After each batch `afterBatch` deletes SteamCMD's `appworkshop_294100.acf` so it does not believe moved items are still staged. **Unverified against real SteamCMD**: if re-downloading an already-downloaded mod reports success but installs nothing, look here first.
- Speed ideas offered to the user, not implemented (awaiting choice): larger SteamCMD batches (currently 25), 2-3 parallel SteamCMD sessions with separate staging dirs (watch for Steam login rate limits), choose-which-items checkboxes in the collection dialog, antivirus exclusion (security trade-off), network-side tips.

## Milestone 3: download queue, required mods, progress UI
User priority order: (1) downloads auto-fetch required mods (Harmony etc.), (2) downloads queue instead of blocking, (3) mod's download button shows "Downloading…", (4) progress bar top right with the mod being downloaded, (5) SteamCMD console moved to Settings. All five are built and unit tested with fake downloaders (`test/core.test.js`); **none of the UI has been run on Windows yet**.
- `src/core/queue.js` `DownloadQueue` lives in the Electron main process, so the renderer never blocks. States: queued -> downloading -> installing -> done | failed. Workshop items are batched into one SteamCMD run; GitHub installs run one at a time. Events `update` / `idle` go to the renderer (`queue:update`, `queue:idle`). A new session (nothing in flight) clears old finished items.
- Required mods: after each install `inspect(folder)` (main.js) parses the installed mod's About.xml, and `src/core/deps.js` `findMissingDeps` returns missing requirements (skips official `ludeon.rimworld*`, installed packageIds and installed Workshop ids). Workshop id comes from `steamWorkshopUrl` in the dependency, else the small `KNOWN_WORKSHOP` map (Harmony, HugsLib). Added to the queue with `dep:true`, so requirements of requirements are followed. Requirements with no known Workshop link become `warnings` (shown in the queue panel and a toast).
- Renderer: `dlButton(kind,id,title)` buttons repaint from queue state (Download / Queued / Downloading… / Retry / Reinstall). Top-right bar `#dlbar` shows the current mod and finished/total; click it for `#queuePanel` (cancel queued, retry failed, clear finished). Bar fraction uses SteamCMD `progress:` lines if present, otherwise per-item counts. Done-only sessions auto-clear after 6 s.
- SteamCMD console `<pre id="log">` is now in Settings.
- Unverified on a real machine: SteamCMD output wording (`Downloading item N`, `Success. Downloaded item N`), whether `progress:` lines appear for workshop items, and anonymous login serving RimWorld items.

## Status (user confirmed on Windows: app launches; GitHub and Steam Workshop results load)
| Area | State |
|---|---|
| GOG detection, manual folder pick | built; user has run the app, detection outcome not reported |
| Scan mods, ModsConfig read/write, auto-sort, validation, import zip/folder | built, unit tested |
| Modlists save/load/export/import (JSON, ModsConfig XML, text file of Workshop ids), collection interchange, copy Workshop links | built, unit tested (UI not exercised) |
| Browse mods: Steam Workshop (sort, period, version, type) + GitHub search; download by id/URL | works live per user |
| Workshop collections browser (Modlists tab, `section=collections`) + open collection by URL | built, **unverified** (parser falls back to generic links) |
| Detail dialog for Workshop items/collections (Steam Web API `GetPublishedFileDetails`, `GetCollectionDetails`, no key), GitHub (repo + README), installed mods (About.xml + Preview.png), saved lists | built; Steam API calls **unverified live** (build sandbox cannot reach Steam hosts), unit tested only with stubbed fetch |
| Launch button (spawns `RimWorldWin64.exe` detached, cwd = game folder; offers to apply unsaved changes first) | built, **untested** |
| SteamCMD download + install | built, never reported run. **Verify anonymous login serves RimWorld items**; if not, add authenticated login in `steamcmd.js` |
| Cross-source badges (About.xml url/description + workshopId), availability filter, on-demand GitHub lookup | built, unit tested |
| **Ludeon forums provider** | NOT built |
| **Nexus provider** | NOT built (needs user API key; free users download via the website) |

## Layout
```
main.js                 Electron main: settings, IPC (all handlers return {data}|{error}), game launch
preload.js              window.api.call(channel,...args), api.onLog
renderer/               index.html, styles.css, renderer.js (tabs: Library, Browse mods, Modlists [Saved | Workshop collections], Settings; detail dialog)
src/core/paths.js       config dir, GOG detection, game version, findExe
src/core/mods.js        About.xml parsing, scan, validate
src/core/modsconfig.js  ModsConfig.xml read/write
src/core/sort.js        stable topological sort
src/core/modlists.js    JSON store, planList(list, byId, byWorkshop), fillPackageIds, saveCollection, workshopLinks
src/core/importer.js    zip/folder import
src/core/steamcmd.js    SteamCMD download + install + parseEvent
src/core/queue.js       DownloadQueue (batching, required mods, GitHub items)
src/core/deps.js        findMissingDeps, KNOWN_WORKSHOP
src/core/workshop.js    browse URL builder + parsers, Steam API details/collection, bbcodeToText
src/core/sources.js     cross-source link detection, GitHub search/detail/install
src/core/space.js       spaceVerdict
test/core.test.js       37 node:test tests (`npm test`)
```

## Next steps
1. User to test on Windows and report (add: queue behaviour, required-mod auto-download, progress bar): GOG detection, Modlists > Workshop collections tab, detail dialogs, Launch button, SteamCMD download. Fix selectors/endpoints against real behavior (Steam API shapes are from memory of the documented endpoints).
2. Ludeon forums + Nexus providers (see above). Add them as options in the Browse source dropdown and as detail kinds; extend `detectLinks`-based badges with verified matches.
3. Real cross-source matrix (search each provider by packageId/name, cache per mod) instead of link-only detection.
4. Missing Workshop filters: Required DLC, Show incompatible, date filter. Steam's parameter names are unverified.
5. Update checking (Workshop `time_updated` is already in `details`), "Update all".
6. `incompatibleWith` is parsed but not validated.
7. Packaging (`electron-builder`) and bumping Electron (33.x is old).

## Gotchas
- About.xml workshop URLs are `steam://url/CommunityFilePage/<id>`; both that and `?id=` are handled.
- `fast-xml-parser` needs `parseTagValue:false` or `1.10` becomes `1.1`.
- Electron has no `window.prompt()`: use `askText` (a `<dialog>`; OK button first in DOM so Enter submits OK). Dialogs can stack.
- Description text is rendered with `textContent` in `<pre>` (never innerHTML); keep it that way (CSP is also strict: `img-src https: data:`).
- Harmony has `loadBefore ludeon.rimworld`; the sorter prefers predecessors of official content, then official, then original order.
- `node --test test/` fails on Node 22+; the script uses `test/*.test.js`.
- User preference: handoff doc at every milestone, one file replacing the previous. Use plain explanations for git merge steps (they are new to merges).
