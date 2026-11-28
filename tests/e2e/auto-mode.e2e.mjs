#!/usr/bin/env node
// Real-Obsidian test for Automatic mode: does a note move with no command?
// Drives real Obsidian under Xvfb over CDP on a throwaway vault, plugin enabled at startup.
// Env: OBSIDIAN_BIN, PLUGIN_SRC, CDP_PORT, KEEP=1. Exit 0 green, 1 fail, 2 could not start.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, sleep } from '../lib/cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const SRC = process.env.PLUGIN_SRC || REPO;
const OBSIDIAN_BIN = resolveObsidian();
function resolveObsidian() {
  // OBSIDIAN_BIN wins; otherwise an `obsidian` on PATH; otherwise stop with a clear message.
  if (process.env.OBSIDIAN_BIN) return process.env.OBSIDIAN_BIN;
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const candidate = path.join(dir, 'obsidian');
    if (dir && fs.existsSync(candidate)) return candidate;
  }
  console.error('Obsidian not found: set OBSIDIAN_BIN to the Obsidian executable (e.g. an extracted AppImage).');
  process.exit(2);
}
const PORT = Number(process.env.CDP_PORT || 9400 + Math.floor(Math.random() * 400));
const DISPLAY_NUM = 90 + Math.floor(Math.random() * 9);

let failures = 0, passes = 0;
const check = (cond, msg, detail) => {
  if (cond) { passes += 1; console.log(`  ok   ${msg}`); }
  else { failures += 1; console.log(`  FAIL ${msg}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`); }
};

const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'anm-auto-'));
const vault = path.join(root, 'vault');
const userData = path.join(root, 'userdata');
const pluginDir = path.join(vault, '.obsidian', 'plugins', 'auto-note-mover-plus');
fs.mkdirSync(pluginDir, { recursive: true });
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(path.join(vault, 'Inbox'), { recursive: true });
fs.writeFileSync(path.join(vault, 'Inbox', 'edit-me.md'), '# edit me\n');
fs.writeFileSync(path.join(vault, 'Inbox', 'type-me.md'), '# type me\n');
fs.writeFileSync(path.join(vault, 'Inbox', 'disk-me.md'), '# disk me\n');
fs.writeFileSync(path.join(vault, 'Inbox', 'already.md'), '---\nstatus: done\n---\n# matched before launch\n');
for (const f of ['main.js', 'manifest.json', 'styles.css']) fs.copyFileSync(path.join(SRC, f), path.join(pluginDir, f));
fs.writeFileSync(path.join(pluginDir, 'data.json'), JSON.stringify({
  trigger_auto_manual: 'Automatic',
  settle_ms: 1000,
  folder_tag_pattern: [
    { folder: 'Archive', property: 'status', op: 'equals', value: 'done' },
    { folder: 'Alpha', tag: '#alpha', pattern: '' },
    { folder: 'Reference', tag: '', pattern: '^ref' },
  ],
  excluded_folder: [],
}));
fs.writeFileSync(path.join(vault, '.obsidian', 'community-plugins.json'), '["auto-note-mover-plus"]');
fs.writeFileSync(path.join(userData, 'obsidian.json'), JSON.stringify({
  vaults: { e2e00002: { path: vault, ts: 1700000000000, open: true } }, active: 'e2e00002',
}));

const procs = [];
process.on('exit', () => {
  for (const p of procs.reverse()) { try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ } }
  if (!process.env.KEEP) fs.rmSync(root, { recursive: true, force: true });
});
process.on('SIGINT', () => process.exit(130));

const xvfb = spawn('Xvfb', [`:${DISPLAY_NUM}`, '-screen', '0', '1280x900x24'], { detached: true, stdio: 'ignore' });
procs.push(xvfb);
await sleep(800);
const obs = spawn(OBSIDIAN_BIN, ['--no-sandbox', `--user-data-dir=${userData}`,
  `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'],
{ detached: true, stdio: 'ignore', env: { ...process.env, DISPLAY: `:${DISPLAY_NUM}` }, cwd: path.dirname(OBSIDIAN_BIN) });
procs.push(obs);

let main;
try { main = await connect(PORT, { timeoutMs: 60000 }); } catch (e) { console.error('no CDP:', e.message); process.exit(2); }
const exceptions = [];
await main.send('Runtime.enable');
main.on((m) => { if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails.text); });
for (let i = 0; i < 120; i++) {
  if (await main.evaluate('!!(window.app && app.workspace && app.workspace.layoutReady)').catch(() => false)) break;
  await sleep(250);
}
await main.evaluate(`(() => { const b = [...document.querySelectorAll('.modal-container button')].find((b) => /Trust author/i.test(b.textContent)); if (b) b.click(); return !!b; })()`);
await sleep(2500);
// Trusting loads the community plugins the normal way; only enable by hand if it did not.
let loaded = await main.evaluate(`!!app.plugins.plugins['auto-note-mover-plus']`);
const loadedByStartup = loaded;
if (!loaded) loaded = await main.evaluate(`(async () => { await app.plugins.enablePlugin('auto-note-mover-plus'); return !!app.plugins.plugins['auto-note-mover-plus']; })()`);
if (!loaded) { console.error('plugin did not load'); process.exit(2); }
console.log(`plugin loaded (${loadedByStartup ? 'at startup' : 'by enablePlugin'})`);
await main.send('Page.bringToFront');

const exists = (p) => main.evaluate(`!!app.vault.getAbstractFileByPath(${JSON.stringify(p)})`);
async function waitFor(p, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await exists(p)) return true; await sleep(250); }
  return false;
}

console.log('\n# Automatic mode');
await main.evaluate(`app.vault.create('Inbox/new-alpha.md', '#alpha\\n').then(() => true)`);
check(await waitFor('Alpha/new-alpha.md'), 'a new note created with a matching tag moves');
if (process.env.DIAG) console.log(await main.evaluate(`(() => { const p = app.plugins.plugins['auto-note-mover-plus']; const f = app.vault.getAbstractFileByPath('Inbox/new-alpha.md'); return JSON.stringify({ mode: p.settings.trigger_auto_manual, pending: p.pending.size, decide: f && (({row, reason}) => ({row: row && row.to, reason}))(p.decide(f)), refs: app.vault._.create && app.vault._.create.length, changed: app.metadataCache._.changed && app.metadataCache._.changed.length, files: app.vault.getFiles().map(f => f.path) }); })()`));

await main.evaluate(`app.vault.create('Inbox/ref thing.md', 'x\\n').then(() => true)`);
check(await waitFor('Reference/ref thing.md'), 'a new note whose name matches a pattern moves');

await main.evaluate(`(async () => { const f = app.vault.getAbstractFileByPath('Inbox/edit-me.md'); await app.vault.modify(f, '---\\nstatus: done\\n---\\n# edit me\\n'); })()`);
check(await waitFor('Archive/edit-me.md'), 'an edit that adds a matching property moves the note');

await main.evaluate(`(async () => { const f = app.vault.getAbstractFileByPath('Inbox/type-me.md'); await app.workspace.getLeaf(true).openFile(f); const ed = app.workspace.activeEditor.editor; ed.setCursor(ed.lastLine(), 0); ed.replaceRange('\\n#alpha ', ed.getCursor()); })()`);
check(await waitFor('Alpha/type-me.md', 10000), 'typing a matching tag in the editor moves the note');

fs.writeFileSync(path.join(vault, 'Inbox', 'disk-me.md'), '#alpha\n# disk me\n');
check(await waitFor('Alpha/disk-me.md', 10000), 'a change written to disk (sync) moves the note');

// Tags only in YAML frontmatter (no tag in the body): matched like upstream, via getAllTags.
await main.evaluate(`(async () => {
  await app.vault.create('Inbox/yaml-list.md', '---\\ntags:\\n  - alpha\\n---\\n# yaml list\\n');
  await app.vault.create('Inbox/yaml-inline.md', '---\\ntags: [beta, alpha]\\n---\\n# yaml inline\\n');
  await app.vault.create('Inbox/yaml-string.md', '---\\ntags: alpha\\n---\\n# yaml string\\n');
})()`);
check(await waitFor('Alpha/yaml-list.md', 8000), 'a YAML-only tag (list form) moves the note');
check(await waitFor('Alpha/yaml-inline.md', 8000), 'a YAML-only tag ([a, b] form) moves the note');
check(await waitFor('Alpha/yaml-string.md', 8000), 'a YAML-only tag (bare string) moves the note');
// Exemption keys (1.2.0): both AutoNoteMover: disable and note-mover: disable exempt a note
await main.evaluate(`(async () => {
  await app.vault.create('Inbox/exempt-note-mover.md', '---\\nnote-mover: disable\\n---\\n\\n#alpha\\n');
  await app.vault.create('Inbox/exempt-anm.md', '---\\nAutoNoteMover: disable\\n---\\n\\n#alpha\\n');
})()`);
await sleep(3500);
check(await exists('Inbox/exempt-note-mover.md'), 'note-mover: disable exempts a note from automatic filing');
check(await exists('Inbox/exempt-anm.md'), 'AutoNoteMover: disable exempts a note (regression)');


await main.evaluate(`app.vault.create('Inbox/plain.md', 'nothing\\n').then(() => true)`);
await main.evaluate(`(async () => { const f = app.vault.getAbstractFileByPath('Inbox/plain.md'); await app.fileManager.renameFile(f, 'Inbox/ref renamed.md'); })()`);
check(await waitFor('Reference/ref renamed.md'), 'renaming a note to a matching name moves it');

// Like upstream, Automatic reacts to events only: a note that matched before launch stays put.
check(await exists('Inbox/already.md'), 'a note untouched since before launch is not swept at startup');
const timing = await main.evaluate(`(() => { const e = app.plugins.plugins['auto-note-mover-plus'].constructor._engine; if (!e.settleWaitMs) return 'missing'; return [e.settleWaitMs(2000), e.settleWaitMs('2000'), e.settleWaitMs('3s'), e.settleWaitMs(undefined)]; })()`);
check(JSON.stringify(timing) === '[2000,2000,3000,2000]', 'settle delay is read as milliseconds (2000 = 2 s)', timing);

console.log('\n# Manual mode');
await main.evaluate(`(async () => { const p = app.plugins.plugins['auto-note-mover-plus']; p.settings.trigger_auto_manual = 'Manual'; await p.saveSettings(); })()`);
await main.evaluate(`app.vault.create('Inbox/manual-alpha.md', '#alpha\\n').then(() => true)`);
await sleep(3000);
check(await exists('Inbox/manual-alpha.md'), 'in Manual mode a matching new note stays put');

check(exceptions.length === 0, 'no uncaught exceptions', exceptions);
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
