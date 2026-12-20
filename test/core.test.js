'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');

const { parseAbout, scanMods, indexById, validate } = require('../src/core/mods');
const { readConfig, writeConfig, parseActiveFromXml } = require('../src/core/modsconfig');
const { sortMods } = require('../src/core/sort');
const { createStore, planList } = require('../src/core/modlists');
const { importZip } = require('../src/core/importer');
const { parseRegOutput, shortVersion } = require('../src/core/paths');
const workshop = require('../src/core/workshop');
const { parseLine } = require('../src/core/steamcmd');
const sources = require('../src/core/sources');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rwmm-'));
const about = (o) =>
  `<?xml version="1.0" encoding="utf-8"?><ModMetaData><name>${o.name || o.id}</name><author>A</author><packageId>${o.id}</packageId>` +
  `<supportedVersions>${(o.versions || ['1.5']).map((v) => `<li>${v}</li>`).join('')}</supportedVersions>` +
  (o.deps ? `<modDependencies>${o.deps.map((d) => `<li><packageId>${d.id}</packageId><displayName>${d.id}</displayName><steamWorkshopUrl>steam://url/CommunityFilePage/${d.ws || ''}</steamWorkshopUrl></li>`).join('')}</modDependencies>` : '') +
  (o.after ? `<loadAfter>${o.after.map((a) => `<li>${a}</li>`).join('')}</loadAfter>` : '') +
  (o.before ? `<loadBefore>${o.before.map((a) => `<li>${a}</li>`).join('')}</loadBefore>` : '') +
  `</ModMetaData>`;

function makeGame(mods) {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'Data', 'Core', 'About'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Data', 'Core', 'About', 'About.xml'), about({ id: 'Ludeon.RimWorld', name: 'Core' }));
  fs.writeFileSync(path.join(dir, 'Version.txt'), '1.5.4297 rev1078\n');
  for (const [folder, xml, wsId] of mods) {
    const d = path.join(dir, 'Mods', folder, 'About');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'About.xml'), xml);
    if (wsId) fs.writeFileSync(path.join(d, 'PublishedFileId.txt'), wsId);
  }
  return dir;
}

test('parseAbout keeps versions as strings and lowercases ids', () => {
  const a = parseAbout(about({ id: 'Some.Mod', versions: ['1.10', '1.5'], deps: [{ id: 'Brrainz.Harmony', ws: '2009463077' }], after: ['Ludeon.RimWorld'] }));
  assert.equal(a.packageId, 'some.mod');
  assert.deepEqual(a.supportedVersions, ['1.10', '1.5']);
  assert.equal(a.dependencies[0].packageId, 'brrainz.harmony');
  assert.deepEqual(a.loadAfter, ['ludeon.rimworld']);
});

test('parseAbout handles by-version dependencies and returns null for junk', () => {
  const xml = `<ModMetaData><packageId>x.y</packageId><modDependenciesByVersion><v1.5><li><packageId>a.b</packageId></li></v1.5></modDependenciesByVersion></ModMetaData>`;
  assert.equal(parseAbout(xml).dependenciesByVersion['1.5'][0].packageId, 'a.b');
  assert.equal(parseAbout('<foo/>'), null);
});

test('scanMods finds official + workshop + local mods', () => {
  const g = makeGame([
    ['2009463077', about({ id: 'brrainz.harmony' })],
    ['MyLocal', about({ id: 'me.local' })],
    ['NoAbout', '<foo/>'],
  ]);
  const mods = scanMods(g);
  const by = Object.fromEntries(mods.map((m) => [m.packageId, m]));
  assert.equal(by['ludeon.rimworld'].source, 'official');
  assert.equal(by['brrainz.harmony'].source, 'workshop');
  assert.equal(by['brrainz.harmony'].workshopId, '2009463077');
  assert.equal(by['me.local'].source, 'local');
  assert.equal(mods.length, 3);
});

test('writeConfig preserves other XML, forces core first, keeps a backup', () => {
  const d = tmp();
  const f = path.join(d, 'ModsConfig.xml');
  fs.writeFileSync(f, `<?xml version="1.0" encoding="utf-8"?>\r\n<ModsConfigData>\r\n  <version>1.5.4297 rev1078</version>\r\n  <activeMods>\r\n    <li>ludeon.rimworld</li>\r\n  </activeMods>\r\n  <knownExpansions>\r\n    <li>ludeon.rimworld.royalty</li>\r\n  </knownExpansions>\r\n</ModsConfigData>`);
  const written = writeConfig(f, ['Brrainz.Harmony', 'ludeon.rimworld.royalty', 'some.mod', 'brrainz.harmony']);
  assert.deepEqual(written, ['ludeon.rimworld', 'ludeon.rimworld.royalty', 'brrainz.harmony', 'some.mod']);
  const cfg = readConfig(f);
  assert.deepEqual(cfg.active, written);
  assert.deepEqual(cfg.known, ['ludeon.rimworld.royalty']);
  assert.equal(cfg.version, '1.5.4297 rev1078');
  assert.ok(fs.existsSync(f + '.bak'));
  assert.ok(fs.readFileSync(f, 'utf8').includes('\r\n'));
});

test('writeConfig creates a new file when none exists', () => {
  const f = path.join(tmp(), 'Config', 'ModsConfig.xml');
  writeConfig(f, ['a.b'], { versionFallback: '1.5.4297 rev1078' });
  const cfg = readConfig(f);
  assert.deepEqual(cfg.active, ['ludeon.rimworld', 'a.b']);
  assert.equal(cfg.version, '1.5.4297 rev1078');
  assert.deepEqual(parseActiveFromXml(fs.readFileSync(f, 'utf8')), cfg.active);
});

test('sortMods orders by dependencies, loadAfter, loadBefore', () => {
  const mk = (id, o = {}) => parseAbout(about({ id, ...o }));
  const mods = [mk('ludeon.rimworld'), mk('brrainz.harmony', { before: ['ludeon.rimworld'] }), mk('a.addon', { deps: [{ id: 'b.base' }] }), mk('b.base', { after: ['brrainz.harmony'] }), mk('c.free')];
  const byId = new Map(mods.map((m) => [m.packageId, m]));
  const { order, cycles } = sortMods(['ludeon.rimworld', 'a.addon', 'c.free', 'b.base', 'brrainz.harmony'], byId, '1.5');
  assert.deepEqual(cycles, []);
  assert.equal(order[0], 'brrainz.harmony'); // harmony explicitly goes before core
  assert.ok(order.indexOf('ludeon.rimworld') < order.indexOf('c.free'));
  assert.ok(order.indexOf('b.base') < order.indexOf('a.addon'));
});

test('sortMods reports cycles instead of hanging', () => {
  const a = parseAbout(about({ id: 'a.a', after: ['b.b'] }));
  const b = parseAbout(about({ id: 'b.b', after: ['a.a'] }));
  const r = sortMods(['a.a', 'b.b'], new Map([['a.a', a], ['b.b', b]]), '1.5');
  assert.deepEqual(r.cycles.sort(), ['a.a', 'b.b']);
  assert.equal(r.order.length, 2);
});

test('validate flags missing dependency with a workshop id, missing install and version mismatch', () => {
  const g = makeGame([['1', about({ id: 'x.needs', versions: ['1.3'], deps: [{ id: 'dep.one', ws: '123456789' }] })]]);
  const mods = scanMods(g);
  const issues = validate(['ludeon.rimworld', 'x.needs', 'ghost.mod'], indexById(mods), '1.5', mods);
  const dep = issues.find((i) => i.fix);
  assert.equal(dep.fix.workshopId, '123456789');
  assert.ok(issues.some((i) => /not installed/.test(i.msg)));
  assert.ok(issues.some((i) => /does not list support for 1.5/.test(i.msg)));
});

test('modlists save/get/plan and import from ModsConfig xml', () => {
  const d = tmp();
  const store = createStore(path.join(d, 'lists'));
  store.save('My List', [{ packageId: 'a.b', name: 'A', workshopId: '111111' }, { packageId: 'c.d', name: 'C' }]);
  assert.equal(store.list()[0].count, 2);
  const plan = planList(store.get('My List'), new Map([['a.b', {}]]));
  assert.deepEqual(plan.active, ['a.b']);
  assert.equal(plan.missing[0].packageId, 'c.d');
  const xml = path.join(d, 'ModsConfig.xml');
  fs.writeFileSync(xml, '<ModsConfigData><activeMods><li>Ludeon.RimWorld</li><li>x.y</li></activeMods></ModsConfigData>');
  const imp = store.importFrom(xml);
  assert.deepEqual(imp.mods.map((m) => m.packageId), ['ludeon.rimworld', 'x.y']);
});

test('importZip finds nested About, extracts, and ignores zip-slip entries', () => {
  const d = tmp();
  const zip = new AdmZip();
  zip.addFile('CoolMod/About/About.xml', Buffer.from(about({ id: 'cool.mod' })));
  zip.addFile('CoolMod/Defs/a.xml', Buffer.from('<Defs/>'));
  zip.addFile('CoolMod/../../evil.txt', Buffer.from('x'));
  const zp = path.join(d, 'CoolMod.zip');
  zip.writeZip(zp);
  const modsDir = path.join(d, 'Mods');
  const r = importZip(zp, modsDir);
  assert.ok(fs.existsSync(path.join(r.folder, 'About', 'About.xml')));
  assert.ok(fs.existsSync(path.join(r.folder, 'Defs', 'a.xml')));
  assert.ok(!fs.existsSync(path.join(d, 'evil.txt')));
  assert.ok(!fs.existsSync(path.join(modsDir, 'evil.txt')));
});

test('GOG registry output parsing and version helpers', () => {
  const out = [
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\1111',
    '    gameName    REG_SZ    Some Other Game',
    '    PATH    REG_SZ    C:\\GOG Games\\Other',
    '',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\2222',
    '    gameName    REG_SZ    RimWorld',
    '    PATH    REG_SZ    D:\\GOG Games\\RimWorld',
  ].join('\r\n');
  assert.deepEqual(parseRegOutput(out), ['D:\\GOG Games\\RimWorld']);
  assert.equal(shortVersion('1.5.4297 rev1078'), '1.5');
});

test('workshop url builder and input parser', () => {
  const u = new URL(workshop.buildUrl({ text: 'harmony', sort: 'trend', version: '1.5', page: 2 }));
  assert.equal(u.searchParams.get('appid'), '294100');
  assert.equal(u.searchParams.get('browsesort'), 'textsearch');
  assert.equal(u.searchParams.get('requiredtags[0]'), '1.5');
  assert.equal(u.searchParams.get('p'), '2');
  const ty = new URL(workshop.buildUrl({ version: '1.6', type: 'Scenario' }));
  assert.equal(ty.searchParams.get('requiredtags[0]'), '1.6');
  assert.equal(ty.searchParams.get('requiredtags[1]'), 'Scenario');
  const t = new URL(workshop.buildUrl({ sort: 'trend', days: 90 }));
  assert.equal(t.searchParams.get('days'), '90');
  assert.deepEqual(workshop.parseInput('2009463077, https://steamcommunity.com/sharedfiles/filedetails/?id=818773962\n818773962 abc'), ['2009463077', '818773962']);
});

// NOTE: this fixture mirrors the Steam markup as I remember it; it has NOT been checked against the live site.
test('workshop browse and collection parsing (fixture based)', () => {
  const html = `<div class="workshopBrowsePagingInfo">5,892 entries matching filters</div>
    <div class="workshopItem"><a class="ugc" data-publishedfileid="111111111" href="https://steamcommunity.com/sharedfiles/filedetails/?id=111111111"><img class="workshopItemPreviewImage" src="https://img/1.jpg"></a>
    <div class="workshopItemTitle">Cool Mod</div><div class="workshopItemAuthorName">by <a>Alice</a></div></div>`;
  const r = workshop.parseBrowse(html, 1);
  assert.equal(r.total, 5892);
  assert.deepEqual(r.items[0], { id: '111111111', title: 'Cool Mod', author: 'Alice', image: 'https://img/1.jpg', url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=111111111' });
  const c = workshop.parseCollection(`<div class="collectionItem" id="sharedfile_222222222"><div class="workshopItemTitle">X</div></div><div class="collectionItem" id="sharedfile_222222222"></div>`);
  assert.deepEqual(c, [{ id: '222222222', title: 'X' }]);
});

test('workshop parse falls back to generic links when tile classes change', () => {
  const html = `<div><a href="https://steamcommunity.com/sharedfiles/filedetails/?id=333333333"><img src="https://img/3.jpg"></a><a href="https://steamcommunity.com/sharedfiles/filedetails/?id=333333333">Fallback Mod</a></div>`;
  const r = workshop.parseBrowse(html, 1);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].title, 'Fallback Mod');
  assert.equal(r.items[0].image, 'https://img/3.jpg');
});

test('steamcmd output parsing', () => {
  const st = { ok: new Set(), failed: new Map() };
  parseLine('Success. Downloaded item 2009463077 to "C:\\x" (1234 bytes)', st);
  parseLine('ERROR! Download item 5555555 failed (Failure).', st);
  assert.ok(st.ok.has('2009463077'));
  assert.equal(st.failed.get('5555555'), 'Failure');
});

test('detectLinks finds every platform a mod mentions and similar() matches loosely', () => {
  const links = sources.detectLinks({
    url: 'http://github.com/Owner/Cool-Mod.git',
    description: 'Also on https://ludeon.com/forums/index.php?topic=12345.0 and https://www.nexusmods.com/rimworld/mods/987 and steam://url/CommunityFilePage/2009463077',
    workshopId: '',
  });
  assert.equal(links.github, 'https://github.com/Owner/Cool-Mod');
  assert.match(links.forums, /topic=12345/);
  assert.match(links.nexus, /mods\/987/);
  assert.equal(links.workshop, 'https://steamcommunity.com/sharedfiles/filedetails/?id=2009463077');
  assert.deepEqual(Object.keys(sources.detectLinks({ url: '', description: '', workshopId: '' })), []);
  assert.ok(sources.similar('Vanilla Expanded Framework', '[1.5] Vanilla Expanded Framework (mod)'));
  assert.ok(!sources.similar('Combat Extended', 'Rimatomics'));
});

test('importZip honours a folder name override (used for GitHub zipballs)', () => {
  const d = tmp();
  const zip = new AdmZip();
  zip.addFile('owner-repo-abc123/About/About.xml', Buffer.from(about({ id: 'gh.mod' })));
  const zp = path.join(d, 'z.zip');
  zip.writeZip(zp);
  const r = importZip(zp, path.join(d, 'Mods'), 'repo');
  assert.equal(path.basename(r.folder), 'repo');
  assert.ok(fs.existsSync(path.join(r.folder, 'About', 'About.xml')));
});
