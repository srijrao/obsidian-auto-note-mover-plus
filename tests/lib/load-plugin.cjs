/*
 * Loads main.js in plain node, with `obsidian` resolved to tests/lib/obsidian-stub.cjs.
 *
 * main.js is CommonJS and requires `obsidian` at module scope, so the only way to reach
 * the engine outside a running Obsidian is to intercept that one request. No bundler,
 * no dependencies — the same constraint the plugin itself lives under.
 */
const Module = require('node:module');
const path = require('node:path');

const MAIN = path.join(__dirname, '..', '..', 'main.js');
const originalLoad = Module._load;
let patched = false;

function patch() {
  if (patched) return;
  Module._load = function (request, ...rest) {
    if (request === 'obsidian') return require('./obsidian-stub.cjs');
    return originalLoad.call(this, request, ...rest);
  };
  patched = true;
}

/** The plugin class, freshly required, with _engine / _ui attached. */
function loadPlugin() {
  patch();
  delete require.cache[require.resolve(MAIN)];
  return require(MAIN);
}

module.exports = { loadPlugin };