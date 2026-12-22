<p align="center">
  <img src="YARMM-Icon.png" alt="YARMM icon" width="160">
</p>

<h1 align="center">YARMM - Yet Another Rimworld Mod Manager</h1>

YARMM is a Windows desktop app for managing RimWorld mods. It was built first for the **GOG** version of the game, which has no Steam client to subscribe to Workshop mods with. YARMM downloads Workshop mods for you (through SteamCMD's anonymous login), lets you search and install from GitHub too, and manages your load order and modlists in one place.

> **Status:** early and actively developed. It has only been tried on a Windows GOG install. Steam and other installs should work but are untested. Back up your `ModsConfig.xml` if you care about your current setup (YARMM also keeps its own `.bak` copy).

## Download

Get the latest Windows build from the **[Releases page](https://github.com/holdenmchneil-lgtm/YARMM_Yet-Another-Rimworld-Mod-Manager/releases/latest)**:

- `YARMM-<version>-portable.exe`: a single file, no install. Just run it.
- `YARMM-Setup-<version>.exe`: a normal installer.

The publisher is listed as **BubbaNak-LLM (holdenmchneil-lgtm)** in the installer and the file properties. The files are not code-signed, though, so Windows SmartScreen may still warn about an unknown publisher the first time. Choose **More info**, then **Run anyway**.

## What it does

- **Library:** see every installed mod, split into Active and Available. Enable or disable mods one by one, by checkbox with shift-click ranges, or all at once. Drag to reorder. Search filters both lists.
- **Official content stays on:** Core and every installed DLC are active by default and only come off if you switch them off yourself.
- **Auto-sort:** orders mods by their dependencies and load-after / load-before rules (in the spirit of RimSort and RimPy), and still lets a mod load before Core when it asks to.
- **Problems panel:** shows missing dependencies, incompatible mods, load-order mistakes, wrong game versions and duplicates before you start the game. Click a problem to jump to the mod.
- **Browse mods:** search the Steam Workshop (with the usual sort, version, tag and DLC filters) and GitHub, with hover previews. Badges show which platforms a mod is on.
- **Downloads:** a queue with a progress bar. Required mods such as Harmony are fetched automatically. Disk space needed and free is shown before big downloads.
- **Modlists and Workshop collections:** they are interchangeable. Browse collections (sorted by rating, favorites or date, filterable by game version), search inside one before downloading, then save it as a modlist and activate it. Lists can be exported, imported and shared as Workshop links.
- **Launch button:** starts the game from the folder you chose, or from an executable you pick yourself.
- **Install from other sources:** GitHub releases, zip files and folders.

Planned: Ludeon forums and Nexus Mods as sources, update checking, a Mac build.

## Using it

1. Start YARMM. It looks for your RimWorld folder automatically. If it can't find it, open **Settings** and pick the folder that contains `Data` and `Mods`.
2. Close RimWorld, change your mod list, then press **Apply to game**. The previous `ModsConfig.xml` is saved as `ModsConfig.xml.bak`.
3. Press **Launch RimWorld**.

## Built with an LLM, and open source

This project was written with the help of a large language model (Anthropic's Claude), directed and tested by a human. Treat it like any young open-source project: read the code if you are cautious, expect rough edges, and report bugs through GitHub issues. Pull requests are welcome.

It is released under the [MIT License](LICENSE): you may use, copy, change and redistribute it however you like, including commercially, as long as the license text stays with it.

YARMM is an unofficial fan tool. It is not affiliated with or endorsed by Ludeon Studios, Valve (Steam) or GOG. RimWorld is a trademark of Ludeon Studios. Mod authors own their mods: YARMM only downloads what the Workshop and GitHub already make public.

## For developers

```
npm install
npm start        # run the app
npm test         # run the unit tests
npm run dist     # build the Windows executables into dist/
```

Releases are built by GitHub Actions: pushing a tag such as `v0.2.8` builds both `.exe` files and attaches them to a GitHub Release. `HANDOFF.md` describes the code layout, what is untested, and the roadmap.

## Changelog

### 0.2.8
- Cleared the last security warnings (all were in the installer-building tool, never in the app itself) by forcing patched versions of tar, minimatch, plist and semver. `npm audit` now reports 0 vulnerabilities. The installer-building process was test-packaged with these versions.

### 0.2.7
- Security update of the libraries inside the app: Electron 33 to 45 and fast-xml-parser 4 to 5 (fixes the known vulnerabilities in the app itself). The HTML parser used for Steam pages (parse5 and css-what) is also forced to its patched versions.
- The remaining audit warnings are all inside `electron-builder`, the tool that builds the installer. It never ships in the app and only runs on the build machine; it will update when electron-builder publishes a fix.

### 0.2.6
- Publisher is now BubbaNak-LLM (holdenmchneil-lgtm) in the installer and the file properties, and in the license.
- The repository is public, so the Releases page and download links work for everyone.

### 0.2.5
- Core and all installed DLC are switched on by default, including when you load a modlist, and only come off if you switch them off by hand.
- Apply to game now keeps your order exactly, so mods that must load before Core or a DLC stay there (before, Core and the DLC were always forced to the top).
- README, license and changelog added.

### 0.2.4
- Fixed a test that failed on Windows because of folder-name capitalization (no change to the app).

### 0.2.3
- Library search filters both Active and Available.
- Much better game folder and executable detection (GOG info files, registry, Steam libraries, drives, nearby folders).
- Problems panel with conflicts, missing dependencies and load-order warnings.
- Sorter handles `_steam` ids and no longer gives up on a load-order loop.

### 0.2.2
- New app icon.

### 0.2.1
- Fixed the release build (installer file names).

### 0.2.0
- Renamed to YARMM. Windows release builds on GitHub.
- Collections: star ratings, search inside a collection, game version filter, "favorited" instead of subscribers.
- Library: multi-select, Enable all, improved Auto-sort.

### 0.1.0
- First version: library, enable/disable and sort, modlists, Workshop and GitHub browsing, download queue with required mods, collections, launch button, disk-space check.
