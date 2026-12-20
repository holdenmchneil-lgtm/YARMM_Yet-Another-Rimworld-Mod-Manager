'use strict';
const $ = (s) => document.querySelector(s);
const call = (...a) => window.api.call(...a);

function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) {
    if (k == null || k === false) continue;
    e.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return e;
}

const S = { mods: [], byId: new Map(), active: [], issues: [], gameVersion: '', dirty: false, loaded: false, found: {} };
const LINK_LABEL = { workshop: 'Steam', github: 'GitHub', forums: 'Forums', nexus: 'Nexus' };
const allLinks = (m) => ({ ...(m.links || {}), ...(S.found[m.packageId] || {}) });
const openLink = (u) => call('shell:open', u.replace(/^http:/, 'https:')).catch((e) => toast(e.message, true));
const linkBadges = (m) => Object.entries(allLinks(m)).map(([k, u]) => h('span', { class: 'badge link', title: u, onclick: () => openLink(u) }, LINK_LABEL[k]));
const WS = { page: 1, total: null, meta: null };
const PAGE_SIZE = 30;

// ---------- helpers ----------
let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), err ? 6000 : 3000);
}
const guard = (fn) => async (...a) => {
  try {
    return await fn(...a);
  } catch (e) {
    toast(e.message || String(e), true);
  }
};
// window.prompt() does not exist in Electron, so use a <dialog>
function askText(label, def = '') {
  return new Promise((resolve) => {
    const d = $('#askDialog');
    $('#askLabel').textContent = label;
    const i = $('#askInput');
    i.value = def;
    d.returnValue = '';
    d.addEventListener('close', () => resolve(d.returnValue === 'ok' ? i.value.trim() : null), { once: true });
    d.showModal();
    i.focus();
  });
}
function setStatus() {
  $('#status').textContent = S.loaded
    ? `RimWorld ${S.gameVersion || '?'} · ${S.active.length} active · ${S.mods.length} installed${S.dirty ? ' · UNSAVED CHANGES' : ''}`
    : '';
}

// ---------- tabs ----------
function showTab(name) {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('main > section').forEach((s) => (s.hidden = s.id !== 'tab-' + name));
  if (name === 'lists') renderLists();
  if (name === 'browse') initBrowse();
  if (name === 'settings') renderSettings();
}
$('#tabs').addEventListener('click', (e) => e.target.dataset.tab && showTab(e.target.dataset.tab));

// ---------- library ----------
const OFFICIAL = (id) => id === 'ludeon.rimworld' || id.startsWith('ludeon.rimworld.');

const loadLibrary = guard(async (keepActive = false) => {
  const r = await call('mods:scan');
  S.mods = r.mods;
  S.byId = new Map();
  for (const m of r.mods) if (m.packageId && !S.byId.has(m.packageId)) S.byId.set(m.packageId, m);
  S.gameVersion = r.gameVersion;
  S.loaded = true;
  if (keepActive) {
    S.issues = await call('mods:check', S.active);
  } else {
    S.active = r.active;
    S.issues = r.issues;
    S.dirty = false;
  }
  renderLibrary();
});

const recheck = guard(async () => {
  S.issues = await call('mods:check', S.active);
  renderLibrary();
});

function changed() {
  S.dirty = true;
  renderLibrary();
  recheck();
}

function move(id, beforeId) {
  S.active = S.active.filter((x) => x !== id);
  const i = beforeId ? S.active.indexOf(beforeId) : -1;
  if (i < 0) S.active.push(id);
  else S.active.splice(i, 0, id);
  changed();
}
const enable = (id) => !S.active.includes(id) && move(id, null);
const disable = (id) => {
  S.active = S.active.filter((x) => x !== id);
  changed();
};

let dragId = null;

function row(id, m, mode, flagMap) {
  const issue = flagMap.get(id);
  const flagTitle = S.issues.filter((i) => i.id === id).map((i) => i.msg).join('\n');
  const li = h(
    'li',
    { draggable: true, 'data-id': id },
    mode === 'active' && h('span', { class: 'by' }, S.active.indexOf(id) + 1),
    h('span', { class: 'name', title: m ? m.packageId : id }, m ? m.name : id, ' ', m && m.author ? h('span', { class: 'by' }, 'by ' + m.author) : null),
    issue && h('span', { class: 'flag-' + issue.level, title: flagTitle }, issue.level === 'error' ? '✖' : '⚠'),
    m && h('span', { class: 'badge ' + m.source }, m.source),
    m && linkBadges(m),
    mode === 'active'
      ? h('button', { title: 'Disable', onclick: () => disable(id) }, '−')
      : [
          h('button', { title: 'Enable', onclick: () => enable(id) }, '+'),
          m && m.source !== 'official' && h('button', { title: 'Look for this mod on GitHub', onclick: () => crossCheck(m) }, '🔎'),
          m && m.source !== 'official' && h('button', { title: 'Move folder to recycle bin', onclick: () => removeMod(m) }, '🗑'),
        ]
  );
  li.addEventListener('dragstart', (e) => {
    dragId = id;
    e.dataTransfer.effectAllowed = 'move';
  });
  li.addEventListener('dblclick', () => (mode === 'active' ? disable(id) : enable(id)));
  if (mode === 'active') {
    li.addEventListener('dragover', (e) => {
      e.preventDefault();
      li.classList.add('dragover');
    });
    li.addEventListener('dragleave', () => li.classList.remove('dragover'));
    li.addEventListener('drop', (e) => {
      e.preventDefault();
      li.classList.remove('dragover');
      if (dragId && dragId !== id) move(dragId, id);
      dragId = null;
    });
  }
  return li;
}

function renderLibrary() {
  const flagMap = new Map();
  for (const i of S.issues) {
    const cur = flagMap.get(i.id);
    if (!cur || i.level === 'error') flagMap.set(i.id, i);
  }
  const activeUl = $('#activeList');
  activeUl.replaceChildren(...S.active.map((id) => row(id, S.byId.get(id), 'active', flagMap)));
  $('#activeCount').textContent = `(${S.active.length})`;

  const q = $('#libFilter').value.trim().toLowerCase();
  const src = $('#libSource').value;
  const act = new Set(S.active);
  const avail = S.mods
    .filter((m) => m.valid && !act.has(m.packageId))
    .filter((m) => !src || m.source === src)
    .filter((m) => {
      const v = $('#libAvail').value;
      if (!v) return true;
      const l = allLinks(m);
      const n = Object.keys(l).length;
      return v === 'nosteam' ? !l.workshop : v === 'single' ? n === 1 : v === 'multi' ? n > 1 : n === 0;
    })
    .filter((m) => !q || `${m.name} ${m.author} ${m.packageId}`.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
  $('#availList').replaceChildren(...avail.map((m) => row(m.packageId, m, 'avail', flagMap)));
  $('#availCount').textContent = `(${avail.length})`;

  $('#issues').replaceChildren(
    ...S.issues.map((i) =>
      h(
        'div',
        { class: 'issue' },
        h('span', { class: 'flag-' + i.level }, i.level === 'error' ? '✖' : '⚠'),
        h('span', {}, i.msg),
        i.fix && i.fix.workshopId && h('button', { onclick: () => startDownload([i.fix.workshopId]) }, 'Download dependency')
      )
    )
  );
  setStatus();
}

const removeMod = guard(async (m) => {
  if (!confirm(`Move "${m.name}" to the recycle bin?\n${m.folder}`)) return;
  if (S.active.includes(m.packageId)) S.active = S.active.filter((x) => x !== m.packageId);
  await call('mods:remove', m.folder);
  await loadLibrary(true);
});

$('#activeList').addEventListener('dragover', (e) => e.preventDefault());
$('#activeList').addEventListener('drop', (e) => {
  if (e.target === $('#activeList') && dragId) move(dragId, null);
  dragId = null;
});
$('#libFilter').addEventListener('input', renderLibrary);
$('#libSource').addEventListener('change', renderLibrary);
$('#libAvail').addEventListener('change', renderLibrary);
const crossCheck = guard(async (m) => {
  const r = await call('xcheck:github', m.packageId);
  if (!r.length) return toast(`No GitHub match found for ${m.name}`);
  S.found[m.packageId] = { ...(S.found[m.packageId] || {}), github: r[0].url };
  renderLibrary();
  toast(`Possible GitHub match: ${r[0].id} (${r[0].stars} stars)`);
});
$('#btnReload').addEventListener('click', () => loadLibrary(false));
$('#btnApply').addEventListener(
  'click',
  guard(async () => {
    const ids = await call('mods:apply', S.active);
    S.active = ids;
    S.dirty = false;
    await recheck();
    toast(`Saved ${ids.length} active mods to ModsConfig.xml`);
  })
);
$('#btnSort').addEventListener(
  'click',
  guard(async () => {
    const r = await call('mods:sort', S.active);
    S.active = r.order;
    changed();
    toast(r.cycles.length ? `Sorted, but ${r.cycles.length} mods form a load-order loop and were left in place` : 'Sorted by dependencies and load order rules', !!r.cycles.length);
  })
);
$('#btnClear').addEventListener('click', () => {
  if (!confirm('Disable all mods? Core and official DLC stay enabled.')) return;
  S.active = S.active.filter(OFFICIAL);
  changed();
});
$('#btnSaveList').addEventListener(
  'click',
  guard(async () => {
    const name = await askText('Modlist name');
    if (!name) return;
    const mods = S.active.map((id) => {
      const m = S.byId.get(id);
      return { packageId: id, name: m ? m.name : id, workshopId: m ? m.workshopId : '' };
    });
    await call('lists:save', name, mods);
    toast(`Saved modlist "${name}"`);
  })
);
for (const [btn, kind] of [['#btnImportZip', 'zip'], ['#btnImportFolder', 'folder']]) {
  $(btn).addEventListener(
    'click',
    guard(async () => {
      const r = await call('mods:importLocal', kind);
      if (r) {
        toast('Imported mod');
        await loadLibrary(true);
      }
    })
  );
}

// ---------- modlists ----------
const renderLists = guard(async () => {
  const lists = await call('lists:list');
  $('#listsList').replaceChildren(
    ...(lists.length
      ? lists.map((l) =>
          h(
            'li',
            {},
            h('span', { class: 'name' }, l.name, ' ', h('span', { class: 'by' }, `${l.count} mods`)),
            h('button', { class: 'primary', onclick: () => applyList(l.name) }, 'Load'),
            h('button', { onclick: guard(async () => { const p = await export_(l.name); if (p) toast('Exported to ' + p); }) }, 'Export'),
            h('button', { onclick: guard(async () => { if (confirm(`Delete modlist "${l.name}"?`)) { await call('lists:remove', l.name); renderLists(); } }) }, 'Delete')
          )
        )
      : [h('li', {}, 'No saved modlists yet. Save one from the Library tab.')])
  );
});
const export_ = (name) => call('lists:export', name);

const applyList = guard(async (name) => {
  if (!S.loaded) await loadLibrary();
  let plan = await call('lists:plan', name);
  if (plan.missing.length) {
    const dl = plan.missing.filter((m) => m.workshopId).map((m) => m.workshopId);
    const msg = `${plan.missing.length} mod(s) in "${name}" are not installed (${dl.length} have Workshop ids).` + (dl.length ? `\n\nDownload those ${dl.length} now?` : '');
    if (dl.length && confirm(msg)) {
      await startDownload(dl);
      plan = await call('lists:plan', name);
    } else if (!dl.length) {
      toast(`${plan.missing.length} mods from the list are not installed and have no Workshop id`, true);
    }
  }
  S.active = plan.active;
  showTab('library');
  changed();
  if (plan.missing.length) toast(`${plan.missing.length} mod(s) from the list are still missing`, true);
});
$('#btnImportList').addEventListener(
  'click',
  guard(async () => {
    const r = await call('lists:import');
    if (r) {
      toast(`Imported "${r.name}"`);
      renderLists();
    }
  })
);

// ---------- browse ----------
const initBrowse = guard(async () => {
  if (WS.meta) return;
  WS.meta = await call('workshop:meta');
  WS.gh = await call('github:meta');
  fillSorts();
  $('#wsPeriod').replaceChildren(...Object.entries(WS.meta.periods).map(([k, v]) => h('option', { value: k, selected: k === '7' }, v)));
  $('#wsVersion').replaceChildren(h('option', { value: '' }, 'Any game version'), ...WS.meta.versions.map((v) => h('option', { value: v }, v)));
  $('#wsType').replaceChildren(h('option', { value: '' }, 'Any type'), ...WS.meta.types.map((v) => h('option', { value: v }, v)));
  syncPeriod();
  await doSearch(1);
});
const isGh = () => $('#wsSource').value === 'github';
function fillSorts() {
  const sorts = isGh() ? WS.gh.sorts : WS.meta.sorts;
  $('#wsSort').replaceChildren(...Object.entries(sorts).map(([k, v]) => h('option', { value: k }, v)));
  for (const id of ['#wsPeriod', '#wsVersion', '#wsType']) $(id).hidden = isGh();
}
function syncPeriod() {
  $('#wsPeriod').disabled = $('#wsSort').value !== 'trend' || !!$('#wsText').value.trim();
}
const doSearch = guard(async (page) => {
  WS.page = page;
  $('#wsGrid').replaceChildren(h('p', {}, 'Loading...'));
  const text = $('#wsText').value.trim();
  const r = isGh()
    ? await call('github:search', { text, sort: $('#wsSort').value, page })
    : await call('workshop:search', { text, sort: $('#wsSort').value, days: $('#wsPeriod').value, version: $('#wsVersion').value, type: $('#wsType').value, page });
  WS.total = r.total;
  const installed = new Set(S.mods.map((m) => m.workshopId).filter(Boolean));
  $('#wsGrid').replaceChildren(
    ...(r.items.length
      ? r.items.map((it) =>
          h(
            'div',
            { class: 'card' },
            h('img', { src: it.image, alt: '', loading: 'lazy' }),
            h('div', { class: 'body' }, h('div', { class: 't' }, it.title), h('div', { class: 'a' }, it.author + (it.stars != null ? ` · ${it.stars} stars · ${it.updated}` : '')), it.description && h('div', { class: 'd' }, it.description)),
            h(
              'div',
              { class: 'btns' },
              isGh()
                ? h('button', { class: 'primary', onclick: () => installGithub(it.id) }, 'Install latest')
                : h('button', { class: installed.has(it.id) ? '' : 'primary', onclick: () => startDownload([it.id]) }, installed.has(it.id) ? 'Reinstall' : 'Download'),
              h('button', { onclick: guard(() => call('shell:open', it.url)) }, isGh() ? 'GitHub' : 'Steam')
            )
          )
        )
      : [h('p', {}, 'No results.')])
  );
  const pages = WS.total ? Math.ceil(WS.total / PAGE_SIZE) : null;
  $('#wsPage').textContent = `Page ${page}` + (pages ? ` of ${pages}` : '') + (WS.total ? ` (${WS.total.toLocaleString()} results)` : '');
  $('#wsPrev').disabled = page <= 1;
  $('#wsNext').disabled = r.items.length === 0 || (pages ? page >= pages : false);
});
$('#wsSource').addEventListener('change', () => { fillSorts(); syncPeriod(); doSearch(1); });
const installGithub = guard(async (fullName) => {
  toast(`Installing ${fullName}...`);
  await call('github:install', fullName);
  toast(`Installed ${fullName}`);
  await loadLibrary(true);
});
$('#wsGo').addEventListener('click', () => doSearch(1));
$('#wsText').addEventListener('keydown', (e) => e.key === 'Enter' && doSearch(1));
$('#wsText').addEventListener('input', syncPeriod);
$('#wsSort').addEventListener('change', () => { syncPeriod(); doSearch(1); });
$('#wsPeriod').addEventListener('change', () => doSearch(1));
$('#wsVersion').addEventListener('change', () => doSearch(1));
$('#wsType').addEventListener('change', () => doSearch(1));
$('#wsPrev').addEventListener('click', () => doSearch(WS.page - 1));
$('#wsNext').addEventListener('click', () => doSearch(WS.page + 1));
$('#wsDownloadIds').addEventListener(
  'click',
  guard(async () => {
    const ids = await call('workshop:parseIds', $('#wsIds').value);
    if (!ids.length) return toast('No Workshop ids found in that text', true);
    await startDownload(ids);
  })
);
$('#wsCollection').addEventListener(
  'click',
  guard(async () => {
    const items = await call('workshop:collection', $('#wsIds').value.trim());
    if (!items.length) return toast('That collection looks empty', true);
    if (confirm(`Collection has ${items.length} items. Download them all?`)) await startDownload(items.map((i) => i.id));
  })
);

let busy = false;
async function startDownload(ids) {
  if (busy) return toast('A download is already running', true);
  busy = true;
  showTab('browse');
  $('#status').textContent = `Downloading ${ids.length} item(s)...`;
  try {
    const r = await call('dl:start', ids);
    toast(`Installed ${r.installed.length}` + (r.failed.length ? `, failed ${r.failed.length} (see log)` : ''), r.failed.length > 0);
  } catch (e) {
    toast(e.message, true);
  } finally {
    busy = false;
    await loadLibrary(true);
  }
}
window.api.onLog((line) => {
  const pre = $('#log');
  pre.textContent += line + '\n';
  if (pre.textContent.length > 200000) pre.textContent = pre.textContent.slice(-100000);
  pre.scrollTop = pre.scrollHeight;
});

// ---------- settings ----------
const renderSettings = guard(async () => {
  const s = await call('settings:get');
  $('#setGameDir').value = s.gameDir || '';
  $('#setSteamcmd').value = s.steamcmdPath || '';
  $('#setConfig').value = s.configFile || '';
  $('#setGithub').value = s.githubToken || '';
});
async function useGameDir(dir) {
  await call('settings:set', { gameDir: dir });
  $('#setGameDir').value = dir;
  S.loaded = false;
  await loadLibrary(false);
  if (S.loaded) showTab('library');
}
$('#btnPickGame').addEventListener('click', guard(async () => { const d = await call('dialog:folder'); if (d) await useGameDir(d); }));
$('#btnDetect').addEventListener(
  'click',
  guard(async () => {
    const found = await call('gog:detect');
    if (!found.length) return toast('No GOG install found automatically. Use Browse and pick the folder containing Data and Mods.', true);
    $('#detected').replaceChildren(...found.map((p) => h('button', { onclick: guard(() => useGameDir(p)) }, p)));
    if (found.length === 1) await useGameDir(found[0]);
  })
);
$('#btnSaveSteamcmd').addEventListener('click', guard(async () => { await call('settings:set', { steamcmdPath: $('#setSteamcmd').value.trim() }); toast('Saved'); }));

$('#btnSaveGithub').addEventListener('click', guard(async () => { await call('settings:set', { githubToken: $('#setGithub').value.trim() }); toast('Saved'); }));

// ---------- start ----------
(async () => {
  try {
    const s = await call('settings:get');
    if (s.gameDir) return await loadLibrary(false);
    const found = await call('gog:detect');
    if (found.length === 1) return await useGameDir(found[0]);
    showTab('settings');
    toast(found.length ? 'Several installs found. Pick one in Settings.' : 'Pick your RimWorld folder in Settings.', true);
    if (found.length) $('#detected').replaceChildren(...found.map((p) => h('button', { onclick: guard(() => useGameDir(p)) }, p)));
  } catch (e) {
    toast(e.message, true);
  }
})();
