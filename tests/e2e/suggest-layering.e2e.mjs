#!/usr/bin/env node
// Real-Obsidian regression test for the folder/tag suggestion list, the dialogs, and scroll.
//
// Drives a real Obsidian (Electron) under Xvfb over CDP, with real mouse clicks, on a
// throwaway vault. Runs every scenario twice: Settings as a popout window (the
// `settingsPopoutWindow` option the field bug came from) and Settings in-window.
//
// Guards:
//   - the list renders in the SAME window as its input, never another window
//   - it is the topmost element where it is drawn (elementFromPoint), never behind a dialog
//   - opening a dialog does not pop a list open by itself
//   - one press opens exactly one thing; picking a suggestion never clicks what is beneath
//   - re-rendering / closing a dialog leaves no list behind, visible or hidden
//   - the property editor's key dropdown re-draws without throwing
//   - changing a setting / a rule never scrolls the pane back to the top
//
// Env: OBSIDIAN_BIN (default: the extracted AppImage in jev-gui-sandbox), PLUGIN_SRC (dir with
// main.js/manifest.json/styles.css; default: this repo), CDP_PORT, KEEP=1 (keep the scratch vault).
// Exit 0 = all green; 1 = an assertion failed; 2 = could not start Obsidian.

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, sleep } from '../lib/cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const SRC = process.env.PLUGIN_SRC || REPO; // where main.js / manifest.json / styles.css come from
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

let failures = 0;
let passes = 0;
const check = (cond, msg, detail) => {
  if (cond) { passes += 1; console.log(`  ok   ${msg}`); }
  else { failures += 1; console.log(`  FAIL ${msg}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`); }
};

/* ---------------- throwaway vault ---------------- */

const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'anm-e2e-'));
const vault = path.join(root, 'vault');
const userData = path.join(root, 'userdata');
const pluginDir = path.join(vault, '.obsidian', 'plugins', 'auto-note-mover-plus');
fs.mkdirSync(pluginDir, { recursive: true });
fs.mkdirSync(userData, { recursive: true });
for (const d of ['Projects/Alpha', 'Projects/Beta', 'Archive/2025', 'Inbox', 'Reference', 'Journal']) {
  fs.mkdirSync(path.join(vault, d), { recursive: true });
}
for (let i = 1; i <= 5; i++) {
  fs.writeFileSync(path.join(vault, 'Inbox', `note${i}.md`), `---\nstatus: done\ntype: project\n---\n# note ${i}\n`);
}
for (const f of ['main.js', 'manifest.json', 'styles.css']) fs.copyFileSync(path.join(SRC, f), path.join(pluginDir, f));
fs.writeFileSync(path.join(pluginDir, 'data.json'), JSON.stringify({
  trigger_auto_manual: 'Manual',
  rule_ui: 'pills',
  folder_tag_pattern: [
    { folder: 'Archive', property: 'status', op: 'equals', value: 'done' },
    { folder: 'Projects/Alpha', tag: '#alpha' },
    { folder: 'Reference', pattern: '^ref' },
    // Padding rules: the settings pane must scroll in both window sizes for the scroll checks.
    ...Array.from({ length: 12 }, (_, i) => ({ folder: `Projects/Beta`, tag: `#pad${i}` })),
  ],
  excluded_folder: [{ folder: 'Journal' }],
}));
fs.writeFileSync(path.join(vault, '.obsidian', 'community-plugins.json'), '["auto-note-mover-plus"]');
fs.writeFileSync(path.join(userData, 'obsidian.json'), JSON.stringify({
  vaults: { e2e00001: { path: vault, ts: 1700000000000, open: true } }, active: 'e2e00001',
}));

/* ---------------- launch ---------------- */

const procs = [];
const cleanup = () => {
  for (const p of procs.reverse()) { try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ } }
  if (!process.env.KEEP) fs.rmSync(root, { recursive: true, force: true });
};
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));

if (!fs.existsSync(OBSIDIAN_BIN)) { console.error(`Obsidian not found: ${OBSIDIAN_BIN} (set OBSIDIAN_BIN)`); process.exit(2); }
const xvfb = spawn('Xvfb', [`:${DISPLAY_NUM}`, '-screen', '0', '1280x900x24'], { detached: true, stdio: 'ignore' });
procs.push(xvfb);
await sleep(800);
const obsidian = spawn(OBSIDIAN_BIN, ['--no-sandbox', `--user-data-dir=${userData}`,
  `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'],
{ detached: true, stdio: 'ignore', env: { ...process.env, DISPLAY: `:${DISPLAY_NUM}` }, cwd: path.dirname(OBSIDIAN_BIN) });
procs.push(obsidian);

let main;
try {
  main = await connect(PORT, { timeoutMs: 60000 });
} catch (e) {
  console.error('could not reach Obsidian over CDP:', e.message);
  process.exit(2);
}
const exceptions = [];
const watch = async (c, name) => {
  await c.send('Runtime.enable');
  c.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      exceptions.push(`${name}: ${((d.exception && d.exception.description) || d.text).split('\n')[0]}`);
    }
  });
};
await watch(main, 'main');

// Wait for the workspace, accept the "trust author" prompt, enable the plugin.
for (let i = 0; i < 120; i++) {
  if (await main.evaluate(`!!(window.app && app.workspace && app.workspace.layoutReady)`).catch(() => false)) break;
  await sleep(250);
}
await main.evaluate(`(() => { const b = [...document.querySelectorAll('.modal-container button')].find((b) => /Trust author/i.test(b.textContent)); if (b) b.click(); return !!b; })()`);
await sleep(1500);
const enabled = await main.evaluate(`(async () => { await app.plugins.enablePlugin('auto-note-mover-plus'); return !!app.plugins.plugins['auto-note-mover-plus']; })()`);
if (!enabled) { console.error('plugin did not load'); process.exit(2); }
console.log(`Obsidian ${await main.evaluate('require("electron").ipcRenderer.sendSync("version")').catch(() => '?')}, plugin loaded`);

/* ---------------- page-side helpers ---------------- */

// Every window Obsidian has open, keyed by name. Settings' window is its own when popped out.
const PAGE_HELPERS = `
window.__anm = {
  docs() {
    const out = { main: document };
    if (app.setting && app.setting.win && app.setting.win.document !== document) out.settings = app.setting.win.document;
    return out;
  },
  sdoc() { return (app.setting.win && app.setting.win.document) || document; },
  visible(el) { const r = el.getBoundingClientRect(); return el.isConnected && r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none'; },
  suggests() {
    const out = [];
    for (const [name, d] of Object.entries(this.docs())) for (const el of d.querySelectorAll('.anm-suggest')) out.push({ doc: name, el });
    return out;
  },
  modals() { return [...this.sdoc().querySelectorAll('.modal')].filter((m) => m.isConnected); },
  topModalTitle() { const m = this.modals().pop(); return m ? ((m.querySelector('h2') || {}).textContent || '') : ''; },
  rect(el, scroll) { if (scroll) el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; },
  last(sel) { const els = [...this.sdoc().querySelectorAll(sel)]; return els[els.length - 1] || null; },
  buttonIn(scopeSel, text) {
    const scope = this.last(scopeSel); if (!scope) return null;
    return [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === text && this.visible(b)) || null;
  },
  scroller(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const oy = n.ownerDocument.defaultView.getComputedStyle(n).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 4) return n;
    }
    return null;
  },
  settingsScroller() { return this.scroller(this.sdoc().querySelector('.anm-settings')); },
  sheetScroller() { const m = this.modals().pop(); return m && this.scroller(m.querySelector('.anm-sheet')); },
  settingByName(name) {
    return [...this.sdoc().querySelectorAll('.anm-settings .setting-item')].find((it) => (it.querySelector('.setting-item-name') || {}).textContent === name) || null;
  },
  snapshot() {
    const sg = this.suggests();
    const vis = sg.filter((s) => this.visible(s.el));
    const out = { total: sg.length, visible: vis.length, docs: sg.map((s) => s.doc), modals: this.modals().length, top: this.topModalTitle() };
    if (vis[0]) {
      const el = vis[0].el; const d = el.ownerDocument; const w = d.defaultView;
      const items = [...el.querySelectorAll('.suggestion-item')];
      out.items = items.map((i) => i.textContent);
      out.topmost = items.slice(0, 4).map((it) => { const r = it.getBoundingClientRect(); const hit = d.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && it.contains(hit); });
      const r = el.getBoundingClientRect();
      out.inViewport = r.top >= 0 && r.left >= 0 && r.bottom <= w.innerHeight + 1 && r.right <= w.innerWidth + 1;
      out.listDoc = vis[0].doc;
    }
    return out;
  },
};
true`;

const snap = () => main.evaluate(`__anm.snapshot()`);
const rectOf = (expr) => main.evaluate(`(() => { const el = ${expr}; return el ? __anm.rect(el, true) : null; })()`);

async function scenario(popout) {
  const label = popout ? 'Settings in a popout window' : 'Settings in the main window';
  console.log(`\n# ${label}`);
  await main.evaluate(`(() => { app.setting.close(); app.vault.setConfig('settingsPopoutWindow', ${popout}); return true; })()`);
  await sleep(400);
  await main.evaluate(`(() => { app.setting.open(); app.setting.openTabById('auto-note-mover-plus'); return true; })()`);
  await sleep(1500);
  await main.evaluate(PAGE_HELPERS);

  const inPopout = await main.evaluate(`!!(app.setting.win && app.setting.win !== window)`);
  check(inPopout === popout, `settings opened ${popout ? 'in its own window' : 'in the main window'}`, { inPopout });
  const ui = popout ? await connect(PORT, { match: (t) => t.type === 'page' && /^Settings/.test(t.title) }) : main;
  if (popout) await watch(ui, 'settings');
  await ui.send('Page.bringToFront');

  let s = await snap();
  check(s.total === 0, 'no suggestion containers exist before any input is used', s);
  const baseModals = s.modals;

  // 1. Open a rule: one press, one dialog, no list popping open by itself.
  let r = await rectOf(`__anm.sdoc().querySelector('.anm-pill-folder')`);
  await ui.click(r.x, r.y); await sleep(700);
  s = await snap();
  check(s.modals === baseModals + 1 && s.top === 'Rule', 'clicking a rule pill opens exactly one dialog (Rule)', s);
  check(s.visible === 0, 'opening the dialog does not pop a folder list open', s);

  // 2. Click the folder field: one list, in this window, on top, on screen.
  r = await rectOf(`__anm.last('.anm-sheet input[type=search]')`);
  await ui.click(r.x, r.y); await sleep(500);
  // Clear the field so every folder is offered (and the list overlaps the dialog's buttons).
  await main.evaluate(`(() => { const i = __anm.last('.anm-sheet input[type=search]'); i.value = ''; i.dispatchEvent(new i.ownerDocument.defaultView.Event('input', { bubbles: true })); return true; })()`);
  await sleep(300);
  s = await snap();
  check(s.visible === 1 && s.total === 1, 'clicking the folder field shows exactly one list', s);
  check(s.listDoc === (popout ? 'settings' : 'main'), 'the list is in the same window as the field', { listDoc: s.listDoc });
  check(!s.docs.includes('main') || !popout, 'nothing is drawn in the main window while Settings is popped out', s.docs);
  check(Array.isArray(s.topmost) && s.topmost.length > 0 && s.topmost.every(Boolean), 'every list item is the topmost element where it is drawn (not behind anything)', s.topmost);
  check(s.inViewport === true, 'the list is inside the visible window', s);
  check(s.modals === baseModals + 1, 'opening the list opened no other dialog', s);

  // 3. Pick an item that sits over one of the dialog's buttons: it picks, and presses nothing beneath.
  const pickIdx = await main.evaluate(`(() => {
    const w = __anm.suggests().find((x) => __anm.visible(x.el)).el; const d = w.ownerDocument;
    const its = [...w.querySelectorAll('.suggestion-item')];
    w.style.visibility = 'hidden';
    let found = -1;
    its.forEach((it, i) => { if (found >= 0) return; const r = it.getBoundingClientRect(); const hit = d.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (hit && hit.closest('button')) found = i; });
    w.style.visibility = '';
    return found >= 0 ? found : Math.min(3, its.length - 1);
  })()`);
  const pickText = s.items[pickIdx];
  r = await rectOf(`__anm.suggests().find((x) => __anm.visible(x.el)).el.querySelectorAll('.suggestion-item')[${pickIdx}]`);
  const beneath = await main.evaluate(`(() => { const w = __anm.suggests()[0].el; w.style.visibility = 'hidden'; const hit = __anm.sdoc().elementFromPoint(${r.x}, ${r.y}); w.style.visibility = ''; return hit ? (hit.closest('button') ? 'button:' + hit.closest('button').textContent.trim() : hit.className || hit.tagName) : null; })()`);
  await ui.click(r.x, r.y); await sleep(600);
  s = await snap();
  const val = await main.evaluate(`__anm.last('.anm-sheet input[type=search]').value`);
  check(val === pickText, `clicking "${pickText}" fills the folder field`, { val, beneath });
  check(s.total === 0, 'the list is gone after a pick', s);
  check(s.modals === baseModals + 1 && s.top === 'Rule', `the click did not fall through to what was beneath (${beneath})`, s);

  // 4. Open the list, then re-render the dialog (+ Tag): no list left behind.
  r = await rectOf(`__anm.last('.anm-sheet input[type=search]')`);
  await ui.click(r.x, r.y); await sleep(400);
  check((await snap()).visible === 1, 'the list re-opens on a second click');
  r = await rectOf(`__anm.buttonIn('.anm-sheet', '+ Tag')`);
  await ui.click(r.x, r.y); await sleep(500);
  s = await snap();
  check(s.total === 0, '+ Tag re-renders the dialog and leaves no list behind', s);
  check(s.modals === baseModals + 1, '+ Tag opened no other dialog', s);

  // 5. Escape closes only the list, not the dialog.
  r = await rectOf(`__anm.last('.anm-sheet input[type=search]')`);
  await ui.click(r.x, r.y); await sleep(400);
  await ui.key('Escape', 'Escape', 27);
  await sleep(300);
  s = await snap();
  check(s.total === 0 && s.modals === baseModals + 1, 'Escape closes the list and keeps the dialog', s);

  // 6. + Property: exactly one more dialog, no list over it.
  r = await rectOf(`__anm.last('.anm-sheet input[type=search]')`);
  await ui.click(r.x, r.y); await sleep(400);
  r = await rectOf(`__anm.buttonIn('.anm-sheet', '+ Property')`);
  await ui.click(r.x, r.y); await sleep(700);
  s = await snap();
  check(s.modals === baseModals + 2 && s.top === 'Property', '+ Property opens exactly one dialog on top', s);
  check(s.total === 0, 'no list is left over the property dialog', s);

  // 7. Property editor: choosing a key re-draws (operators follow the key) without throwing.
  const before = exceptions.length;
  const ops = await main.evaluate(`(async () => {
    const m = __anm.modals().pop(); const sel = m.querySelector('select');
    sel.value = 'status'; sel.dispatchEvent(new sel.ownerDocument.defaultView.Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    const m2 = __anm.modals().pop();
    return { title: (m2.querySelector('h2') || {}).textContent, key: m2.querySelector('select').value, selects: m2.querySelectorAll('select').length };
  })()`);
  check(exceptions.length === before, 'changing the key does not throw', exceptions.slice(before));
  check(ops.title === 'Property' && ops.key === 'status' && ops.selects >= 3, 'the property dialog re-draws with the chosen key and its seen values', ops);

  // 8. Close both dialogs with their own buttons: back to settings, nothing left behind.
  r = await rectOf(`__anm.buttonIn('.modal:last-of-type', 'Cancel') || [...__anm.modals().pop().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel')`);
  await ui.click(r.x, r.y); await sleep(500);
  s = await snap();
  check(s.modals === baseModals + 1 && s.top === 'Rule', 'Cancel closes only the property dialog', s);

  // 8b. A cancelled property edit must not change the rule underneath it.
  r = await rectOf(`[...__anm.last('.anm-sheet').querySelectorAll('.setting-item')].find((it) => (it.querySelector('.setting-item-name') || {}).textContent === 'status equals done')?.querySelector('button')`);
  await ui.click(r.x, r.y); await sleep(700);
  s = await snap();
  check(s.top === 'Property', "Edit… opens the property dialog for that rule's own condition", s);
  await main.evaluate(`(async () => {
    const m = __anm.modals().pop(); const sel = m.querySelector('select');
    sel.value = 'type'; sel.dispatchEvent(new sel.ownerDocument.defaultView.Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    return true;
  })()`);
  r = await rectOf(`[...__anm.modals().pop().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel')`);
  await ui.click(r.x, r.y); await sleep(500);
  // Force the sheet to draw itself again from the rule, not from what is on screen.
  r = await rectOf(`__anm.buttonIn('.anm-sheet', '+ Tag')`);
  await ui.click(r.x, r.y); await sleep(500);
  const names = await main.evaluate(`(() => { const m = __anm.last('.anm-sheet'); return m ? [...m.querySelectorAll('.setting-item-name')].map((n) => n.textContent) : null; })()`);
  check(Array.isArray(names) && names.includes('status equals done') && !names.some((n) => /^type\b/.test(n)),
    'cancelling the property dialog leaves the rule condition unchanged', names);

  r = await rectOf(`[...__anm.modals().pop().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel')`);
  await ui.click(r.x, r.y); await sleep(500);
  s = await snap();
  check(s.modals === baseModals && s.total === 0, 'Cancel closes the rule dialog and leaves nothing behind', s);

  // 9. Classic rows: the folder field in the settings list itself.
  await main.evaluate(`(async () => { const p = app.plugins.plugins['auto-note-mover-plus']; p.settings.rule_ui = 'rows'; app.setting.openTabById('auto-note-mover-plus'); return true; })()`);
  await sleep(600);
  r = await rectOf(`__anm.sdoc().querySelector('.anm-settings input[type=search]')`);
  await ui.click(r.x, r.y); await sleep(400);
  await main.evaluate(`(() => { const i = __anm.sdoc().querySelector('.anm-settings input[type=search]'); i.value = ''; i.dispatchEvent(new i.ownerDocument.defaultView.Event('input', { bubbles: true })); return true; })()`);
  await sleep(300);
  s = await snap();
  check(s.visible === 1 && s.listDoc === (popout ? 'settings' : 'main'), 'classic rows: one list, in the settings window', s);
  check(Array.isArray(s.topmost) && s.topmost.every(Boolean), 'classic rows: the list is on top of the settings dialog', s.topmost);
  // Focusing a second field closes the first list (one at a time).
  r = await rectOf(`__anm.sdoc().querySelectorAll('.anm-settings input[type=search]')[1]`);
  await ui.click(r.x, r.y); await sleep(400);
  s = await snap();
  check(s.visible <= 1 && s.total <= 1, 'moving to another field never leaves two lists open', s);
  await main.evaluate(`(() => { const p = app.plugins.plugins['auto-note-mover-plus']; p.settings.rule_ui = 'pills'; return true; })()`);

  // 10. Changing a setting keeps the reader where they were (no jump to the top).
  await main.evaluate(`(() => { app.setting.openTabById('auto-note-mover-plus'); return true; })()`);
  await sleep(600);
  const scrollTop = () => main.evaluate(`(() => { const h = __anm.settingsScroller(); return h ? Math.round(h.scrollTop) : null; })()`);
  // Largest offset the pane allows now: a shorter page legitimately clamps the scroll, by no more than it shrank.
  const maxTop = () => main.evaluate(`(() => { const h = __anm.settingsScroller(); return h ? Math.round(h.scrollHeight - h.clientHeight) : null; })()`);
  const scrollable = await main.evaluate(`!!__anm.settingsScroller()`);
  check(scrollable, 'the settings pane scrolls (precondition for the jump checks)');
  const keepsPlace = async (what, targetExpr) => {
    // Bring the control to the middle of the pane, then click it for real.
    r = await rectOf(targetExpr);
    const before = await scrollTop();
    await ui.click(r.x, r.y); await sleep(600);
    const after = await scrollTop();
    const expected = Math.min(before, await maxTop());
    check(before > 50 && after !== null && Math.abs(after - expected) <= 2, `${what}: the pane stays where it was`, { before, after, expected });
  };
  await keepsPlace('flipping a toggle', `__anm.settingByName('Use regular expressions to check for excluded folder').querySelector('.checkbox-container')`);
  await keepsPlace('flipping it back', `__anm.settingByName('Use regular expressions to check for excluded folder').querySelector('.checkbox-container')`);
  await keepsPlace('moving a rule down', `[...__anm.sdoc().querySelectorAll('.anm-settings .clickable-icon[aria-label="Move down"]')][8]`);
  await keepsPlace('adding an excluded folder', `__anm.settingByName('Add Excluded Folder').querySelector('button')`);
  await keepsPlace('deleting that excluded folder', `[...__anm.sdoc().querySelectorAll('.anm-settings .clickable-icon[aria-label="Delete"]')].pop()`);

  // 11. Same inside the rule dialog: adding a condition keeps the dialog's scroll.
  r = await rectOf(`__anm.sdoc().querySelector('.anm-pill-folder')`);
  await ui.click(r.x, r.y); await sleep(700);
  for (let i = 0; i < 12 && !(await main.evaluate(`!!__anm.sheetScroller()`)); i++) {
    await main.evaluate(`(() => { __anm.buttonIn('.anm-sheet', '+ Tag').click(); return true; })()`);
    await sleep(150);
  }
  const sheetTop = () => main.evaluate(`(() => { const h = __anm.sheetScroller(); return h ? Math.round(h.scrollTop) : null; })()`);
  check(await main.evaluate(`!!__anm.sheetScroller()`), 'the rule dialog scrolls (precondition)');
  r = await rectOf(`[...__anm.last('.anm-sheet').querySelectorAll('button')].filter((b) => b.textContent.trim() === '+ Title').pop()`);
  const sBefore = await sheetTop();
  await ui.click(r.x, r.y); await sleep(600);
  const sAfter = await sheetTop();
  check(sBefore > 50 && sAfter !== null && Math.abs(sAfter - sBefore) <= 2, 'adding a blocker in the rule dialog keeps its scroll', { sBefore, sAfter });
  r = await rectOf(`[...__anm.modals().pop().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel')`);
  await ui.click(r.x, r.y); await sleep(500);

  await main.evaluate(`(() => { app.setting.close(); return true; })()`);
  await sleep(600);
  s = await main.evaluate(`(() => { const n = document.querySelectorAll('.anm-suggest').length; return n; })()`);
  check(s === 0, 'closing settings leaves no list in the main window', s);
  if (popout) ui.close();
}

try {
  await scenario(true);
  await scenario(false);
} catch (e) {
  failures += 1;
  console.log(`  FAIL scenario aborted: ${e.message}`);
}
check(exceptions.length === 0, 'no uncaught exceptions in any Obsidian window', exceptions);

console.log(`\n${passes} passed, ${failures} failed`);
main.close();
process.exit(failures ? 1 : 0);
