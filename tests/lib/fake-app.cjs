/*
 * A fake App for exercising the plugin's decision and move paths in node.
 *
 * Records what the plugin asked the vault to do (`created`, `moves`) instead of
 * touching a disk, and answers lookups from an in-memory file list.
 */
const { TFile, TFolder } = require('./obsidian-stub.cjs');

function makeFile(path, stat) {
  return new TFile(path, stat);
}

/**
 * @param {object} spec
 * @param {string[]} [spec.files]  note paths, e.g. ['Inbox/a.md']
 * @param {string[]} [spec.folders] folder paths that already exist
 * @param {object} [spec.caches]   path -> metadataCache cache object
 */
function makeApp({ files = [], folders = [], caches = {} } = {}) {
  const byPath = new Map(files.map((p) => [p, makeFile(p)]));
  const created = [];
  const moves = [];
  const vault = {
    getAbstractFileByPath: (p) => byPath.get(p) || (folders.includes(p) ? new TFolder(p) : null),
    getMarkdownFiles: () => [...byPath.values()].filter((f) => f.extension === 'md'),
    getAllLoadedFiles: () => [
      ...folders.map((p) => new TFolder(p)),
      ...[...byPath.values()],
    ],
    createFolder: async (p) => { created.push(p); folders.push(p); },
    on: () => ({}),
  };
  const app = {
    vault,
    metadataCache: { getFileCache: (f) => caches[f.path] || null, on: () => ({}) },
    fileManager: { renameFile: async (f, to) => { moves.push({ from: f.path, to }); } },
    workspace: { onLayoutReady: (fn) => fn(), getActiveFile: () => null },
    keymap: { pushScope() {}, popScope() {} },
  };
  return { app, byPath, created, moves };
}

module.exports = { makeApp, makeFile };