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
function buildUrl({ text = '', sort = 'trend', days = 7, version = '', type = '', page = 1 } = {}) {
  const p = new URLSearchParams();
  p.set('appid', APPID);
  if (text) p.set('searchtext', text);
  p.set('childpublishedfileid', '0');
  p.set('browsesort', text && sort === 'trend' ? 'textsearch' : sort);
  p.set('section', 'readytouseitems');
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

module.exports = { SORTS, PERIODS, VERSIONS, TYPES, buildUrl, parseBrowse, parseCollection, parseInput, search, collection };
