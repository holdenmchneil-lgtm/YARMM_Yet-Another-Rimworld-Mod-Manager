'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { importZip } = require('./importer');

const UA = 'rimworld-modmgr';

// ---------- cross-source detection ----------
// RimWorld mods usually say where they live in About.xml (<url>) or in the description.
const LINK_PATTERNS = {
  workshop: [/https?:\/\/steamcommunity\.com\/(?:sharedfiles|workshop)\/filedetails\/\?id=(\d+)/i, /steam:\/\/url\/CommunityFilePage\/(\d+)/i],
  github: [/https?:\/\/github\.com\/[\w.-]+\/[\w.-]+/i],
  forums: [/https?:\/\/ludeon\.com\/forums\/index\.php\?topic=[\d.]+/i],
  nexus: [/https?:\/\/(?:www\.)?nexusmods\.com\/rimworld\/mods\/\d+/i],
};

/** { workshop?, github?, forums?, nexus? } -> url, found from the mod's own metadata. Not verified live. */
function detectLinks(mod) {
  const hay = `${mod.url || ''}\n${mod.description || ''}`;
  const out = {};
  for (const [kind, res] of Object.entries(LINK_PATTERNS)) {
    for (const re of res) {
      const m = hay.match(re);
      if (!m) continue;
      out[kind] = kind === 'workshop' ? `https://steamcommunity.com/sharedfiles/filedetails/?id=${m[1]}` : m[0].replace(/^http:/, 'https:').replace(/\.git$/, '');
      break;
    }
  }
  if (mod.workshopId && !out.workshop) out.workshop = `https://steamcommunity.com/sharedfiles/filedetails/?id=${mod.workshopId}`;
  return out;
}

const normalizeName = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/\[.*?\]|\(.*?\)/g, '')
    .replace(/rimworld|\bmod\b|\bv?\d+(\.\d+)+\b/g, '')
    .replace(/[^a-z0-9]/g, '');

/** Loose name match used to decide whether a search hit is the same mod. */
function similar(a, b) {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 6 && (x.includes(y) || y.includes(x)));
}

// ---------- GitHub ----------
async function gh(url, token, accept = 'application/vnd.github+json') {
  const headers = { 'User-Agent': UA, Accept: accept };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { headers });
  if (res.status === 403 || res.status === 429) throw new Error('GitHub rate limit hit. Add a token in Settings for a higher limit, or wait a minute.');
  if (!res.ok) throw new Error(`GitHub returned HTTP ${res.status}`);
  return res;
}

const GH_SORTS = { stars: 'Most stars', updated: 'Recently updated' };

async function searchGithub({ text = '', sort = 'stars', page = 1, perPage = 30, token = '' } = {}) {
  const per = [10, 20, 50, 100].includes(Number(perPage)) ? Number(perPage) : 30;
  const q = text.trim() ? `${text.trim()} rimworld in:name,description,readme fork:false` : 'topic:rimworld-mod fork:false';
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=${sort === 'updated' ? 'updated' : 'stars'}&order=desc&per_page=${per}&page=${page}`;
  const j = await (await gh(url, token)).json();
  return {
    total: j.total_count,
    page,
    items: (j.items || []).map((r) => ({
      id: r.full_name,
      title: r.name,
      author: r.owner.login,
      image: r.owner.avatar_url,
      description: r.description || '',
      stars: r.stargazers_count,
      updated: (r.pushed_at || '').slice(0, 10),
      url: r.html_url,
    })),
  };
}

/** Best GitHub matches for an installed mod, by name similarity. */
async function crossCheckGithub(mod, token) {
  const r = await searchGithub({ text: mod.name, sort: 'stars', token });
  return r.items.filter((i) => similar(i.title, mod.name) || similar(i.id.split('/')[1], mod.name)).slice(0, 3);
}

/** Repo info plus README text, shaped like the other detail views. */
async function githubDetail(fullName, token = '') {
  if (!/^[\w.-]+\/[\w.-]+$/.test(fullName)) throw new Error('Bad repository name');
  const r = await (await gh(`https://api.github.com/repos/${fullName}`, token)).json();
  let readme = '';
  try {
    readme = await (await gh(`https://api.github.com/repos/${fullName}/readme`, token, 'application/vnd.github.raw+json')).text();
  } catch (e) {
    if (/rate limit/.test(e.message)) throw e;
  }
  return {
    kind: 'github',
    id: r.full_name,
    title: r.full_name,
    image: r.owner.avatar_url,
    author: r.owner.login,
    url: r.html_url,
    meta: [
      ['Stars', String(r.stargazers_count)],
      ['Forks', String(r.forks_count)],
      ['License', r.license && r.license.spdx_id && r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : ''],
      ['Created', (r.created_at || '').slice(0, 10)],
      ['Last push', (r.pushed_at || '').slice(0, 10)],
      ['Homepage', r.homepage || ''],
    ].filter(([, v]) => v),
    description: (r.description ? r.description + '\n\n' : '') + readme.slice(0, 12000),
    tags: r.topics || [],
  };
}

/** Download the latest release zip (or the default branch if no release) and install it into Mods/. */
async function installGithub(fullName, modsDir, token = '') {
  if (!/^[\w.-]+\/[\w.-]+$/.test(fullName)) throw new Error('Bad repository name');
  let zipUrl = '';
  try {
    const rel = await (await gh(`https://api.github.com/repos/${fullName}/releases/latest`, token)).json();
    const asset = (rel.assets || []).find((a) => /\.zip$/i.test(a.name));
    zipUrl = asset ? asset.browser_download_url : rel.zipball_url;
  } catch (e) {
    if (/rate limit/.test(e.message)) throw e;
  }
  if (!zipUrl) {
    const repo = await (await gh(`https://api.github.com/repos/${fullName}`, token)).json();
    zipUrl = `https://api.github.com/repos/${fullName}/zipball/${repo.default_branch}`;
  }
  const res = await gh(zipUrl, token, 'application/octet-stream');
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rwmm-gh-')), 'repo.zip');
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  try {
    return importZip(tmp, modsDir, fullName.split('/')[1]);
  } finally {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}

module.exports = { githubDetail, detectLinks, normalizeName, similar, GH_SORTS, searchGithub, crossCheckGithub, installGithub };
