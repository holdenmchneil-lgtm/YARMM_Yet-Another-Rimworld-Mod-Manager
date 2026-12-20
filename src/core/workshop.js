'use strict';
const cheerio = require('cheerio');

const APPID = '294100';
const UA = 'Mozilla/5.0 (rimworld-modmgr)';

const SORTS = {
  trend: 'Trending',
  mostrecent: 'Most recent',
  lastupdated: 'Recently updated',
  totaluniquesubscribers: 'Most subscribed',
  textsearch: 'Relevance (needs search text)',
};
const PERIODS = { 1: 'Today', 7: 'One week', 90: 'Three months', 180: 'Six months', 365: 'One year', '-1': 'All time' };
const VERSIONS = ['1.7', '1.6', '1.5', '1.4', '1.3', '1.2', '1.1', '1.0'];
const TYPES = ['Mod', 'Translation', 'Scenario'];

/** Build a Steam Workshop browse URL for RimWorld from the same filters the Steam site offers. */
function buildUrl({ text = '', sort = 'trend', days = 7, version = '', type = '', section = 'readytouseitems', page = 1 } = {}) {
  const p = new URLSearchParams();
  p.set('appid', APPID);
  if (text) p.set('searchtext', text);
  p.set('childpublishedfileid', '0');
  p.set('browsesort', text && sort === 'trend' ? 'textsearch' : sort);
  p.set('section', section === 'collections' ? 'collections' : 'readytouseitems');
  [version, type].filter(Boolean).forEach((tag, i) => p.set(`requiredtags[${i}]`, tag));
  p.set('p', String(page));
  if (sort === 'trend' && !text) p.set('days', String(days));
  return `https://steamcommunity.com/workshop/browse/?${p.toString()}`;
}

const idFromHref = (href) => {
  const m = String(href || '').match(/[?&]id=(\d+)/);
  return m ? m[1] : '';
};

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

async function search(opts) {
  const page = Math.max(1, Number(opts.page) || 1);
  return parseBrowse(await get(buildUrl({ ...opts, page })), page);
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
      ['Subscribers', fmtNum(r.lifetime_subscriptions || r.subscriptions)],
      ['Favorited', fmtNum(r.lifetime_favorited || r.favorited)],
      ['Size', fmtSize(r.file_size)],
      ['Posted', fmtDate(r.time_created)],
      ['Updated', fmtDate(r.time_updated)],
      ['Workshop id', id],
    ].filter(([, v]) => v),
    description: bbcodeToText(r.description).slice(0, 10000),
    tags: (r.tags || []).map((t) => t.tag),
  };
}

async function details(id) {
  const [r] = await rawDetails([id]);
  if (!r || Number(r.result) !== 1) throw new Error('Steam has no public item with that id');
  return normDetail(r, await authorName(r.creator));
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
  return { ...head, kind: 'collection', items, meta: [...head.meta.filter(([k]) => k !== 'Size'), ['Items', String(items.length)]] };
}

module.exports = { bbcodeToText, details, collectionDetail, SORTS, PERIODS, VERSIONS, TYPES, buildUrl, parseBrowse, parseCollection, parseInput, search, collection };
