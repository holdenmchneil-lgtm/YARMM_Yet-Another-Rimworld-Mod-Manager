'use strict';
const { EventEmitter } = require('events');

const ACTIVE = new Set(['queued', 'downloading', 'installing']);
const BATCH_SIZE = 25;

/**
 * Download queue. Items: { key, kind: 'workshop'|'github', id, title, state, percent, reason, dep, requiredBy }
 * states: queued -> downloading -> installing -> done | failed
 *
 * Workshop items are downloaded in batches (one SteamCMD run for everything queued), GitHub items one at a time.
 * After every install `inspect(folder)` may return { title, queue: [...], unresolved: [...] }: required mods that
 * are missing are added to the queue automatically (and checked in turn), unresolved ones become warnings.
 *
 * Handlers (all injected so this module has no Electron/SteamCMD dependency):
 *   downloadWorkshop(ids, onEvent) -> { ok: [ids], failed: [{id, reason}] }   onEvent({type: start|percent|ok|fail, ...})
 *   installWorkshop(id) -> folder | { folder }
 *   installGithub(fullName) -> folder | { folder }
 *   inspect(folder) -> { title, queue, unresolved } (optional)
 */
class DownloadQueue extends EventEmitter {
  constructor(handlers) {
    super();
    this.h = handlers;
    this.items = [];
    this.warnings = [];
    this.running = false;
    this.inBatch = new Set();
    this._timer = null;
  }

  snapshot() {
    return { items: this.items.map((i) => ({ ...i })), warnings: this.warnings.map((w) => ({ ...w })), running: this.running };
  }

  _notify() {
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.emit('update', this.snapshot());
    }, 60);
  }

  _flush() {
    clearTimeout(this._timer);
    this._timer = null;
    this.emit('update', this.snapshot());
  }

  _busy() {
    return this.running || this.items.some((i) => ACTIVE.has(i.state));
  }

  /** Public entry: starts a fresh "session" (clears old finished items) when nothing is in flight. */
  add(entries) {
    if (!this._busy()) {
      this.items = [];
      this.warnings = [];
    }
    this._addInternal(entries);
    this._notify();
    this._loop();
    return this.snapshot();
  }

  _addInternal(entries) {
    for (const e of entries) {
      const id = String(e.id);
      const key = `${e.kind}:${id}`;
      const existing = this.items.find((i) => i.key === key);
      if (existing) {
        if (existing.state === 'failed' || existing.state === 'done') Object.assign(existing, { state: 'queued', percent: 0, reason: '' });
        continue;
      }
      this.items.push({ key, kind: e.kind, id, title: e.title || id, state: 'queued', percent: 0, reason: '', dep: !!e.dep, requiredBy: e.requiredBy || '' });
    }
  }

  cancel(key) {
    const it = this.items.find((i) => i.key === key);
    if (it && it.state === 'queued' && !this.inBatch.has(key)) this.items = this.items.filter((i) => i !== it);
    this._flush();
    return this.snapshot();
  }

  /** Remove finished items (and failed ones too if `failed`), plus warnings if nothing is active. */
  clearFinished({ failed = false } = {}) {
    this.items = this.items.filter((i) => ACTIVE.has(i.state) || (i.state === 'failed' && !failed));
    if (!this._busy() && failed) this.warnings = [];
    this._flush();
    return this.snapshot();
  }

  async _loop() {
    if (this.running) return;
    this.running = true;
    this._notify();
    try {
      for (;;) {
        const ws = this.items.filter((i) => i.kind === 'workshop' && i.state === 'queued').slice(0, BATCH_SIZE);
        if (ws.length) {
          await this._workshop(ws);
          continue;
        }
        const gh = this.items.find((i) => i.kind === 'github' && i.state === 'queued');
        if (gh) {
          await this._github(gh);
          continue;
        }
        break;
      }
    } finally {
      this.running = false;
      this._flush();
      this.emit('idle', this.snapshot());
    }
  }

  async _install(it, fn) {
    it.state = 'installing';
    this._notify();
    try {
      const r = await fn();
      const folder = typeof r === 'string' ? r : r && r.folder;
      let info = null;
      try {
        info = this.h.inspect && folder ? this.h.inspect(folder) : null;
      } catch {
        info = null; // unreadable About.xml must not fail the install
      }
      if (info) {
        if (info.title) it.title = info.title;
        if (info.queue && info.queue.length) this._addInternal(info.queue.map((e) => ({ ...e, requiredBy: info.title || it.title })));
        for (const u of info.unresolved || []) this.warnings.push({ ...u, requiredBy: info.title || it.title });
      }
      it.state = 'done';
      it.percent = 100;
    } catch (e) {
      it.state = 'failed';
      it.reason = e && e.message ? e.message : String(e);
    }
    this._notify();
  }

  async _workshop(batch) {
    const byId = new Map(batch.map((i) => [i.id, i]));
    this.inBatch = new Set(batch.map((i) => i.key));
    const handled = new Set();
    let chain = Promise.resolve();
    let current = null;

    const setCurrent = (id) => {
      const it = byId.get(id);
      if (!it) return;
      current = it;
      if (it.state === 'queued') {
        it.state = 'downloading';
        it.percent = 0;
      }
      this._notify();
    };
    const fail = (id, reason) => {
      const it = byId.get(id);
      if (!it || handled.has(id)) return;
      handled.add(id);
      it.state = 'failed';
      it.reason = reason;
      this._notify();
    };
    const startInstall = (id) => {
      const it = byId.get(id);
      if (!it || handled.has(id)) return;
      handled.add(id);
      chain = chain.then(() => this._install(it, () => this.h.installWorkshop(id)));
    };
    const onEvent = (ev) => {
      if (ev.type === 'start') setCurrent(ev.id);
      else if (ev.type === 'percent' && current) {
        current.percent = ev.percent;
        this._notify();
      } else if (ev.type === 'ok') startInstall(ev.id);
      else if (ev.type === 'fail') fail(ev.id, ev.reason || 'download failed');
    };

    setCurrent(batch[0].id);
    try {
      const res = await this.h.downloadWorkshop([...byId.keys()], onEvent);
      for (const id of res.ok) startInstall(id);
      for (const f of res.failed) fail(f.id, f.reason);
    } catch (e) {
      for (const it of batch) fail(it.id, e && e.message ? e.message : String(e));
    }
    await chain;
    for (const it of batch) fail(it.id, 'no result from SteamCMD');
    try {
      if (this.h.afterBatch) this.h.afterBatch();
    } catch {
      /* cleanup is best effort */
    }
    this.inBatch = new Set();
    this._notify();
  }

  async _github(it) {
    this.inBatch = new Set([it.key]);
    it.state = 'downloading';
    this._notify();
    await this._install(it, () => this.h.installGithub(it.id));
    this.inBatch = new Set();
  }
}

module.exports = { DownloadQueue, ACTIVE };
