/*
 * Minimal stand-in for Obsidian's `obsidian` module, enough to load main.js in node.
 *
 * Only what main.js touches is implemented, and the two pieces with observable
 * semantics (getAllTags, normalizePath) follow Obsidian's documented behavior, so a
 * test here means the same thing it means inside the app. Everything else is inert:
 * the UI classes exist so the module evaluates, not to be rendered.
 */

class Events {
  constructor() { this.handlers = new Map(); }
  on(name, fn) { (this.handlers.get(name) || this.handlers.set(name, []).get(name)).push(fn); return { name, fn }; }
  offref() {}
  trigger(name, ...args) { for (const fn of this.handlers.get(name) || []) fn(...args); }
}

class TAbstractFile { constructor(path) { this.path = path; this.name = path.split('/').pop(); } }
class TFile extends TAbstractFile {
  constructor(path, stat) {
    super(path);
    const base = this.name;
    const dot = base.lastIndexOf('.');
    this.basename = dot > 0 ? base.slice(0, dot) : base;
    this.extension = dot > 0 ? base.slice(dot + 1) : '';
    this.parent = { path: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/' };
    this.stat = stat || { mtime: 0, ctime: 0, size: 0 };
  }
}
class TFolder extends TAbstractFile { constructor(path) { super(path); this.children = []; } }

class Plugin {
  constructor(app, manifest) { this.app = app; this.manifest = manifest; }
  addStatusBarItem() { return { setText(t) { this.text = t; } }; }
  addSettingTab() {}
  addCommand() {}
  registerEvent() {}
  register() {}
  async loadData() { return this._data; }
  async saveData(data) { this._data = JSON.parse(JSON.stringify(data)); }
}

class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; } hide() {} }
class Setting {
  constructor() { this.infoEl = {}; this.controlEl = {}; }
  setName() { return this; } setDesc() { return this; }
  addText() { return this; } addSearch() { return this; } addToggle() { return this; }
  addDropdown() { return this; } addButton() { return this; } addExtraButton() { return this; }
}
class Modal { constructor(app) { this.app = app; this.contentEl = {}; } open() {} close() {} }
class Notice { constructor(message) { this.message = String(message); Notice.seen.push(this.message); } }
Notice.seen = [];
class Scope {
  constructor(parent) { this.parent = parent; this.keys = []; }
  register(mods, key, fn) { this.keys.push({ mods, key, fn }); }
}

/** Obsidian: frontmatter tags and inline tags, each as "#…", no duplicates. */
function getAllTags(cache) {
  if (!cache) return null;
  const out = new Set(Object.keys(cache.tags || {}));
  const fm = cache.frontmatter || {};
  const raw = fm.tags !== undefined ? fm.tags : fm.tag;
  const list = raw === undefined || raw === null ? [] : (Array.isArray(raw) ? raw : String(raw).split(/[,\s]+/));
  for (const t of list) {
    const s = String(t).trim().replace(/^#+/, '');
    if (s) out.add('#' + s);
  }
  return [...out];
}

/** Obsidian: posix-style, no leading/trailing slash, no duplicate slashes. */
function normalizePath(p) {
  const s = String(p).replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
  return s === '' ? '/' : s;
}

module.exports = {
  Events, TAbstractFile, TFile, TFolder, Plugin, PluginSettingTab, Setting, Modal, Notice, Scope,
  getAllTags, normalizePath,
};