# YARMM - Yet Another Rimworld Mod Manager

Windows desktop app (Electron) for managing RimWorld mods on a GOG install: enable/disable and order mods, save modlists, search and download from the Steam Workshop without Steam (via SteamCMD anonymous login), install from GitHub, import zips, and see which platforms each mod is on.

```
npm install
npm start
```

Close RimWorld before pressing **Apply to game**. The previous `ModsConfig.xml` is kept as `ModsConfig.xml.bak`.

See `HANDOFF.md` for status, what is untested, and the roadmap.

## Building a Windows executable

```
npm install
npm run dist
```

Produces `dist/YARMM-<version>-portable.exe` (single file, no install) and `dist/YARMM-Setup-<version>.exe` (installer). The executables are unsigned, so Windows SmartScreen shows "unknown publisher": choose More info > Run anyway.

Releases are built automatically by GitHub Actions: push a tag such as `v0.2.0` and `.github/workflows/release.yml` builds both files and attaches them to a GitHub Release.
