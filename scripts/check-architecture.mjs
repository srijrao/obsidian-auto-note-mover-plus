// Architecture checks: the conventions this codebase settled on, made executable.
//
// Each check exists because a specific mess was found and removed, and nothing else
// stops it from coming back in a later edit:
//
//   1. tags are read in exactly one place            (was: rule engine + suggestion list)
//   2. folder paths are normalized in exactly one    (was: exclude, decide, moveNow)
//   3. every CSS class in styles.css is emitted      (was: .anm-rule-summary, dead)
//   4. no top-level name is declared twice           (a shadowing redeclare is silent)
//   5. every test-seam export names something real   (renames must update the seam)
//   6. the README does not promise removed features  (was: note-mover: disable, "Advanced…")
//
// Run by `npm run build`. Exit 1 lists every failure; nothing here reads the network.

import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const main = read('main.js');
const css = read('styles.css');
const readme = read('README.md');

const errs = [];
const count = (haystack, needle) => haystack.split(needle).length - 1;
const check = (ok, msg) => { if (!ok) errs.push(msg); };

/* 1. One tag reader: tagsOf() wraps getAllTags, everybody else calls tagsOf. */
const tagReads = count(main, 'getAllTags(');
check(tagReads === 1, `getAllTags() is called ${tagReads}x in main.js; only tagsOf() may call it`);

/* 2. One folder normalization: trimSlashes() is the only place outer slashes go. */
const trimReads = count(main, 'replace(/^\\/+|\\/+$/g');
check(trimReads === 1, `the outer-slash regex appears ${trimReads}x in main.js; only trimSlashes() may use it`);

/* 3. No dead CSS: a rule nothing emits is a leftover, not a style. */
const cssClasses = [...new Set(css.match(/\.anm-[a-z-]+/g) || [])].map((c) => c.slice(1));
for (const cls of cssClasses) check(main.includes(cls), `styles.css styles .${cls}, but main.js never emits it`);

/* 4. No duplicate top-level declarations (a second one silently wins). */
const declared = [...main.matchAll(/^(?:async )?(?:function|class|const) ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
const dupes = [...new Set(declared.filter((n, i) => declared.indexOf(n) !== i))];
check(dupes.length === 0, `declared more than once: ${dupes.join(', ')}`);

/* 5. The test seam only exports names that exist. */
for (const seam of ['_ui', '_engine']) {
  const m = main.match(new RegExp(`AutoNoteMoverPlugin\\.${seam} = \\{([\\s\\S]*?)\\};`));
  check(!!m, `AutoNoteMoverPlugin.${seam} export block not found`);
  if (!m) continue;
  const names = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  for (const name of names) {
    check(new RegExp(`(?:function|class|const) ${name}\\b`).test(main),
      `${seam} exports ${name}, which is not declared in main.js`);
  }
}

/* 6. Docs are a contract: a feature the code does not have must not be in the README. */
for (const lie of ['note-mover:', 'Advanced…']) {
  check(!readme.includes(lie), `README documents "${lie}", which the plugin does not do`);
}

if (errs.length) {
  console.error(errs.map((e) => '  ' + e).join('\n'));
  process.exit(1);
}
console.log(`ok architecture (${cssClasses.length} css classes, ${declared.length} top-level names, seams checked)`);