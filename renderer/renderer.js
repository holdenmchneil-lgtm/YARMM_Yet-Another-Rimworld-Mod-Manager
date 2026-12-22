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
const WS = { page: 1, total: null, meta: null, gh: null };
const CL = { page: 1, total: null };
const PER_CHOICES = [10, 20, 50, 100];
const getPer = () => {
  try {
    const v = Number(localStorage.getItem('perPage'));
    return PER_CHOICES.includes(v) ? v : 20;
  } catch {
    return 20;
  }
};
const setPer = (v) => {
  try {
    localStorage.setItem('perPage', String(v));
  } catch {
    /* remembering the choice is a nicety */
  }
};
const fillPer = (sel) => sel.replaceChildren(...PER_CHOICES.map((n) => h('option', { value: String(n), selected: n === getPer() }, `${n} per page`)));
const statLine = (it) => [it.rating != null && it.rating > 0 ? '★ ' + it.rating : '', it.favorites != null ? it.favorites.toLocaleString() + ' favorited' : ''].filter(Boolean).join(' · ');
const fmtBytes = (b) => (b == null ? 'unknown' : b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1048576)) + ' MB');
function spaceText(sp) {
  let t = `Needs about ${fmtBytes(sp.required)} for ${sp.count} new mod${sp.count === 1 ? '' : 's'}`;
  if (sp.unknown) t += ` (${sp.unknown} with unknown size)`;
  if (sp.skipped) t += `, ${sp.skipped} already installed`;
  t += `. Free on ${sp.gameDrive}: ${fmtBytes(sp.free)}`;
  if (!sp.sameDrive) t += `; download area ${sp.stagingDrive}: ${fmtBytes(sp.freeStaging)} free`;
  t += '. Mods these require are not counted.';
  if (!sp.ok) t += ` NOT ENOUGH SPACE: short by about ${fmtBytes(sp.shortBy)}.`;
  return t;
}
const fillSpace = async (ids) => {
  const box = $('#spaceBox');
  try {
    const sp = await call('space:forIds', ids);
    if (!box) return;
    box.textContent = spaceText(sp);
    box.className = 'space ' + (sp.ok ? 'ok' : 'flag-error');
  } catch (e) {
    if (box) box.textContent = 'Could not check disk space: ' + e.message;
  }
};
const LINK_LABEL = { workshop: 'Steam', github: 'GitHub', forums: 'Forums', nexus: 'Nexus' };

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
function problemCounts() {
  const e = S.issues.filter((i) => i.level === 'error').length;
  const w = S.issues.length - e;
  return (e ? ` · ${e} error${e === 1 ? '' : 's'}` : '') + (w ? ` · ${w} warning${w === 1 ? '' : 's'}` : '');
}
function setStatus() {
  $('#status').textContent = S.loaded
    ? `RimWorld ${S.gameVersion || '?'} · ${S.active.length} active · ${S.mods.length} installed${S.dirty ? ' · UNSAVED CHANGES' : ''}${problemCounts()}`
    : '';
}
const allLinks = (m) => ({ ...(m.links || {}), ...(S.found[m.packageId] || {}) });
const openLink = (u) => call('shell:open', String(u).replace(/^http:/, 'https:')).catch((e) => toast(e.message, true));
const installedWorkshopIds = () => new Set(S.mods.map((m) => m.workshopId).filter(Boolean));
const linkBadges = (m) => Object.entries(allLinks(m)).map(([k, u]) => h('span', { class: 'badge link', title: u, onclick: () => openLink(u) }, LINK_LABEL[k]));

// ---------- tabs ----------
function showTab(name) {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('main > section').forEach((s) => (s.hidden = s.id !== 'tab-' + name));
  if (name === 'lists') renderLists();
  if (name === 'browse') initBrowse();
  if (name === 'settings') renderSettings();
}
$('#tabs').addEventListener('click', (e) => e.target.dataset.tab && showTab(e.target.dataset.tab));

function showSub(name) {
  document.querySelectorAll('.subtabs button').forEach((b) => b.classList.toggle('on', b.dataset.sub === name));
  $('#sub-saved').hidden = name !== 'saved';
  $('#sub-collections').hidden = name !== 'collections';
  if (name === 'collections') initCollections();
}
document.querySelector('.subtabs').addEventListener('click', (e) => e.target.dataset.sub && showSub(e.target.dataset.sub));

// ---------- detail dialog (mods, collections, GitHub repos, saved lists) ----------
const detailDlg = $('#detailDialog');
$('#detailClose').addEventListener('click', () => detailDlg.close());
detailDlg.addEventListener('click', (e) => e.target === detailDlg && detailDlg.close());

const DETAIL_CALL = { workshop: 'workshop:details', collection: 'workshop:collectionDetail', github: 'github:detail', local: 'local:detail' };

async function openDetail(kind, id) {
  $('#detailBody').replaceChildren(h('p', {}, 'Loading...'));
  if (!detailDlg.open) detailDlg.showModal();
  try {
    renderDetail(await call(DETAIL_CALL[kind], id));
  } catch (e) {
    $('#detailBody').replaceChildren(h('p', { class: 'flag-error' }, e.message));
  }
}

function renderDetail(d) {
  const close = () => detailDlg.close();
  const actions = [];
  if (d.kind === 'workshop') actions.push(dlButton('workshop', d.id, d.title, true));
  if (d.kind === 'collection') {
    const ids = d.items.map((i) => i.id);
    actions.push(
      h('button', { class: 'primary', onclick: guard(async () => {
        const name = await askText('Save as modlist named', d.title);
        if (!name) return;
        await call('lists:fromCollection', name, d.items);
        close();
        await applyList(name);
      }) }, 'Save as modlist and activate'),
      h('button', { onclick: guard(async () => {
        const name = await askText('Save as modlist named', d.title);
        if (!name) return;
        await call('lists:fromCollection', name, d.items);
        toast(`Saved modlist "${name}" (${d.items.length} mods)`);
      }) }, 'Save as modlist'),
      h('button', { onclick: guard(async () => {
        const sp = await call('space:forIds', ids);
        if (!sp.ok && !confirm(spaceText(sp) + '\n\nStart the download anyway?')) return;
        startDownload(d.items.map((i) => ({ id: i.id, title: i.title })));
        toast(`Queued ${ids.length} mods`);
      }) }, `Download all (${ids.length})`)
    );
  }
  if (d.kind === 'github') actions.push(dlButton('github', d.id, d.title, true));
  if (d.kind === 'list') {
    actions.push(
      h('button', { class: 'primary', onclick: () => { close(); applyList(d.id); } }, 'Load (download missing and activate)'),
      h('button', { onclick: () => copyLinks(d.id) }, 'Copy Workshop links')
    );
  }
  if (d.kind === 'local') for (const [k, u] of Object.entries(d.links || {})) actions.push(h('button', { onclick: () => openLink(u) }, `Open on ${LINK_LABEL[k]}`));
  if (d.url) actions.push(h('button', { onclick: () => openLink(d.url) }, d.kind === 'github' ? 'Open on GitHub' : 'Open on Steam'));

  const spaceIds = d.kind === 'collection' ? d.items.map((i) => i.id) : d.kind === 'list' ? d.items.filter((i) => i.id && i.status === 'missing').map((i) => i.id) : [];
  $('#detailBody').replaceChildren(...[
    h('div', { class: 'd-head' },
      d.image && h('img', { src: d.image, alt: '' }),
      h('div', {}, h('h3', {}, d.title), d.author && h('div', { class: 'by' }, 'by ' + d.author), ratingLine(d.rating),
        d.tags && d.tags.length ? h('div', { class: 'tagrow' }, d.tags.map((t) => h('span', { class: 'badge' }, t))) : null)),
    d.meta && d.meta.length ? h('dl', { class: 'meta' }, d.meta.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) : null,
    spaceIds.length ? h('div', { class: 'space', id: 'spaceBox' }, 'Checking disk space...') : null,
    h('div', { class: 'd-actions' }, actions),
    d.description ? h('pre', { class: 'desc' }, d.description) : null,
    d.items && d.items.length
      ? contentsBlock(d.items)
      : null
  ].filter(Boolean));
  if (spaceIds.length) fillSpace(spaceIds);
}

function ratingLine(r) {
  if (!r || (r.stars == null && r.count == null)) return null;
  const full = Math.round(r.stars || 0);
  return h('div', { class: 'rating-line' },
    r.stars != null ? h('span', { class: 'stars', title: `${r.stars} of 5` }, '★'.repeat(full), h('span', { class: 'off' }, '★'.repeat(5 - full))) : null,
    r.count != null ? ` ${r.count.toLocaleString()} ratings` : null);
}

// Contents list with a search box, so a mod can be looked for before downloading the collection
function contentsBlock(items) {
  const title = h('h2', {}, `Contents (${items.length})`);
  const list = h('ul', { class: 'plain d-items' });
  const search = h('input', { type: 'search', class: 'd-search', placeholder: 'Search this list for a mod' });
  const paint = () => {
    const q = search.value.trim().toLowerCase();
    const shown = q ? items.filter((it) => it.title.toLowerCase().includes(q) || String(it.id || '').includes(q)) : items;
    title.textContent = q ? `Contents (${shown.length} of ${items.length})` : `Contents (${items.length})`;
    list.replaceChildren(...(shown.length ? shown.map((it) =>
      h('li', {},
        it.status ? h('span', { class: it.status === 'installed' ? 'ok' : 'flag-error' }, it.status === 'installed' ? '✔' : '✖') : null,
        h('span', { class: 'name' + (it.id ? ' clickable' : ''), onclick: it.id ? () => openDetail('workshop', it.id) : null }, it.title))
    ) : [h('li', {}, 'No mod in this list matches.')]));
  };
  search.addEventListener('input', paint);
  paint();
  return h('div', {}, title, search, list);
}

const copyLinks = guard(async (name) => {
  const r = await call('lists:workshopLinks', name);
  if (!r.count) return toast('None of the mods in this list have a Workshop id', true);
  await navigator.clipboard.writeText(r.text);
  toast(`Copied ${r.count} Workshop link(s)` + (r.skipped ? `. ${r.skipped} mod(s) are not from the Workshop and were left out` : ''));
});

// ---------- library ----------
const OFFICIAL = (id) => id === 'ludeon.rimworld' || id.startsWith('ludeon.rimworld.');

const loadLibrary = guard(async (keepActive = false) => {
  const r = await call('mods:scan');
  S.mods = r.mods;
  S.byId = new Map();
  for (const m of r.mods) if (m.packageId && !S.byId.has(m.packageId)) S.byId.set(m.packageId, m);
  S.gameVersion = r.gameVersion;
  S.loaded = true;
  if (!keepActive) {
    S.active = r.active;
    S.dirty = false;
  }
  // Core and every installed DLC are on by default, unless the user switched one off by hand
  const o = await call('mods:withOfficial', S.active);
  if (o.added.length) {
    S.active = o.active;
    S.dirty = true;
    toast(`Switched on official content that was off: ${o.added.map(officialName).join(', ')}. Press Apply to game to save.`);
  }
  S.issues = await call('mods:check', S.active);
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
const officialName = (id) => (id === 'ludeon.rimworld' ? 'Core' : id.replace('ludeon.rimworld.', '').replace(/^./, (c) => c.toUpperCase()));
const enable = guard(async (id) => {
  if (S.active.includes(id)) return;
  if (OFFICIAL(id)) {
    await call('official:set', id, true); // official content goes back to its usual place
    S.active = (await call('mods:withOfficial', [...S.active])).active;
    return changed();
  }
  move(id, null);
});
const disable = guard(async (id) => {
  if (OFFICIAL(id)) await call('official:set', id, false); // remembered, so it is not switched back on
  S.active = S.active.filter((x) => x !== id);
  changed();
});

let dragId = null;

// ---- multi-select (checkboxes; shift-click selects a range) ----
const SEL = { active: new Set(), avail: new Set() };
let lastPick = { active: null, avail: null };
let shownOrder = { active: [], avail: [] };
function pick(mode, id, e) {
  const sel = SEL[mode];
  const on = e.target.checked;
  const last = lastPick[mode];
  if (e.shiftKey && last && last !== id) {
    const order = shownOrder[mode];
    const a = order.indexOf(last);
    const b = order.indexOf(id);
    if (a >= 0 && b >= 0) for (const x of order.slice(Math.min(a, b), Math.max(a, b) + 1)) on ? sel.add(x) : sel.delete(x);
  } else on ? sel.add(id) : sel.delete(id);
  lastPick[mode] = id;
  renderLibrary();
}
const bulkEnable = guard(async (ids) => {
  const have = new Set(S.active);
  const add = ids.filter((id) => !have.has(id));
  if (!add.length) return toast('Nothing to enable');
  for (const id of add.filter(OFFICIAL)) await call('official:set', id, true);
  S.active.push(...add);
  S.active = (await call('mods:withOfficial', S.active)).active;
  SEL.avail.clear();
  changed();
  toast(`Enabled ${add.length} mods. Use Auto-sort to put them in load order.`);
});
const bulkDisable = (ids) => {
  const drop = new Set(ids.filter((id) => !OFFICIAL(id)));
  if (!drop.size) return toast('Core and official DLC stay enabled', true);
  S.active = S.active.filter((x) => !drop.has(x));
  SEL.active.clear();
  changed();
  toast(`Disabled ${drop.size} mods`);
};

function row(id, m, mode, flagMap) {
  const issue = flagMap.get(id);
  const flagTitle = S.issues.filter((i) => i.id === id).map((i) => i.msg).join('\n');
  const sel = SEL[mode];
  const li = h(
    'li',
    { draggable: true, 'data-id': id, class: sel.has(id) ? 'sel' : '' },
    h('input', { type: 'checkbox', checked: sel.has(id), title: 'Select (shift-click for a range)', onclick: (e) => pick(mode, id, e) }),
    mode === 'active' && h('span', { class: 'by' }, S.active.indexOf(id) + 1),
    h('span', { class: 'name' + (m ? ' clickable' : ''), title: m ? m.packageId : id, onclick: m ? () => openDetail('local', id) : null },
      m ? m.name : id, ' ', m && m.author ? h('span', { class: 'by' }, 'by ' + m.author) : null),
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
  const q = $('#libFilter').value.trim().toLowerCase();
  const matches = (id, m) => !q || `${m ? m.name : ''} ${m ? m.author : ''} ${id}`.toLowerCase().includes(q);
  const activeShown = S.active.filter((id) => matches(id, S.byId.get(id)));
  shownOrder.active = activeShown;
  for (const id of [...SEL.active]) if (!S.active.includes(id)) SEL.active.delete(id);
  $('#activeList').replaceChildren(...activeShown.map((id) => row(id, S.byId.get(id), 'active', flagMap)));
  $('#activeCount').textContent = q ? `(${activeShown.length} of ${S.active.length})` : `(${S.active.length})`;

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
    .filter((m) => matches(m.packageId, m))
    .sort((a, b) => a.name.localeCompare(b.name));
  shownOrder.avail = avail.map((m) => m.packageId);
  for (const id of [...SEL.avail]) if (!shownOrder.avail.includes(id)) SEL.avail.delete(id);
  $('#availList').replaceChildren(...avail.map((m) => row(m.packageId, m, 'avail', flagMap)));
  $('#availCount').textContent = `(${avail.length})`;
  $('#btnEnableAll').textContent = `Enable all (${avail.length})`;
  $('#btnEnableAll').disabled = !avail.length;
  $('#btnEnableSel').textContent = `Enable selected (${SEL.avail.size})`;
  $('#btnEnableSel').disabled = !SEL.avail.size;
  $('#btnDisableSel').textContent = `Disable selected (${SEL.active.size})`;
  $('#btnDisableSel').disabled = !SEL.active.size;
  $('#availSelAll').checked = avail.length > 0 && SEL.avail.size === avail.length;
  $('#actSelAll').checked = activeShown.length > 0 && activeShown.every((id) => SEL.active.has(id));

  renderProblems();
  setStatus();
}

const KIND_TITLE = { core: 'Core', 'missing-mod': 'Active but not installed', dependency: 'Missing dependencies', conflict: 'Conflicts (incompatible mods)', order: 'Load order', version: 'Game version', duplicate: 'Duplicates' };
const KIND_ORDER = ['core', 'conflict', 'dependency', 'missing-mod', 'order', 'version', 'duplicate'];

function jumpToMod(id) {
  if (!shownOrder.active.includes(id) && S.active.includes(id)) {
    $('#libFilter').value = '';
    renderLibrary();
  }
  const li = [...document.querySelectorAll('#activeList li')].find((x) => x.dataset.id === id);
  if (!li) return;
  li.scrollIntoView({ block: 'center' });
  li.classList.add('flash');
  setTimeout(() => li.classList.remove('flash'), 1800);
}

function renderProblems() {
  const box = $('#problems');
  const errors = S.issues.filter((i) => i.level === 'error').length;
  const warns = S.issues.length - errors;
  $('#problemsSummary').textContent = S.issues.length
    ? `Problems: ${errors} error${errors === 1 ? '' : 's'}, ${warns} warning${warns === 1 ? '' : 's'}`
    : 'No problems found in the active list';
  box.classList.toggle('has-error', errors > 0);
  if (errors && !box.dataset.touched) box.open = true;
  const groups = new Map();
  for (const i of S.issues) {
    const k = i.kind || 'other';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  }
  const kinds = [...groups.keys()].sort((a, b) => (KIND_ORDER.indexOf(a) + 99) % 99 - (KIND_ORDER.indexOf(b) + 99) % 99);
  $('#issues').replaceChildren(
    ...kinds.flatMap((k) => {
      const list = groups.get(k);
      const hasErr = list.some((i) => i.level === 'error');
      return [
        h('h4', {}, h('span', { class: hasErr ? 'flag-error' : 'flag-warn' }, hasErr ? '✖' : '⚠'), `${KIND_TITLE[k] || k} (${list.length})`,
          k === 'order' ? h('button', { onclick: () => $('#btnSort').click() }, 'Auto-sort now') : null),
        ...list.map((i) =>
          h('div', { class: 'issue' },
            h('span', { class: 'flag-' + i.level }, i.level === 'error' ? '✖' : '⚠'),
            h('span', { class: 'msg', title: 'Show this mod in the Active list', onclick: () => jumpToMod(i.id) }, i.msg),
            i.fix && i.fix.workshopId && dlButton('workshop', i.fix.workshopId, i.fix.packageId, false, 'Download dependency'))
        ),
      ];
    })
  );
}
$('#problems').addEventListener('toggle', (e) => { e.target.dataset.touched = '1'; });

const removeMod = guard(async (m) => {
  if (!confirm(`Move "${m.name}" to the recycle bin?\n${m.folder}`)) return;
  if (S.active.includes(m.packageId)) S.active = S.active.filter((x) => x !== m.packageId);
  await call('mods:remove', m.folder);
  await loadLibrary(true);
});

const crossCheck = guard(async (m) => {
  const r = await call('xcheck:github', m.packageId);
  if (!r.length) return toast(`No GitHub match found for ${m.name}`);
  S.found[m.packageId] = { ...(S.found[m.packageId] || {}), github: r[0].url };
  renderLibrary();
  toast(`Possible GitHub match: ${r[0].id} (${r[0].stars} stars)`);
});

$('#activeList').addEventListener('dragover', (e) => e.preventDefault());
$('#activeList').addEventListener('drop', (e) => {
  if (e.target === $('#activeList') && dragId) move(dragId, null);
  dragId = null;
});
$('#availSelAll').addEventListener('change', (e) => {
  SEL.avail = e.target.checked ? new Set(shownOrder.avail) : new Set();
  renderLibrary();
});
$('#actSelAll').addEventListener('change', (e) => {
  SEL.active = e.target.checked ? new Set(shownOrder.active) : new Set();
  renderLibrary();
});
$('#btnEnableSel').addEventListener('click', () => bulkEnable(shownOrder.avail.filter((id) => SEL.avail.has(id))));
$('#btnDisableSel').addEventListener('click', () => bulkDisable(S.active.filter((id) => SEL.active.has(id))));
$('#btnEnableAll').addEventListener('click', () => {
  const ids = [...shownOrder.avail];
  if (ids.length > 20 && !confirm(`Enable all ${ids.length} mods shown in Available?`)) return;
  bulkEnable(ids);
});
$('#libFilter').addEventListener('input', renderLibrary);
$('#libSource').addEventListener('change', renderLibrary);
$('#libAvail').addEventListener('change', renderLibrary);
$('#btnReload').addEventListener('click', () => loadLibrary(false));

const applyNow = async () => {
  const ids = await call('mods:apply', S.active);
  S.active = ids;
  S.dirty = false;
  await recheck();
  return ids;
};
$('#btnApply').addEventListener('click', guard(async () => toast(`Saved ${(await applyNow()).length} active mods to ModsConfig.xml`)));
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

// ---------- launch ----------
$('#btnLaunch').addEventListener(
  'click',
  guard(async () => {
    if (S.dirty) {
      if (!confirm('You have mod changes that are not applied yet.\n\nOK = apply them, then launch\nCancel = do not launch')) return;
      await applyNow();
    }
    await call('game:launch');
    toast('Launching RimWorld...');
  })
);

// ---------- modlists (saved lists, interchangeable with Workshop collections) ----------
const renderLists = guard(async () => {
  const lists = await call('lists:list');
  $('#listsList').replaceChildren(
    ...(lists.length
      ? lists.map((l) =>
          h('li', {},
            h('span', { class: 'name clickable', onclick: () => openList(l.name) }, l.name, ' ', h('span', { class: 'by' }, `${l.count} mods`)),
            h('button', { class: 'primary', onclick: () => applyList(l.name) }, 'Load'),
            h('button', { onclick: () => copyLinks(l.name) }, 'Copy Workshop links'),
            h('button', { onclick: guard(async () => { const p = await call('lists:export', l.name); if (p) toast('Exported to ' + p); }) }, 'Export'),
            h('button', { onclick: guard(async () => { if (confirm(`Delete modlist "${l.name}"?`)) { await call('lists:remove', l.name); renderLists(); } }) }, 'Delete'))
        )
      : [h('li', {}, 'No saved modlists yet. Save one from the Library tab, or save a Workshop collection as a list.')])
  );
});

const openList = guard(async (name) => {
  if (!S.loaded) await loadLibrary();
  const l = await call('lists:get', name);
  const ws = installedWorkshopIds();
  const items = l.mods.map((m) => ({
    id: m.workshopId || '',
    title: m.name || m.packageId,
    status: (m.packageId && S.byId.has(m.packageId)) || (m.workshopId && ws.has(m.workshopId)) ? 'installed' : 'missing',
  }));
  const have = items.filter((i) => i.status === 'installed').length;
  $('#detailBody').replaceChildren();
  detailDlg.showModal();
  renderDetail({ kind: 'list', id: name, title: name, image: '', author: '', meta: [['Mods', String(items.length)], ['Installed', String(have)], ['Missing', String(items.length - have)], ['Saved', (l.saved || '').slice(0, 10)]], items, description: '', tags: [] });
});

const applyList = guard(async (name) => {
  if (!S.loaded) await loadLibrary();
  let plan = await call('lists:plan', name);
  if (plan.missing.length) {
    const dl = plan.missing.filter((m) => m.workshopId).map((m) => m.workshopId);
    let spaceMsg = '';
    if (dl.length) {
      try {
        spaceMsg = '\n\n' + spaceText(await call('space:forIds', dl));
      } catch {
        /* the size check is advisory */
      }
    }
    const msg = `${plan.missing.length} mod(s) in "${name}" are not installed (${dl.length} have Workshop ids).` + spaceMsg + (dl.length ? `\n\nDownload those ${dl.length} now?` : '');
    if (dl.length && confirm(msg)) {
      await startDownload(plan.missing.filter((m) => m.workshopId).map((m) => ({ id: m.workshopId, title: m.name })));
      plan = await call('lists:plan', name);
    } else if (!dl.length) {
      toast(`${plan.missing.length} mods from the list are not installed and have no Workshop id`, true);
    }
  }
  S.active = (await call('mods:withOfficial', plan.active)).active; // official content stays on even if the list left it out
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

// ---------- exclude-DLC picker ----------
function fillDlc(el, onChange) {
  if (el.dataset.ready) return;
  el.dataset.ready = '1';
  let t;
  el.querySelector('.multi-body').replaceChildren(
    ...WS.meta.dlcs.map((n) =>
      h('label', {}, h('input', { type: 'checkbox', value: n, onchange: () => {
        const c = getDlc(el).length;
        el.querySelector('summary').textContent = c ? `Exclude DLC (${c})` : 'Exclude DLC';
        clearTimeout(t);
        t = setTimeout(onChange, 300);
      } }), n)
    )
  );
}
const getDlc = (el) => [...el.querySelectorAll('input:checked')].map((i) => i.value);
document.addEventListener('click', (e) => document.querySelectorAll('details.multi[open]').forEach((d) => !d.contains(e.target) && d.removeAttribute('open')));

// ---------- hover preview tile (like the Steam workshop) ----------
const hover = { timer: null, key: '' };
function hideHover() {
  clearTimeout(hover.timer);
  hover.key = '';
  $('#hoverTile').hidden = true;
}
function attachHover(card, kind, it) {
  card.addEventListener('mouseenter', () => {
    clearTimeout(hover.timer);
    hover.timer = setTimeout(() => showHover(card, kind, it), 350); // dwell first, so just moving the mouse over the grid makes no requests
  });
  card.addEventListener('mouseleave', hideHover);
}
async function showHover(card, kind, it) {
  const key = kind + ':' + it.id;
  hover.key = key;
  let pv;
  if (kind === 'github') {
    pv = { kind: 'github', title: it.id, description: it.description, tags: [], subscribers: '', size: '', updated: it.updated, stars: it.stars };
  } else {
    try {
      pv = await call('workshop:preview', it.id);
    } catch {
      return; // a missing preview is not worth an error toast
    }
  }
  if (hover.key !== key) return; // the mouse has moved on
  renderHover(pv);
  const t = $('#hoverTile');
  t.style.visibility = 'hidden';
  t.hidden = false;
  const r = card.getBoundingClientRect();
  let left = r.right + 8;
  if (left + t.offsetWidth > innerWidth - 8) left = Math.max(8, r.left - t.offsetWidth - 8);
  t.style.left = left + 'px';
  t.style.top = Math.max(8, Math.min(r.top, innerHeight - t.offsetHeight - 8)) + 'px';
  t.style.visibility = 'visible';
}
function renderHover(pv) {
  const parts = [h('div', { class: 'pv-title' }, pv.title)];
  if (pv.description) parts.push(h('div', { class: 'pv-desc' }, pv.description));
  if (pv.kind === 'collection') {
    const cline = [pv.favorites && `${pv.favorites} favorited`, pv.updated && `updated ${pv.updated}`].filter(Boolean).join(' · ');
    if (cline) parts.push(h('div', { class: 'pv-meta' }, cline));
    parts.push(h('div', { class: 'pv-h' }, `Contains ${pv.itemCount} item${pv.itemCount === 1 ? '' : 's'}`));
    const tiles = pv.thumbs.map((x) => h('img', { src: x.image, alt: '', title: x.title }));
    if (pv.itemCount > pv.thumbs.length) tiles.push(h('div', { class: 'pv-more' }, `+${pv.itemCount - pv.thumbs.length}`));
    parts.push(h('div', { class: 'pv-grid' }, tiles));
    if (pv.linkedCount) {
      parts.push(h('div', { class: 'pv-h' }, `Has ${pv.linkedCount} linked collection${pv.linkedCount === 1 ? '' : 's'}`));
      parts.push(h('div', { class: 'pv-grid' }, pv.linked.map((x) => h('img', { src: x.image, alt: '', title: x.title }))));
    }
  } else {
    const bits = pv.kind === 'github' ? [pv.stars != null && `${pv.stars} stars`, pv.updated && `updated ${pv.updated}`] : [pv.subscribers && `${pv.subscribers} subscribers`, pv.size, pv.updated && `updated ${pv.updated}`];
    const line = bits.filter(Boolean).join(' · ');
    if (line) parts.push(h('div', { class: 'pv-meta' }, line));
    if (pv.tags && pv.tags.length) parts.push(h('div', { class: 'tagrow' }, pv.tags.map((t) => h('span', { class: 'badge' }, t))));
  }
  $('#hoverTile').replaceChildren(...parts);
}
window.addEventListener('blur', hideHover);
document.querySelector('main').addEventListener('scroll', hideHover);

// ---------- Workshop collections browser ----------
let clReady = false;
const ensureMeta = async () => {
  if (WS.meta) return;
  WS.meta = await call('workshop:meta');
  WS.gh = await call('github:meta');
};
const initCollections = guard(async () => {
  await ensureMeta();
  if (clReady) return;
  clReady = true;
  $('#clSort').replaceChildren(...Object.entries(WS.meta.collectionSorts).map(([k, v]) => h('option', { value: k, selected: k === 'trend' }, v)));
  fillPer($('#clPer'));
  $('#clVersion').replaceChildren(h('option', { value: '' }, 'Any game version'), ...WS.meta.versions.map((v) => h('option', { value: v }, v)));
  $('#clVersion').addEventListener('change', () => doCollections(1));
  $('#clPeriod').replaceChildren(...Object.entries(WS.meta.periods).map(([k, v]) => h('option', { value: k, selected: k === '7' }, v)));
  syncClPeriod();
  await doCollections(1);
});
function syncClPeriod() {
  $('#clPeriod').disabled = $('#clSort').value !== 'trend' || !!$('#clText').value.trim();
}
const doCollections = guard(async (page) => {
  CL.page = page;
  $('#clGrid').replaceChildren(h('p', {}, 'Loading...'));
  const r = await call('workshop:search', { section: 'collections', text: $('#clText').value.trim(), sort: $('#clSort').value, days: $('#clPeriod').value, version: $('#clVersion').value, perPage: Number($('#clPer').value), page });
  CL.total = r.total;
  $('#clGrid').replaceChildren(
    ...(r.items.length
      ? r.items.map((it) =>
          h('div', { class: 'card' },
            h('img', { src: it.image, alt: '', loading: 'lazy', class: 'clickable', onclick: () => openDetail('collection', it.id) }),
            h('div', { class: 'body' }, h('div', { class: 't clickable', onclick: () => openDetail('collection', it.id) }, it.title), h('div', { class: 'a' }, [it.author, statLine(it)].filter(Boolean).join(' · '))),
            h('div', { class: 'btns' },
              h('button', { class: 'primary', onclick: () => openDetail('collection', it.id) }, 'Details'),
              h('button', { onclick: guard(() => call('shell:open', it.url)) }, 'Steam')))
        )
      : [h('p', {}, 'No results.')])
  );
  [...$('#clGrid').children].forEach((el, i) => r.items[i] && attachHover(el, 'workshop', r.items[i]));
  const pages = CL.total ? Math.ceil(CL.total / Number($('#clPer').value)) : null;
  $('#clPage').textContent = `Page ${page}` + (pages ? ` of ${pages}` : '') + (CL.total ? ` (${CL.total.toLocaleString()} results)` : '');
  $('#clPrev').disabled = page <= 1;
  $('#clNext').disabled = r.items.length === 0 || (pages ? page >= pages : false);
});
$('#clGo').addEventListener('click', () => doCollections(1));
$('#clText').addEventListener('keydown', (e) => e.key === 'Enter' && doCollections(1));
$('#clText').addEventListener('input', syncClPeriod);
$('#clSort').addEventListener('change', () => { syncClPeriod(); doCollections(1); });
$('#clPeriod').addEventListener('change', () => doCollections(1));
$('#clPer').addEventListener('change', () => { setPer(Number($('#clPer').value)); if ($('#wsPer').options.length) $('#wsPer').value = $('#clPer').value; doCollections(1); });
$('#clPrev').addEventListener('click', () => doCollections(CL.page - 1));
$('#clNext').addEventListener('click', () => doCollections(CL.page + 1));
$('#clOpen').addEventListener('click', () => {
  const v = $('#clUrl').value.trim();
  if (v) openDetail('collection', v);
});

// ---------- browse mods ----------
const isGh = () => $('#wsSource').value === 'github';
let browseReady = false;
const initBrowse = guard(async () => {
  await ensureMeta();
  if (browseReady) return;
  browseReady = true;
  fillSorts();
  fillPer($('#wsPer'));
  fillDlc($('#wsDlc'), () => doSearch(1));
  $('#wsPeriod').replaceChildren(...Object.entries(WS.meta.periods).map(([k, v]) => h('option', { value: k, selected: k === '7' }, v)));
  $('#wsVersion').replaceChildren(h('option', { value: '' }, 'Any game version'), ...WS.meta.versions.map((v) => h('option', { value: v }, v)));
  $('#wsType').replaceChildren(h('option', { value: '' }, 'Any type'), ...WS.meta.types.map((v) => h('option', { value: v }, v)));
  fillSorts();
  syncPeriod();
  await doSearch(1);
});
function fillSorts() {
  const sorts = isGh() ? WS.gh.sorts : WS.meta.sorts;
  $('#wsSort').replaceChildren(...Object.entries(sorts).map(([k, v]) => h('option', { value: k }, v)));
  for (const id of ['#wsPeriod', '#wsVersion', '#wsType', '#wsDlc']) $(id).hidden = isGh();
}
function syncPeriod() {
  $('#wsPeriod').disabled = $('#wsSort').value !== 'trend' || !!$('#wsText').value.trim();
}
const doSearch = guard(async (page) => {
  WS.page = page;
  $('#wsGrid').replaceChildren(h('p', {}, 'Loading...'));
  const text = $('#wsText').value.trim();
  const r = isGh()
    ? await call('github:search', { text, sort: $('#wsSort').value, perPage: Number($('#wsPer').value), page })
    : await call('workshop:search', { text, sort: $('#wsSort').value, days: $('#wsPeriod').value, version: $('#wsVersion').value, type: $('#wsType').value, excludeDlc: getDlc($('#wsDlc')), perPage: Number($('#wsPer').value), page });
  WS.total = r.total;
  const installed = installedWorkshopIds();
  const open = (it) => openDetail(isGh() ? 'github' : 'workshop', it.id);
  $('#wsGrid').replaceChildren(
    ...(r.items.length
      ? r.items.map((it) =>
          h('div', { class: 'card' },
            h('img', { src: it.image, alt: '', loading: 'lazy', class: 'clickable', onclick: () => open(it) }),
            h('div', { class: 'body' },
              h('div', { class: 't clickable', onclick: () => open(it) }, it.title),
              h('div', { class: 'a' }, [it.author, statLine(it)].filter(Boolean).join(' · ') + (it.stars != null ? ` · ${it.stars} stars · ${it.updated}` : '')),
              it.description && h('div', { class: 'd' }, it.description)),
            h('div', { class: 'btns' },
              dlButton(isGh() ? 'github' : 'workshop', it.id, it.title, true),
              h('button', { onclick: () => open(it) }, 'Details')))
        )
      : [h('p', {}, 'No results.')])
  );
  [...$('#wsGrid').children].forEach((el, i) => r.items[i] && attachHover(el, isGh() ? 'github' : 'workshop', r.items[i]));
  let pages = WS.total ? Math.ceil(WS.total / Number($('#wsPer').value)) : null;
  if (pages && isGh()) pages = Math.min(pages, Math.ceil(1000 / Number($('#wsPer').value))); // GitHub only serves the first 1000 search results
  $('#wsPage').textContent = `Page ${page}` + (pages ? ` of ${pages}` : '') + (WS.total ? ` (${WS.total.toLocaleString()} results)` : '');
  $('#wsPrev').disabled = page <= 1;
  $('#wsNext').disabled = r.items.length === 0 || (pages ? page >= pages : false);
});
$('#wsSource').addEventListener('change', () => { fillSorts(); syncPeriod(); doSearch(1); });
$('#wsGo').addEventListener('click', () => doSearch(1));
$('#wsText').addEventListener('keydown', (e) => e.key === 'Enter' && doSearch(1));
$('#wsText').addEventListener('input', syncPeriod);
$('#wsSort').addEventListener('change', () => { syncPeriod(); doSearch(1); });
$('#wsPeriod').addEventListener('change', () => doSearch(1));
$('#wsVersion').addEventListener('change', () => doSearch(1));
$('#wsType').addEventListener('change', () => doSearch(1));
$('#wsPer').addEventListener('change', () => { setPer(Number($('#wsPer').value)); if ($('#clPer').options.length) $('#clPer').value = $('#wsPer').value; doSearch(1); });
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

// ---------- download queue ----------
const Q = { items: [], byKey: new Map(), warnings: [], running: false };
let idleWaiters = [];
let lastDone = 0;
let reloadTimer = null;
let clearTimer = null;
const BASE_LABEL = { workshop: 'Download', github: 'Install latest' };

function dlState(kind, id, base) {
  const it = Q.byKey.get(`${kind}:${id}`);
  if (it) {
    if (it.state === 'queued') return ['Queued', true];
    if (it.state === 'downloading' || it.state === 'installing') return ['Downloading…', true];
    if (it.state === 'failed') return ['Retry', false];
    if (it.state === 'done') return ['Reinstall', false];
  }
  if (kind === 'workshop' && installedWorkshopIds().has(id)) return ['Reinstall', false];
  return [base || BASE_LABEL[kind], false];
}
function paintDl(b) {
  const [label, disabled] = dlState(b.dataset.kind, b.dataset.id, b.dataset.base);
  b.textContent = label;
  b.disabled = disabled;
}
function dlButton(kind, id, title, primary = false, base = '') {
  const b = h('button', { class: primary ? 'primary' : '', 'data-dl': '1', 'data-kind': kind, 'data-id': id, 'data-base': base, onclick: () => enqueue([{ kind, id, title }]) });
  paintDl(b);
  return b;
}
const refreshDlButtons = () => document.querySelectorAll('button[data-dl]').forEach(paintDl);

const enqueue = guard(async (entries) => applyQueue(await call('dl:enqueue', entries)));

/** Queue workshop ids (strings or {id,title}); resolves when the queue has finished everything. */
async function startDownload(items) {
  const entries = items.map((x) => (typeof x === 'string' ? { kind: 'workshop', id: x, title: x } : { kind: 'workshop', ...x }));
  const snap = await enqueue(entries);
  if (snap && snap.running) await new Promise((resolve) => idleWaiters.push(resolve));
}

function applyQueue(snap) {
  if (!snap) return snap;
  Q.items = snap.items;
  Q.byKey = new Map(snap.items.map((i) => [i.key, i]));
  Q.warnings = snap.warnings;
  Q.running = snap.running;
  refreshDlButtons();
  renderDlBar();
  if (!$('#queuePanel').hidden) renderQueuePanel();
  const done = Q.items.filter((i) => i.state === 'done').length;
  if (done !== lastDone) {
    lastDone = done;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => loadLibrary(true), 700); // keeps Reinstall labels and the library current
  }
  return snap;
}

function renderDlBar() {
  const bar = $('#dlbar');
  const total = Q.items.length;
  if (!total) {
    bar.hidden = true;
    $('#queuePanel').hidden = true;
    return;
  }
  const finished = Q.items.filter((i) => i.state === 'done' || i.state === 'failed').length;
  const failed = Q.items.filter((i) => i.state === 'failed').length;
  const cur = Q.items.find((i) => i.state === 'downloading' || i.state === 'installing');
  const queued = Q.items.filter((i) => i.state === 'queued').length;
  const frac = (finished + (cur ? (cur.state === 'installing' ? 0.95 : Math.min(0.9, (cur.percent || 0) / 100)) : 0)) / total;
  let text;
  if (cur) text = `${cur.state === 'installing' ? 'Installing' : 'Downloading'} ${cur.title}${cur.dep ? ' (required)' : ''} · ${finished}/${total}`;
  else if (queued) text = `Waiting for SteamCMD · ${finished}/${total}`;
  else text = failed ? `Finished with ${failed} failed · ${finished}/${total}` : `Done · ${total} installed`;
  $('#dlText').textContent = text;
  $('#dlFill').style.width = Math.round(frac * 100) + '%';
  bar.className = !Q.running && !queued ? (failed ? 'err' : 'idle') : '';
  bar.hidden = false;
}

function renderQueuePanel() {
  const STATE = { queued: 'queued', downloading: 'downloading', installing: 'installing', done: 'done', failed: 'failed' };
  $('#queueList').replaceChildren(
    ...Q.items.map((i) =>
      h('div', { class: 'q-row' },
        h('span', { class: 'q-state ' + i.state }, STATE[i.state]),
        h('span', { class: 'name', title: i.reason || i.title }, i.title + (i.dep ? ` (required by ${i.requiredBy})` : ''), i.reason ? ' · ' + i.reason : ''),
        i.state === 'queued' && h('button', { onclick: guard(async () => applyQueue(await call('dl:cancel', i.key))) }, 'Cancel'),
        i.state === 'failed' && h('button', { onclick: () => enqueue([{ kind: i.kind, id: i.id, title: i.title }]) }, 'Retry'))
    ),
    ...Q.warnings.map((w) => h('div', { class: 'q-warn' }, `⚠ ${w.requiredBy} needs ${w.displayName}, which has no Workshop link, so it was not fetched. Search for it in Browse mods.`))
  );
}
$('#dlbar').addEventListener('click', () => {
  const p = $('#queuePanel');
  p.hidden = !p.hidden;
  if (!p.hidden) renderQueuePanel();
});
$('#queueClear').addEventListener('click', guard(async () => applyQueue(await call('dl:clearFinished', { failed: true }))));

window.api.onQueue((type, snap) => {
  applyQueue(snap);
  if (type !== 'idle') return;
  const ok = snap.items.filter((i) => i.state === 'done').length;
  const bad = snap.items.filter((i) => i.state === 'failed').length;
  if (snap.items.length) toast(`Downloads finished: ${ok} installed` + (bad ? `, ${bad} failed (click the progress bar)` : '') + (snap.warnings.length ? `, ${snap.warnings.length} requirement(s) could not be fetched` : ''), bad > 0);
  const waiters = idleWaiters;
  idleWaiters = [];
  waiters.forEach((r) => r());
  loadLibrary(true);
  clearTimeout(clearTimer);
  if (!bad && !snap.warnings.length) clearTimer = setTimeout(() => !Q.running && call('dl:clearFinished', {}).then(applyQueue).catch(() => {}), 6000);
});
call('dl:snapshot').then(applyQueue).catch(() => {});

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
  $('#setExe').value = s.exePath || s.detectedExe || '';
  $('#setConfig').value = s.configFile || '';
  $('#setGithub').value = s.githubToken || '';
});
async function useGameDir(dir) {
  const saved = await call('settings:set', { gameDir: dir });
  $('#setGameDir').value = saved.gameDir;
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
$('#btnPickExe').addEventListener('click', guard(async () => {
  const f = await call('dialog:exe');
  if (!f) return;
  await call('settings:set', { exePath: f });
  await renderSettings();
  toast('Launch button will use ' + f);
}));
$('#btnAutoExe').addEventListener('click', guard(async () => {
  await call('settings:set', { exePath: '' });
  await renderSettings();
  toast($('#setExe').value ? 'Detected ' + $('#setExe').value : 'No executable found in the game folder. Use Browse.', !$('#setExe').value);
}));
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
