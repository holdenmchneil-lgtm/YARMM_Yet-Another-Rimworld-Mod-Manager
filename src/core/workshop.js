'use strict';
const cheerio = require('cheerio');

const APPID = '294100';
const UA = 'Mozilla/5.0 (rimworld-modmgr)';

const SORTS = {
  trend: 'Most popular',
  toprated: 'Top rated (all time)',
  mostrecent: 'Most recent',
  lastupdated: 'Recently updated',
  totaluniquesubscribers: 'Most subscribed',
  textsearch: 'Relevance (needs search text)',
};
// Collections use Steam's own list: Top rated (all time), Most popular (with a time frame), Most recent, Last updated.
const COLLECTION_SORTS = {
  toprated: 'Top rated (all time)',
  trend: 'Most popular (rating + favorites)',
  mostrecent: 'Most recent',
  lastupdated: 'Last updated',
};
// Steam filters by the DLC's app id (appids_required_for_use). Anomaly and Odyssey are confirmed from Steam's own URL.
const DLC_APPIDS = { Royalty: '1149640', Ideology: '1392840', Biotech: '1826140', Anomaly: '2380740', Odyssey: '3022790' };
const DLCS = Object.keys(DLC_APPIDS);
const PERIODS = { 1: 'Today', 7: 'One week', 90: 'Three months', 180: 'Six months', 365: 'One year', '-1': 'All time' };
const VERSIONS = ['1.7', '1.6', '1.5', '1.4', '1.3', '1.2', '1.1', '1.0'];
const TYPES = ['Mod', 'Translation', 'Scenario'];

/** Build a Steam Workshop browse URL for RimWorld from the same filters the Steam site offers. */
function buildUrl({ text = '', sort = 'trend', days = 7, version = '', type = '', excludeDlc = [], section = 'readytouseitems', page = 1 } = {}) {
  const p = new URLSearchParams();
  p.set('appid', APPID);
  if (text) p.set('searchtext', text);
  p.set('childpublishedfileid', '0');
  p.set('browsesort', text && sort === 'trend' ? 'textsearch' : sort);
  p.set('section', section === 'collections' ? 'collections' : 'readytouseitems');
  [version, type].filter(Boolean).forEach((tag, i) => p.set(`requiredtags[${i}]`, tag));
  // "Exclude DLC": the same parameter Steam's own filter box uses
  (excludeDlc || []).filter((t) => DLC_APPIDS[t]).forEach((t) => p.append('excluded_appids_required_for_use[]', DLC_APPIDS[t]));
  p.set('p', String(page));
  if (sort === 'trend' && !text) p.set('days', String(days));
  return `https://steamcommunity.com/workshop/browse/?${p.toString()}`;
}

const idFromHref = (href) => {
  const m = String(href || '').match(/[?&]id=(\d+)/);
  return m ? m[1] : '';
};

/** Stars (0-5, halves possible) from the rating image Steam shows on each tile, e.g. ".../5-star_large.png"; null if unknown. */
function starRating(src) {
  const m = String(src || '').match(/(\d)(?:-(\d))?-star/);
  return m ? Number(m[1]) + (m[2] ? 0.5 : 0) : null;
}

/** Parse a Workshop browse page into { items, total, page }. */
function parseBrowse(html, page = 1) {
  const $ = cheerio.load(html);
  const items = [];
  $('.workshopItem').each((_, el) => {
    const $el = $(el);
    const a = $el.find('a.ugc, a.item_link').first();
    const id = a.attr('data-publishedfileid') || idFromHref(a.attr('href'));
    if (!id) return;
    items.push({
      id,
      title: $el.find('.workshopItemTitle').first().text().trim(),
      author: $el.find('.workshopItemAuthorName a').first().text().trim(),
      image: $el.find('img.workshopItemPreviewImage').first().attr('src') || '',
      url: `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`,
      rating: starRating($el.find('img.fileRating').first().attr('src')),
    });
  });
  if (!items.length) {
    // Fallback if Steam changes its tile classes: collect every filedetails link on the page.
    const byId = new Map();
    $('a[href*="filedetails/?id="]').each((_, el) => {
      const $a = $(el);
      const id = idFromHref($a.attr('href'));
      if (!id) return;
      const cur = byId.get(id) || { id, title: '', author: '', image: '', url: `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}` };
      const t = $a.text().trim();
      if (t && !cur.title) cur.title = t;
      const img = $a.find('img').first().attr('src');
      if (img && !cur.image) cur.image = img;
      byId.set(id, cur);
    });
    items.push(...[...byId.values()].filter((i) => i.title || i.image));
  }
  let total = null;
  const info = $('.workshopBrowsePagingInfo').first().text() || $('body').text();
  const m = info.match(/([\d,]+)\s+entries/i);
  if (m) total = parseInt(m[1].replace(/,/g, ''), 10);
  return { items, total, page };
}

/** Parse a Workshop collection page into [{ id, title }]. */
function parseCollection(html) {
  const $ = cheerio.load(html);
  const seen = new Set();
  const items = [];
  $('.collectionItem').each((_, el) => {
    const $el = $(el);
    const id = ($el.attr('id') || '').replace('sharedfile_', '') || idFromHref($el.find('a[href*="filedetails"]').first().attr('href'));
    if (!id || seen.has(id)) return;
    seen.add(id);
    items.push({ id, title: $el.find('.workshopItemTitle').first().text().trim() });
  });
  return items;
}

/** Pull Workshop ids out of free text: bare ids, filedetails URLs, one per line or comma separated. */
function parseInput(input) {
  const ids = new Set();
  for (const tok of String(input).split(/[\s,;]+/)) {
    if (!tok) continue;
    const id = /^\d{5,}$/.test(tok) ? tok : idFromHref(tok);
    if (id) ids.add(id);
  }
  return [...ids];
}

async function get(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' } });
  if (!res.ok) throw new Error(`Steam returned HTTP ${res.status}`);
  return res.text();
}

// Steam serves 30 results per page and its page-size parameter is not documented, so any page size
// (10/20/50/100) is built from Steam's own 30-item pages. Pages are cached for a few minutes so flipping
// between 10-item pages does not re-download the same 30 results.
const STEAM_PAGE = 30;
const PER_PAGE_CHOICES = [10, 20, 50, 100];
const pageCache = new Map();

async function fetchSteamPage(opts, stPage) {
  const url = buildUrl({ ...opts, page: stPage });
  const hit = pageCache.get(url);
  if (hit && Date.now() - hit.t < 5 * 60 * 1000) return hit.data;
  const data = parseBrowse(await get(url), stPage);
  pageCache.set(url, { t: Date.now(), data });
  if (pageCache.size > 80) pageCache.delete(pageCache.keys().next().value);
  return data;
}

// ---------- "Most popular" for collections ----------
// Collections have no subscriber counts, so Steam's own "trend" ordering is not meaningful for them. We rank a pool of
// candidates ourselves: star rating (from the tile) combined with how many people favorited the collection.
// All time: the 150 top-rated collections. With a time frame: collections updated inside that window.
const POOL_PAGES = 5;
const popCache = new Map();
const popularityScore = (rating, favorites) => (rating == null ? 3 : rating) * Math.log10(1 + Math.max(0, favorites));

async function popularCollections(opts) {
  const days = Number(opts.days);
  const windowed = days > 0;
  const key = JSON.stringify([days, opts.excludeDlc || [], opts.version || '']);
  let ranked;
  const hit = popCache.get(key);
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) {
    ranked = hit.data;
  } else {
    const srcOpts = { section: 'collections', sort: windowed ? 'lastupdated' : 'toprated', excludeDlc: opts.excludeDlc, version: opts.version };
    const cutoff = windowed ? Date.now() / 1000 - days * 86400 : 0;
    const pool = [];
    for (let p = 1; p <= POOL_PAGES; p++) {
      const r = await fetchSteamPage(srcOpts, p); // sequential and capped at 5 pages: gentle on Steam
      if (!r.items.length) break;
      const det = new Map();
      try {
        for (const d of await rawDetails(r.items.map((i) => i.id))) if (Number(d.result) === 1) det.set(String(d.publishedfileid), d);
      } catch {
        /* without details we can still rank by rating alone */
      }
      let oldest = Infinity;
      for (const it of r.items) {
        const d = det.get(it.id) || {};
        const updated = Number(d.time_updated) || 0;
        if (updated) oldest = Math.min(oldest, updated);
        if (windowed && updated && updated < cutoff) continue;
        const favorites = Number(d.lifetime_favorited || d.favorited) || 0;
        pool.push({ ...it, favorites, updated: fmtDate(d.time_updated), score: popularityScore(it.rating, favorites) });
      }
      if (r.items.length < STEAM_PAGE) break;
      if (windowed && oldest < cutoff) break; // lastupdated is newest first, so everything after this is outside the window
    }
    pool.sort((a, b) => b.score - a.score || b.favorites - a.favorites);
    ranked = pool;
    popCache.set(key, { t: Date.now(), data: ranked });
    if (popCache.size > 20) popCache.delete(popCache.keys().next().value);
  }
  const perPage = PER_PAGE_CHOICES.includes(Number(opts.perPage)) ? Number(opts.perPage) : STEAM_PAGE;
  const page = Math.max(1, Number(opts.page) || 1);
  return { items: ranked.slice((page - 1) * perPage, page * perPage), total: ranked.length, page, perPage, ranked: true };
}

async function search(opts) {
  if (opts.section === 'collections' && opts.sort === 'trend' && !String(opts.text || '').trim()) return popularCollections(opts);
  const perPage = PER_PAGE_CHOICES.includes(Number(opts.perPage)) ? Number(opts.perPage) : STEAM_PAGE;
  const page = Math.max(1, Number(opts.page) || 1);
  const start = (page - 1) * perPage;
  const first = Math.floor(start / STEAM_PAGE) + 1;
  const last = Math.floor((start + perPage - 1) / STEAM_PAGE) + 1;
  let items = [];
  let total = null;
  for (let p = first; p <= last; p++) {
    const r = await fetchSteamPage(opts, p); // one at a time, on purpose: be gentle with Steam
    if (r.total != null) total = r.total;
    items = items.concat(r.items);
    if (r.items.length < STEAM_PAGE) break;
  }
  const offset = start - (first - 1) * STEAM_PAGE;
  return { items: items.slice(offset, offset + perPage), total, page, perPage };
}

async function collection(urlOrId) {
  const id = /^\d+$/.test(String(urlOrId).trim()) ? String(urlOrId).trim() : idFromHref(urlOrId);
  if (!id) throw new Error('Could not find a collection id in that input');
  return parseCollection(await get(`https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`));
}

// ---------- item / collection details (Steam Web API, no key needed) ----------
const API = 'https://api.steampowered.com/ISteamRemoteStorage';

async function postForm(url, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  if (!res.ok) throw new Error(`Steam API returned HTTP ${res.status}`);
  return res.json();
}

/** Steam descriptions are BBCode. Turn them into readable plain text (shown with textContent, never as HTML). */
function bbcodeToText(s) {
  return String(s || '')
    .replace(/\[img\][\s\S]*?\[\/img\]/gi, '')
    .replace(/\[url=([^\]]+)\]([\s\S]*?)\[\/url\]/gi, '$2 ($1)')
    .replace(/\[url\]([\s\S]*?)\[\/url\]/gi, '$1')
    .replace(/\[\*\]/g, '\n- ')
    .replace(/\[h[1-6]\]([\s\S]*?)\[\/h[1-6]\]/gi, '\n$1\n')
    .replace(/\[\/?(?:list|olist|b|i|u|strike|spoiler|noparse|quote|code|hr|table|tr|td|th|p|previewyoutube|previewimg)[^\]]*\]/gi, '')
    .replace(/\r/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const fmtNum = (x) => (x === undefined || x === null || x === '' ? '' : Number(x).toLocaleString('en-US'));
const fmtDate = (t) => (t ? new Date(Number(t) * 1000).toISOString().slice(0, 10) : '');
const fmtSize = (b) => (Number(b) ? `${(Number(b) / 1048576).toFixed(1)} MB` : '');
const itemUrl = (id) => `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`;

async function rawDetails(ids) {
  const p = { itemcount: String(ids.length) };
  ids.forEach((id, i) => (p[`publishedfileids[${i}]`] = id));
  const j = await postForm(`${API}/GetPublishedFileDetails/v1/`, p);
  return (j.response && j.response.publishedfiledetails) || [];
}

const authorCache = new Map();
async function authorName(steamid) {
  if (!steamid) return '';
  if (authorCache.has(steamid)) return authorCache.get(steamid);
  let name = '';
  try {
    const m = (await get(`https://steamcommunity.com/profiles/${steamid}?xml=1`)).match(/<steamID><!\[CDATA\[([\s\S]*?)\]\]><\/steamID>/);
    name = m ? m[1] : '';
  } catch {
    /* author name is a nicety */
  }
  authorCache.set(steamid, name);
  return name;
}

function normDetail(r, author) {
  const id = String(r.publishedfileid);
  return {
    kind: Number(r.file_type) === 2 ? 'collection' : 'workshop',
    id,
    title: r.title || '',
    image: r.preview_url || '',
    author,
    url: itemUrl(id),
    meta: [
      // collections do not report subscribers on Steam, so only show it for mods
      Number(r.file_type) === 2 ? null : ['Subscribers', fmtNum(r.lifetime_subscriptions || r.subscriptions)],
      ['Favorited', fmtNum(r.lifetime_favorited || r.favorited)],
      ['Size', fmtSize(r.file_size)],
      ['Posted', fmtDate(r.time_created)],
      ['Updated', fmtDate(r.time_updated)],
      ['Workshop id', id],
    ].filter((m) => m && m[1]),
    description: bbcodeToText(r.description).slice(0, 10000),
    tags: (r.tags || []).map((t) => t.tag),
  };
}

/** Star rating and number of ratings from an item's Steam page: { stars, count } or null if the page can't be read. */
function parseRatingPage(html) {
  const $ = cheerio.load(html);
  const stars = starRating($('.fileRatingDetails img, .ratingSection img').first().attr('src'));
  const m = $('.numRatings').first().text().match(/([\d,]+)/);
  if (stars == null && !m) return null;
  return { stars, count: m ? Number(m[1].replace(/,/g, '')) : null };
}
async function pageRating(id) {
  try {
    return parseRatingPage(await get(itemUrl(id)));
  } catch {
    return null; // ratings are a nicety
  }
}

async function details(id) {
  const [r] = await rawDetails([id]);
  if (!r || Number(r.result) !== 1) throw new Error('Steam has no public item with that id');
  const [author, rating] = await Promise.all([authorName(r.creator), pageRating(id)]);
  return { ...normDetail(r, author), rating };
}

/** Collection page: header details plus every child with its title. Falls back to scraping if the API fails. */
async function collectionDetail(input) {
  const id = /^\d+$/.test(String(input).trim()) ? String(input).trim() : idFromHref(input);
  if (!id) throw new Error('Could not find a collection id in that input');
  let childIds;
  try {
    const j = await postForm(`${API}/GetCollectionDetails/v1/`, { collectioncount: '1', 'publishedfileids[0]': id });
    childIds = ((j.response.collectiondetails[0] || {}).children || []).map((c) => String(c.publishedfileid));
    if (!childIds.length) throw new Error('empty');
  } catch {
    childIds = (await collection(id)).map((i) => i.id);
  }
  let head;
  try {
    head = await details(id);
  } catch {
    head = { id, title: `Collection ${id}`, image: '', author: '', url: itemUrl(id), meta: [], description: '', tags: [] };
  }
  const titles = new Map();
  for (let i = 0; i < childIds.length; i += 50) {
    try {
      for (const r of await rawDetails(childIds.slice(i, i + 50))) if (Number(r.result) === 1) titles.set(String(r.publishedfileid), r.title);
    } catch {
      /* titles are a nicety */
    }
  }
  const items = childIds.map((cid) => ({ id: cid, title: titles.get(cid) || cid }));
  return { ...head, kind: 'collection', items, meta: [...head.meta.filter(([k]) => k !== 'Size' && k !== 'Subscribers'), ['Items', String(items.length)]] };
}

/** Map of workshopId -> download size in bytes (0 / missing = unknown). */
async function sizes(ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    try {
      for (const r of await rawDetails(ids.slice(i, i + 50))) if (Number(r.result) === 1) out.set(String(r.publishedfileid), Number(r.file_size) || 0);
    } catch {
      /* unknown sizes are reported as such */
    }
  }
  return out;
}

// ---------- hover preview (like the tile on the Steam workshop) ----------
const previewCache = new Map();

/** Light-weight preview for a hover tile: description, and for collections the contained items and linked collections. */
async function preview(id) {
  id = String(id);
  if (previewCache.has(id)) return previewCache.get(id);
  const [r] = await rawDetails([id]);
  if (!r || Number(r.result) !== 1) throw new Error('no such item');
  const base = {
    id,
    title: r.title || '',
    image: r.preview_url || '',
    description: bbcodeToText(r.description).replace(/\s+/g, ' ').slice(0, 320),
    tags: (r.tags || []).map((t) => t.tag).slice(0, 8),
    subscribers: fmtNum(r.lifetime_subscriptions || r.subscriptions),
    favorites: fmtNum(r.lifetime_favorited || r.favorited),
    size: fmtSize(r.file_size),
    updated: fmtDate(r.time_updated),
  };
  let out;
  if (Number(r.file_type) === 2) {
    let children = [];
    try {
      const j = await postForm(`${API}/GetCollectionDetails/v1/`, { collectioncount: '1', 'publishedfileids[0]': id });
      children = (j.response.collectiondetails[0] || {}).children || [];
    } catch {
      /* show what we have */
    }
    const items = children.filter((c) => Number(c.filetype) !== 2).map((c) => String(c.publishedfileid));
    const linked = children.filter((c) => Number(c.filetype) === 2).map((c) => String(c.publishedfileid));
    const showItems = items.slice(0, 9);
    const showLinked = linked.slice(0, 6);
    const thumbs = new Map();
    try {
      for (const t of await rawDetails([...showItems, ...showLinked])) thumbs.set(String(t.publishedfileid), { id: String(t.publishedfileid), title: t.title || '', image: t.preview_url || '' });
    } catch {
      /* thumbnails are a nicety */
    }
    const pick = (list) => list.map((i) => thumbs.get(i) || { id: i, title: i, image: '' });
    out = { ...base, kind: 'collection', itemCount: items.length, thumbs: pick(showItems), linkedCount: linked.length, linked: pick(showLinked) };
  } else {
    out = { ...base, kind: 'workshop' };
  }
  previewCache.set(id, out);
  if (previewCache.size > 200) previewCache.delete(previewCache.keys().next().value);
  return out;
}

module.exports = { parseRatingPage, preview, COLLECTION_SORTS, DLCS, DLC_APPIDS, starRating, popularityScore, sizes, PER_PAGE_CHOICES, STEAM_PAGE, bbcodeToText, details, collectionDetail, SORTS, PERIODS, VERSIONS, TYPES, buildUrl, parseBrowse, parseCollection, parseInput, search, collection };
