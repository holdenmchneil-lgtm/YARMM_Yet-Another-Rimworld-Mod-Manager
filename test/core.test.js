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
const { createStore, planList, fillPackageIds } = require('../src/core/modlists');
const { importZip } = require('../src/core/importer');
const { parseRegOutput, shortVersion, findExe } = require('../src/core/paths');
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

test('writeConfig preserves other XML and the order given, keeps a backup', () => {
  const d = tmp();
  const f = path.join(d, 'ModsConfig.xml');
  fs.writeFileSync(f, `<?xml version="1.0" encoding="utf-8"?>\r\n<ModsConfigData>\r\n  <version>1.5.4297 rev1078</version>\r\n  <activeMods>\r\n    <li>ludeon.rimworld</li>\r\n  </activeMods>\r\n  <knownExpansions>\r\n    <li>ludeon.rimworld.royalty</li>\r\n  </knownExpansions>\r\n</ModsConfigData>`);
  const written = writeConfig(f, ['Brrainz.Harmony', 'ludeon.rimworld.royalty', 'some.mod', 'brrainz.harmony']);
  assert.deepEqual(written, ['brrainz.harmony', 'ludeon.rimworld.royalty', 'some.mod']); // a mod may load before official content
  const cfg = readConfig(f);
  assert.deepEqual(cfg.active, written);
  assert.deepEqual(cfg.known, ['ludeon.rimworld.royalty']);
  assert.equal(cfg.version, '1.5.4297 rev1078');
  assert.ok(fs.existsSync(f + '.bak'));
  assert.ok(fs.readFileSync(f, 'utf8').includes('\r\n'));
});

test('writeConfig creates a new file when none exists', () => {
  const f = path.join(tmp(), 'Config', 'ModsConfig.xml');
  writeConfig(f, ['ludeon.rimworld', 'a.b'], { versionFallback: '1.5.4297 rev1078' });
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
  assert.deepEqual(r.items[0], { id: '111111111', title: 'Cool Mod', author: 'Alice', image: 'https://img/1.jpg', url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=111111111', rating: null });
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

test('collection-born modlist resolves through workshopId, then fills packageIds', () => {
  const d = tmp();
  const store = createStore(path.join(d, 'lists'));
  store.saveCollection('From Steam', [{ id: '111111', title: 'Alpha' }, { id: '222222', title: 'Beta' }]);
  const list = store.get('From Steam');
  assert.equal(list.mods[0].packageId, '');
  const installed = { packageId: 'a.alpha', workshopId: '111111' };
  const plan = planList(list, new Map([['a.alpha', installed]]), new Map([['111111', installed]]));
  assert.deepEqual(plan.active, ['a.alpha']);
  assert.equal(plan.missing[0].workshopId, '222222');
  assert.deepEqual(plan.resolved, [{ workshopId: '111111', packageId: 'a.alpha' }]);
  const filled = fillPackageIds(list, plan.resolved);
  assert.equal(filled[0].packageId, 'a.alpha');
  assert.equal(filled[1].packageId, '');
  const links = store.workshopLinks('From Steam');
  assert.equal(links.count, 2);
  assert.ok(links.text.includes('filedetails/?id=111111'));
});

test('modlist import accepts a text file of Workshop ids and links', () => {
  const d = tmp();
  const store = createStore(path.join(d, 'lists'));
  const f = path.join(d, 'ids.txt');
  fs.writeFileSync(f, '2009463077\nhttps://steamcommunity.com/sharedfiles/filedetails/?id=818773962\n');
  const l = store.importFrom(f);
  assert.deepEqual(l.mods.map((m) => m.workshopId), ['2009463077', '818773962']);
});

test('bbcodeToText strips Steam markup', () => {
  const t = workshop.bbcodeToText('[h1]Title[/h1]\n[b]Bold[/b] and [url=https://x.test]a link[/url]\n[list][*]one[*]two[/list][img]http://i/a.png[/img]');
  assert.ok(t.includes('Title') && t.includes('Bold') && t.includes('a link (https://x.test)'));
  assert.ok(t.includes('- one') && t.includes('- two'));
  assert.ok(!t.includes('[') && !t.includes('a.png'));
});

test('workshop details and collection detail use the Steam API shapes (stubbed fetch)', async () => {
  const realFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    const body = String(opts.body || '');
    const json = (o) => ({ ok: true, status: 200, json: async () => o, text: async () => '' });
    if (u.includes('GetCollectionDetails')) return json({ response: { collectiondetails: [{ publishedfileid: '9', children: [{ publishedfileid: '1' }, { publishedfileid: '2' }] }] } });
    if (u.includes('GetPublishedFileDetails')) {
      const ids = [...body.matchAll(/publishedfileids%5B\d+%5D=(\d+)/g)].map((m) => m[1]);
      return json({ response: { publishedfiledetails: ids.map((id) => ({ publishedfileid: id, result: 1, title: 'T' + id, description: '[b]d[/b]', preview_url: 'https://img/' + id, file_type: id === '9' ? 2 : 0, creator: '', lifetime_subscriptions: 1234, time_updated: 1700000000, tags: [{ tag: '1.5' }] })) } });
    }
    throw new Error('unexpected ' + u);
  };
  try {
    const d = await workshop.details('1');
    assert.equal(d.kind, 'workshop');
    assert.equal(d.title, 'T1');
    assert.equal(d.description, 'd');
    assert.deepEqual(d.tags, ['1.5']);
    assert.ok(d.meta.some(([k, v]) => k === 'Subscribers' && v === '1,234'));
    const c = await workshop.collectionDetail('https://steamcommunity.com/sharedfiles/filedetails/?id=9');
    assert.equal(c.kind, 'collection');
    assert.deepEqual(c.items, [{ id: '1', title: 'T1' }, { id: '2', title: 'T2' }]);
  } finally {
    global.fetch = realFetch;
  }
});

test('collections section url and findExe', () => {
  const u = new URL(workshop.buildUrl({ section: 'collections', sort: 'trend', days: 7 }));
  assert.equal(u.searchParams.get('section'), 'collections');
  const d = tmp();
  assert.equal(findExe(d), '');
  fs.writeFileSync(path.join(d, 'RimWorldWin64.exe'), '');
  assert.equal(findExe(d), path.join(d, 'RimWorldWin64.exe'));
});

// ---------- download queue + dependency resolution ----------
const { DownloadQueue } = require('../src/core/queue');
const { findMissingDeps } = require('../src/core/deps');
const { parseEvent } = require('../src/core/steamcmd');

const runQueue = async (q, entries) => {
  const idle = new Promise((r) => q.once('idle', r));
  q.add(entries);
  return idle;
};
const fakeDownloader = (log, failIds = []) => async (ids, onEvent) => {
  log.push(['batch', [...ids]]);
  const ok = [];
  const failed = [];
  for (const id of ids) {
    onEvent({ type: 'start', id });
    onEvent({ type: 'percent', percent: 50 });
    if (failIds.includes(id)) {
      onEvent({ type: 'fail', id, reason: 'Failure' });
      failed.push({ id, reason: 'Failure' });
    } else {
      onEvent({ type: 'ok', id });
      ok.push(id);
    }
  }
  return { ok, failed };
};

test('queue downloads required mods automatically, and requirements of requirements', async () => {
  const log = [];
  const tree = { '100': ['200'], '200': ['300'], '300': [] }; // A needs Harmony-like B, B needs C
  const q = new DownloadQueue({
    downloadWorkshop: fakeDownloader(log),
    installWorkshop: async (id) => 'folder-' + id,
    inspect: (folder) => {
      const id = folder.replace('folder-', '');
      return { title: 'Mod' + id, queue: tree[id].map((d) => ({ kind: 'workshop', id: d, title: 'Dep' + d, dep: true })), unresolved: id === '300' ? [{ packageId: 'x.y', displayName: 'Mystery' }] : [] };
    },
  });
  const snap = await runQueue(q, [{ kind: 'workshop', id: '100', title: 'Wanted' }]);
  assert.deepEqual(snap.items.map((i) => [i.id, i.state]), [['100', 'done'], ['200', 'done'], ['300', 'done']]);
  assert.equal(snap.items[1].dep, true);
  assert.equal(snap.items[1].requiredBy, 'Mod100');
  assert.deepEqual(log.map((l) => l[1]), [['100'], ['200'], ['300']]);
  assert.equal(snap.warnings.length, 1);
  assert.equal(snap.warnings[0].displayName, 'Mystery');
});

test('queue batches everything queued together, dedupes, and one failure does not stop the rest', async () => {
  const log = [];
  const q = new DownloadQueue({ downloadWorkshop: fakeDownloader(log, ['2']), installWorkshop: async (id) => 'f' + id });
  const snap = await runQueue(q, [{ kind: 'workshop', id: '1' }, { kind: 'workshop', id: '2' }, { kind: 'workshop', id: '3' }, { kind: 'workshop', id: '1' }]);
  assert.equal(log.length, 1);
  assert.deepEqual(log[0][1], ['1', '2', '3']);
  const st = Object.fromEntries(snap.items.map((i) => [i.id, i.state]));
  assert.deepEqual(st, { 1: 'done', 2: 'failed', 3: 'done' });
  assert.equal(snap.items.find((i) => i.id === '2').reason, 'Failure');
});

test('items added while a download is running are queued behind it (never blocked)', async () => {
  const log = [];
  let release;
  const gate = new Promise((r) => (release = r));
  const q = new DownloadQueue({
    downloadWorkshop: async (ids, onEvent) => {
      log.push([...ids]);
      if (ids.includes('1')) await gate;
      ids.forEach((id) => onEvent({ type: 'ok', id }));
      return { ok: ids, failed: [] };
    },
    installWorkshop: async (id) => 'f' + id,
  });
  const idle = new Promise((r) => q.once('idle', r));
  q.add([{ kind: 'workshop', id: '1' }]);
  await new Promise((r) => setTimeout(r, 20));
  const mid = q.add([{ kind: 'workshop', id: '2' }, { kind: 'workshop', id: '3' }]);
  assert.equal(mid.items.find((i) => i.id === '1').state, 'downloading');
  assert.equal(mid.items.find((i) => i.id === '2').state, 'queued');
  assert.equal(q.cancel('workshop:3').items.length, 2); // queued items can be cancelled
  release();
  const snap = await idle;
  assert.deepEqual(log, [['1'], ['2']]);
  assert.ok(snap.items.every((i) => i.state === 'done'));
});

test('queue handles GitHub items and a downloader that throws', async () => {
  const q = new DownloadQueue({
    downloadWorkshop: async () => { throw new Error('SteamCMD not found'); },
    installWorkshop: async () => 'x',
    installGithub: async (full) => ({ folder: 'gh-' + full }),
    inspect: (folder) => ({ title: folder }),
  });
  const snap = await runQueue(q, [{ kind: 'workshop', id: '5' }, { kind: 'github', id: 'owner/repo', title: 'owner/repo' }]);
  const w = snap.items.find((i) => i.kind === 'workshop');
  const g = snap.items.find((i) => i.kind === 'github');
  assert.equal(w.state, 'failed');
  assert.match(w.reason, /SteamCMD not found/);
  assert.equal(g.state, 'done');
  assert.equal(g.title, 'gh-owner/repo');
});

test('a retried failed item goes back in the queue; a new session clears old finished items', async () => {
  let fail = true;
  const q = new DownloadQueue({
    downloadWorkshop: async (ids, onEvent) => (fail ? { ok: [], failed: ids.map((id) => ({ id, reason: 'nope' })) } : (ids.forEach((id) => onEvent({ type: 'ok', id })), { ok: ids, failed: [] })),
    installWorkshop: async (id) => 'f' + id,
  });
  let snap = await runQueue(q, [{ kind: 'workshop', id: '7' }]);
  assert.equal(snap.items[0].state, 'failed');
  fail = false;
  snap = await runQueue(q, [{ kind: 'workshop', id: '7' }]);
  assert.equal(snap.items.length, 1);
  assert.equal(snap.items[0].state, 'done');
  snap = await runQueue(q, [{ kind: 'workshop', id: '8' }]);
  assert.deepEqual(snap.items.map((i) => i.id), ['8']);
});

test('findMissingDeps: skips installed, official and duplicates; uses URL id, then known ids', () => {
  const about = parseAbout(about_({
    id: 'a.mod',
    deps: [
      { id: 'brrainz.harmony', url: '' },
      { id: 'ludeon.rimworld.royalty', url: '' },
      { id: 'already.here', url: 'steam://url/CommunityFilePage/555555' },
      { id: 'needs.fetch', url: 'steam://url/CommunityFilePage/777777' },
      { id: 'no.link', url: '' },
    ],
  }));
  const r = findMissingDeps(about, '1.5', new Set(['already.here']), new Set());
  assert.deepEqual(r.queue.map((q) => q.id).sort(), ['2009463077', '777777']);
  assert.deepEqual(r.unresolved.map((u) => u.packageId), ['no.link']);
  // already installed by Workshop id: not queued again
  const r2 = findMissingDeps(about, '1.5', new Set(), new Set(['555555', '777777', '2009463077']));
  assert.deepEqual(r2.queue, []);
});

function about_(o) {
  return `<ModMetaData><name>${o.id}</name><packageId>${o.id}</packageId><modDependencies>${o.deps.map((d) => `<li><packageId>${d.id}</packageId><displayName>${d.id}</displayName><steamWorkshopUrl>${d.url}</steamWorkshopUrl></li>`).join('')}</modDependencies></ModMetaData>`;
}

test('steamcmd event parsing', () => {
  assert.deepEqual(parseEvent('Success. Downloaded item 123 to "x" (9 bytes)'), { type: 'ok', id: '123' });
  assert.deepEqual(parseEvent('ERROR! Download item 5 failed (Timeout).'), { type: 'fail', id: '5', reason: 'Timeout' });
  assert.deepEqual(parseEvent('Downloading item 77 ...'), { type: 'start', id: '77' });
  assert.deepEqual(parseEvent('Update state (0x61) downloading, progress: 45.50 (10 / 20)'), { type: 'percent', percent: 45.5 });
  assert.equal(parseEvent('Loading Steam API...OK'), null);
});

// ---------- page sizes, disk space, staging ----------
const { spaceVerdict } = require('../src/core/space');
const { installFromContent } = require('../src/core/steamcmd');

function steamPageHtml(stPage, total = 95) {
  const first = (stPage - 1) * 30 + 1;
  const n = Math.max(0, Math.min(30, total - first + 1));
  const tiles = Array.from({ length: n }, (_, i) => `<div class="workshopItem"><a class="ugc" data-publishedfileid="${first + i}"><img class="workshopItemPreviewImage" src="i"></a><div class="workshopItemTitle">M${first + i}</div></div>`).join('');
  return `<div class="workshopBrowsePagingInfo">${total} entries matching filters</div>${tiles}`;
}

test('any page size is built from Steam 30-item pages, cached, and handles the last page', async () => {
  const realFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    const p = Number(new URL(String(url)).searchParams.get('p'));
    return { ok: true, status: 200, text: async () => steamPageHtml(p) };
  };
  try {
    const a = await workshop.search({ text: 'cachetest', perPage: 50, page: 2 }); // items 51..100, only 95 exist
    assert.equal(a.items[0].id, '51');
    assert.equal(a.items.length, 45);
    assert.equal(a.items.at(-1).id, '95');
    assert.equal(a.total, 95);
    assert.equal(a.perPage, 50);
    assert.equal(calls.length, 3); // Steam pages 2, 3, 4 (4 is partial)
    const b = await workshop.search({ text: 'cachetest', perPage: 10, page: 3 }); // items 21..30, all on Steam page 1
    assert.deepEqual(b.items.map((i) => i.id), ['21', '22', '23', '24', '25', '26', '27', '28', '29', '30']);
    assert.equal(calls.length, 4); // one new fetch (Steam page 1); page 2 etc. came from the cache
    const c = await workshop.search({ text: 'cachetest', perPage: 100, page: 1 });
    assert.equal(c.items.length, 95);
    assert.equal(calls.length, 4); // everything already cached
    const d = await workshop.search({ text: 'cachetest', perPage: 7, page: 1 }); // invalid size falls back to Steam's 30
    assert.equal(d.items.length, 30);
  } finally {
    global.fetch = realFetch;
  }
});

test('workshop.sizes returns bytes per id and tolerates API failure', async () => {
  const realFetch = global.fetch;
  global.fetch = async (url, opts = {}) => ({ ok: true, status: 200, json: async () => ({ response: { publishedfiledetails: [{ publishedfileid: '1', result: 1, file_size: '1048576' }, { publishedfileid: '2', result: 1, file_size: '0' }] } }) });
  try {
    const m = await workshop.sizes(['1', '2']);
    assert.equal(m.get('1'), 1048576);
    assert.equal(m.get('2'), 0);
  } finally {
    global.fetch = realFetch;
  }
  global.fetch = async () => { throw new Error('offline'); };
  try {
    assert.equal((await workshop.sizes(['1'])).size, 0);
  } finally {
    global.fetch = realFetch;
  }
});

test('spaceVerdict: margin, shared drive, and separate staging drive', () => {
  const GB = 1024 ** 3;
  assert.equal(spaceVerdict({ required: 10 * GB, largest: 1 * GB, free: 50 * GB, freeStaging: 50 * GB, sameDrive: true }).ok, true);
  const tight = spaceVerdict({ required: 10 * GB, largest: 1 * GB, free: 11.5 * GB, freeStaging: 11.5 * GB, sameDrive: true }); // 11 + 1 > 11.5
  assert.equal(tight.ok, false);
  assert.ok(tight.shortBy > 0.4 * GB);
  assert.equal(spaceVerdict({ required: 10 * GB, largest: 1 * GB, free: 11.5 * GB, freeStaging: 5 * GB, sameDrive: false }).ok, true); // staging elsewhere: only 11 GB needed on game drive
  const stage = spaceVerdict({ required: 10 * GB, largest: 3 * GB, free: 100 * GB, freeStaging: 4 * GB, sameDrive: false });
  assert.equal(stage.ok, false);
  assert.equal(stage.where, 'staging');
  assert.equal(spaceVerdict({ required: 5 * GB, free: null }).ok, true); // unknown free space does not block
});

test('installFromContent moves the staged mod (no leftover copy) and records the workshop id', () => {
  const d = tmp();
  const staged = path.join(d, 'stage', 'steamapps', 'workshop', 'content', '294100', '4242', 'About');
  fs.mkdirSync(staged, { recursive: true });
  fs.writeFileSync(path.join(staged, 'About.xml'), about({ id: 'moved.mod' }));
  fs.mkdirSync(path.join(d, 'Mods', '4242'), { recursive: true });
  fs.writeFileSync(path.join(d, 'Mods', '4242', 'old.txt'), 'old version');
  const dest = installFromContent(path.join(d, 'stage'), path.join(d, 'Mods'), '4242');
  assert.ok(fs.existsSync(path.join(dest, 'About', 'About.xml')));
  assert.ok(!fs.existsSync(path.join(d, 'stage', 'steamapps', 'workshop', 'content', '294100', '4242')));
  assert.ok(!fs.existsSync(path.join(dest, 'old.txt'))); // replaced, not merged
  assert.equal(fs.readFileSync(path.join(dest, 'About', 'PublishedFileId.txt'), 'utf8'), '4242');
});

test('queue runs the afterBatch cleanup hook once per workshop batch', async () => {
  let cleaned = 0;
  const q = new DownloadQueue({
    downloadWorkshop: async (ids, onEvent) => (ids.forEach((id) => onEvent({ type: 'ok', id })), { ok: ids, failed: [] }),
    installWorkshop: async (id) => 'f' + id,
    afterBatch: () => { cleaned++; },
  });
  await runQueue(q, [{ kind: 'workshop', id: '1' }, { kind: 'workshop', id: '2' }]);
  assert.equal(cleaned, 1);
});

// ---------- DLC exclude, collection sorts, hover preview ----------
test('exclude-DLC filter uses the same app-id parameter as Steam; unknown names are ignored; works for collections too', () => {
  const u = new URL(workshop.buildUrl({ excludeDlc: ['Anomaly', 'Odyssey', 'NotADlc'], version: '1.6' }));
  assert.deepEqual(u.searchParams.getAll('excluded_appids_required_for_use[]'), ['2380740', '3022790']);
  assert.equal(u.searchParams.get('requiredtags[0]'), '1.6'); // version tag is independent of the DLC filter
  assert.ok(String(u).includes('excluded_appids_required_for_use%5B%5D=2380740')); // matches the URL Steam itself produces
  const c = new URL(workshop.buildUrl({ section: 'collections', excludeDlc: ['Biotech'] }));
  assert.equal(c.searchParams.get('section'), 'collections');
  assert.deepEqual(c.searchParams.getAll('excluded_appids_required_for_use[]'), ['1826140']);
  assert.deepEqual(new URL(workshop.buildUrl({})).searchParams.getAll('excluded_appids_required_for_use[]'), []);
});

test('collection sort orders match the Steam list, and top rated / popular map to the right URL params', () => {
  assert.deepEqual(Object.keys(workshop.COLLECTION_SORTS), ['toprated', 'trend', 'mostrecent', 'lastupdated']);
  assert.deepEqual(workshop.DLCS, ['Royalty', 'Ideology', 'Biotech', 'Anomaly', 'Odyssey']);
  const top = new URL(workshop.buildUrl({ section: 'collections', sort: 'toprated' }));
  assert.equal(top.searchParams.get('browsesort'), 'toprated');
  assert.equal(top.searchParams.get('days'), null); // a time frame only applies to "most popular"
  const pop = new URL(workshop.buildUrl({ section: 'collections', sort: 'trend', days: 90 }));
  assert.equal(pop.searchParams.get('browsesort'), 'trend');
  assert.equal(pop.searchParams.get('days'), '90');
  assert.equal(new URL(workshop.buildUrl({ sort: 'lastupdated' })).searchParams.get('browsesort'), 'lastupdated');
});

test('hover preview: collection shows item thumbnails, +N overflow count and linked collections; result is cached', async () => {
  const realFetch = global.fetch;
  let apiCalls = 0;
  const kids = Array.from({ length: 12 }, (_, i) => ({ publishedfileid: String(100 + i), filetype: 0 }));
  const linked = [{ publishedfileid: '900', filetype: 2 }, { publishedfileid: '901', filetype: 2 }];
  global.fetch = async (url, opts = {}) => {
    apiCalls++;
    const body = String(opts.body || '');
    const json = (o) => ({ ok: true, status: 200, json: async () => o });
    if (String(url).includes('GetCollectionDetails')) return json({ response: { collectiondetails: [{ children: [...kids, ...linked] }] } });
    const ids = [...body.matchAll(/publishedfileids%5B\d+%5D=(\d+)/g)].map((m) => m[1]);
    return json({ response: { publishedfiledetails: ids.map((id) => ({ publishedfileid: id, result: 1, title: 'T' + id, preview_url: 'https://img/' + id, description: '[b]Big[/b] pack\nof mods', file_type: id === '77' ? 2 : 0, lifetime_subscriptions: 5 })) } });
  };
  try {
    const p = await workshop.preview('77');
    assert.equal(p.kind, 'collection');
    assert.equal(p.itemCount, 12);
    assert.equal(p.thumbs.length, 9); // first nine shown, the rest becomes "+3"
    assert.equal(p.thumbs[0].image, 'https://img/100');
    assert.equal(p.linkedCount, 2);
    assert.deepEqual(p.linked.map((l) => l.id), ['900', '901']);
    assert.equal(p.description, 'Big pack of mods');
    const before = apiCalls;
    await workshop.preview('77');
    assert.equal(apiCalls, before); // hovering the same card again costs nothing
    const mod = await workshop.preview('5');
    assert.equal(mod.kind, 'workshop');
    assert.equal(mod.subscribers, '5');
  } finally {
    global.fetch = realFetch;
  }
});

// ---------- collections: popularity ranking, star ratings, manual exe ----------
test('star rating is read from the tile image; unknown stays null', () => {
  assert.equal(workshop.starRating('https://x/public/images/sharedfiles/5-star_large.png'), 5);
  assert.equal(workshop.starRating('https://x/3-star_large.png'), 3);
  assert.equal(workshop.starRating('https://x/4-5-star_large.png'), 4.5);
  assert.equal(workshop.starRating('https://x/not-yet_large.png'), null);
  assert.equal(workshop.starRating(undefined), null);
  const html = '<div class="workshopItem"><a class="ugc" data-publishedfileid="7"></a><div class="workshopItemTitle">X</div><img class="fileRating" src="https://x/4-star_large.png"></div>';
  assert.equal(workshop.parseBrowse(html, 1).items[0].rating, 4);
});

test('Most popular for collections ranks by rating and favorites, honours the time frame, pages, and caches', async () => {
  const realFetch = global.fetch;
  const nowSec = Date.now() / 1000;
  const urls = [];
  let apiCalls = 0;
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    const parsed = new URL(u);
    if (parsed.hostname === 'api.steampowered.com') {
      apiCalls++;
      const ids = [...String(opts.body || '').matchAll(/publishedfileids%5B\d+%5D=(\d+)/g)].map((m) => Number(m[1]));
      return { ok: true, status: 200, json: async () => ({ response: { publishedfiledetails: ids.map((id) => ({ publishedfileid: String(id), result: 1, lifetime_favorited: id * 10, time_updated: Math.floor(nowSec - id * 3600) })) } }) };
    }
    urls.push(u);
    const page = Number(parsed.searchParams.get('p'));
    const tiles = page === 1 ? Array.from({ length: 30 }, (_, i) => i + 1).map((id) => `<div class="workshopItem"><a class="ugc" data-publishedfileid="${id}"></a><div class="workshopItemTitle">C${id}</div><img class="fileRating" src="https://x/${(id % 5) + 1}-star_large.png"></div>`).join('') : '';
    return { ok: true, status: 200, text: async () => tiles };
  };
  try {
    const day = await workshop.search({ section: 'collections', sort: 'trend', days: 1, perPage: 10, page: 1 });
    assert.equal(day.ranked, true);
    assert.ok(day.items.length > 0 && day.items.every((i) => Number(i.id) <= 24)); // updated within 24h
    const scores = day.items.map((i) => workshop.popularityScore(i.rating, i.favorites));
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a)); // best first
    assert.ok(day.items.every((i) => i.favorites === Number(i.id) * 10 && i.rating >= 1));
    assert.ok(urls.every((u) => new URL(u).searchParams.get('browsesort') === 'lastupdated')); // time frame pool = recently updated
    const fetched = urls.length;
    const p2 = await workshop.search({ section: 'collections', sort: 'trend', days: 1, perPage: 10, page: 2 });
    assert.equal(p2.items.length, day.total - 10 > 10 ? 10 : day.total - 10);
    assert.equal(urls.length, fetched); // paging the ranked list costs no more requests
    assert.equal(apiCalls > 0, true);
    const all = await workshop.search({ section: 'collections', sort: 'trend', days: -1, perPage: 50, page: 1 });
    assert.equal(all.total, 30); // all time: pool is the top-rated list, no time filter
    assert.ok(urls.some((u) => new URL(u).searchParams.get('browsesort') === 'toprated'));
    const withText = await workshop.search({ section: 'collections', sort: 'trend', text: 'ui', perPage: 10, page: 1 });
    assert.equal(withText.ranked, undefined); // a text search keeps Steam's relevance ordering
  } finally {
    global.fetch = realFetch;
  }
});

test('sortMods: frameworks before patches, alphabetical ties, alternatives, forceLoad*', () => {
  const mk = (id, o = {}) => parseAbout(about({ id, ...o }));
  const mods = [mk('ludeon.rimworld'), mk('z.zeta'), mk('a.alpha'), mk('m.patch', { deps: [{ id: 'z.zeta' }] }), mk('k.fw')];
  const byId = new Map(mods.map((m) => [m.packageId, m]));
  const r1 = sortMods(['m.patch', 'z.zeta', 'a.alpha', 'k.fw', 'ludeon.rimworld'], byId, '1.5').order;
  const r2 = sortMods(['ludeon.rimworld', 'k.fw', 'a.alpha', 'z.zeta', 'm.patch'], byId, '1.5').order;
  assert.deepEqual(r1, r2); // input order does not matter
  assert.equal(r1[0], 'ludeon.rimworld');
  assert.ok(r1.indexOf('z.zeta') < r1.indexOf('m.patch'));
  assert.ok(r1.indexOf('m.patch') > r1.indexOf('k.fw')); // the add-on (depth 1) sits after unconstrained mods
  assert.deepEqual(r1.slice(0, 4), ['ludeon.rimworld', 'a.alpha', 'k.fw', 'z.zeta']); // alphabetical among equals
  const x = parseAbout('<ModMetaData><name>X</name><packageId>x.x</packageId><forceLoadAfter><li>y.y</li></forceLoadAfter><modDependencies><li><packageId>gone.dep</packageId><alternativePackageIds><li>alt.dep</li></alternativePackageIds></li></modDependencies></ModMetaData>');
  assert.deepEqual(x.loadAfter, ['y.y']);
  const bm = new Map([['x.x', x], ['y.y', mk('y.y')], ['alt.dep', mk('alt.dep')]]);
  const o = sortMods(['x.x', 'y.y', 'alt.dep'], bm, '1.5').order;
  assert.ok(o.indexOf('y.y') < o.indexOf('x.x') && o.indexOf('alt.dep') < o.indexOf('x.x'));
});

test('rating is read from an item page', () => {
  const html = '<div class="fileRatingDetails"><img src="https://x/5-star_large.png"></div><div class="numRatings">1,230 ratings</div>';
  assert.deepEqual(workshop.parseRatingPage(html), { stars: 5, count: 1230 });
  assert.equal(workshop.parseRatingPage('<p>nothing</p>'), null);
});

// ---------- exe / folder detection, conflicts, order warnings ----------
const fsx = require('node:fs');
const osx = require('node:os');
const pathx = require('node:path');
const pathsx = require('../src/core/paths');
const mkGame = (files, dirs = ['Data/Core', 'Mods']) => {
  const d = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'yarmm-'));
  for (const x of dirs) fsx.mkdirSync(pathx.join(d, x), { recursive: true });
  for (const [n, c] of Object.entries(files)) fsx.writeFileSync(pathx.join(d, n), c || '');
  return d;
};

test('findExe: GOG info file, usual names, any exe with a matching _Data folder, and never an uninstaller', () => {
  const gog = mkGame({ 'goggame-123.info': JSON.stringify({ playTasks: [{ isPrimary: true, path: 'Launcher.exe' }] }), 'Launcher.exe': '', 'RimWorldWin64.exe': '', 'unins000.exe': '' });
  assert.equal(pathx.basename(pathsx.findExe(gog)), 'Launcher.exe');
  const usual = mkGame({ 'rimworldwin64.EXE': '', 'unins000.exe': '' });
  assert.equal(pathx.basename(pathsx.findExe(usual)).toLowerCase(), 'rimworldwin64.exe');
  const odd = mkGame({ 'Game.exe': '', 'unins000.exe': '', 'UnityCrashHandler64.exe': '' }, ['Data/Core', 'Game_Data']);
  assert.equal(pathx.basename(pathsx.findExe(odd)), 'Game.exe');
  assert.equal(pathsx.findExe(mkGame({ 'unins000.exe': '' })), '');
  assert.equal(pathsx.findExe(''), '');
});

test('resolveGameDir accepts the install folder, its parent, a child, or a Data/Mods folder', () => {
  const game = mkGame({});
  assert.equal(pathsx.resolveGameDir(game), game);
  assert.equal(pathsx.resolveGameDir(pathx.join(game, 'Mods')), game);
  assert.equal(pathsx.resolveGameDir(pathx.join(game, 'Data')), game);
  const parent = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'yarmm-'));
  fsx.mkdirSync(pathx.join(parent, 'Rimworld', 'Data', 'Core'), { recursive: true });
  assert.equal(pathsx.resolveGameDir(parent).toLowerCase(), pathx.join(parent, 'Rimworld').toLowerCase()); // Windows ignores folder-name case
  assert.equal(pathsx.resolveGameDir(fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'yarmm-'))), '');
});

test('registry entries carry the exe path too', () => {
  const out = 'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\1\n    gameName    REG_SZ    RimWorld\n    path    REG_SZ    E:\\Games\\Rimworld\n    exe    REG_SZ    E:\\Games\\Rimworld\\RimWorldWin64.exe\n';
  assert.deepEqual(pathsx.parseRegEntries(out), [{ path: 'E:\\Games\\Rimworld', exe: 'E:\\Games\\Rimworld\\RimWorldWin64.exe' }]);
});

test('validate reports conflicts, load-order problems, missing core and _steam spellings', () => {
  const mk = (id, o = {}) => parseAbout(about({ id, ...o }));
  const a = mk('a.one', { after: ['b.two'] });
  const b = mk('b.two');
  const c = parseAbout('<ModMetaData><name>C</name><packageId>c.three</packageId><incompatibleWith><li>a.one</li></incompatibleWith></ModMetaData>');
  const d = mk('d.four', { deps: [{ id: 'e.five' }] });
  const e = mk('e.five_steam');
  const mods = [a, b, c, d, e];
  const byId = indexById(mods);
  const issues = validate(['a.one', 'b.two', 'c.three', 'd.four', 'e.five_steam'], byId, '1.5', mods);
  const kinds = issues.map((i) => i.kind).sort();
  assert.ok(kinds.includes('core') && kinds.includes('conflict') && kinds.includes('order'));
  assert.ok(!kinds.includes('dependency')); // e.five is satisfied by the _steam copy
  assert.equal(issues.find((i) => i.kind === 'order').fix.sort, true);
  const ok = validate(['ludeon.rimworld', 'b.two', 'a.one'], new Map([...byId, ['ludeon.rimworld', mk('ludeon.rimworld')]]), '1.5', mods);
  assert.deepEqual(ok.filter((i) => i.kind === 'order' || i.kind === 'conflict'), []);
});

const { ensureOfficial } = require('../src/core/official');
test('official content is switched on by default unless the user turned it off, and stays where the sort put it', () => {
  const all = ['ludeon.rimworld', 'ludeon.rimworld.royalty', 'ludeon.rimworld.ideology', 'ludeon.rimworld.biotech'];
  const r = ensureOfficial(['a.mod'], all);
    assert.deepEqual(r.added.sort(), [...all].sort());
  for (const id of all) assert.ok(r.active.includes(id));
  const off = ensureOfficial(['ludeon.rimworld', 'a.mod'], all, ['ludeon.rimworld.royalty']);
  assert.ok(!off.active.includes('ludeon.rimworld.royalty')); // turned off by hand stays off
  assert.deepEqual(off.active.filter((x) => x.startsWith('ludeon.')), ['ludeon.rimworld', 'ludeon.rimworld.ideology', 'ludeon.rimworld.biotech']);
  const pre = ensureOfficial(['brrainz.harmony', 'ludeon.rimworld', 'a.mod'], all);
  assert.equal(pre.active[0], 'brrainz.harmony'); // a mod placed before Core is not moved
  assert.equal(pre.active.indexOf('ludeon.rimworld.royalty'), 2); // DLC lands right after Core
  assert.deepEqual(ensureOfficial(['ludeon.rimworld'], ['ludeon.rimworld.anomaly'], []).active, ['ludeon.rimworld', 'ludeon.rimworld.anomaly']);
  assert.deepEqual(ensureOfficial(['x'], []).added, []); // nothing installed, nothing added
});
