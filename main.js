/*
 * Auto Note Mover Plus
 *
 * A fork of faru's Auto Note Mover v1.2.0 (MIT, https://github.com/farux/obsidian-auto-note-mover). The original semantics are
 * preserved exactly, because they are what this vault is already filed by:
 *
 *   - rules are evaluated in `folder_tag_pattern` order, FIRST MATCH WINS
 *   - a rule with a pattern is a regex against the note BASENAME
 *   - a rule with a tag is EXACT tag equality (getAllTags), unless regex tags are on
 *   - excluded folders are compared to the note's CURRENT PARENT path
 *   - `AutoNoteMover: disable` in frontmatter skips the note
 *   - `trigger_auto_manual` gates everything except the command path
 *
 * Added in this fork, all backwards compatible with the v1.2.0 data.json:
 *
 *   - property conditions with Excel-style comparison + dates
 *     ({property: "due", op: "older_than", value: "14d"}, gt/lt/between/in/...)
 *   - optional arrays `conditions` / `block` for multi-condition rules
 *   - per-rule `settle` and a global `settle_ms`: a note is only filed after it
 *     has been quiet that long, so a half-typed tag never files it
 *   - "Preview moves" dialog with per-row checkboxes; nothing moves unconfirmed
 *   - destination folders are created instead of failing
 */

const obsidian = require('obsidian');
const { Plugin, PluginSettingTab, Setting, Notice, Modal, TFile, normalizePath } = obsidian;

/* ------------------------------------------------------------------ */
/* Engine                                                             */
/* ------------------------------------------------------------------ */

const OPS = [
  'equals', 'not_equals', 'contains', 'not_contains', 'starts_with', 'ends_with',
  'regex', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'not_in',
  'exists', 'missing', 'empty', 'not_empty',
  'before', 'after', 'on', 'within', 'older_than', 'newer_than', 'weekday', 'month',
];
const DURATION_OPS = new Set(['within', 'older_than', 'newer_than']);
const ORDERING_OPS = new Set(['gt', 'gte', 'lt', 'lte', 'between']);
const FILE_PROPS = new Set(['file.mtime', 'file.ctime', 'file.age', 'file.size',
  'file.name', 'file.folder', 'file.path', 'file.ext']);
// Value type per file pseudo-property — single source for the property editor's
// operator dropdown (engine classifies operators by behavior; the editor filters
// them by value type).
const FILE_PROP_TYPE = {
  'file.mtime': 'date', 'file.ctime': 'date', 'file.age': 'date',
  'file.size': 'number', 'file.name': 'text', 'file.folder': 'text',
  'file.path': 'text', 'file.ext': 'text',
};
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december'];

const DT_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;
const DUR_RE = /^([+-]?)(\d+(?:\.\d+)?)\s*(ms|s|min|m|h|d|w|mo|y)$/i;

function parseDateMs(value) {
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value !== 'string') return null;
  const m = DT_RE.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss, frac, off] = m;
  const ms = frac ? Number((frac + '000000').slice(0, 3)) : 0;
  let t;
  if (off) {
    let offsetMin = 0;
    if (off.toUpperCase() !== 'Z') {
      const sign = off[0] === '+' ? 1 : -1;
      const digits = off.slice(1).replace(':', '');
      offsetMin = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
    }
    t = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(hh || 0), Number(mm || 0),
      Number(ss || 0), ms) - offsetMin * 60000;
  } else {
    t = new Date(Number(y), Number(mo) - 1, Number(d), Number(hh || 0), Number(mm || 0),
      Number(ss || 0), ms).getTime();
  }
  return isNaN(t) ? null : t;
}

function parseDurationMs(value) {
  if (typeof value === 'number') return value * 1000;
  if (typeof value !== 'string') return null;
  const m = DUR_RE.exec(value.trim());
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const n = Number(m[2]);
  const unit = m[3].toLowerCase();
  const factor = { ms: 1, s: 1000, min: 60000, m: 60000, h: 3600000, d: 86400000,
    w: 604800000, mo: 2629800000, y: 31557600000 }[unit];
  return factor ? sign * n * factor : null;
}

/**
 * The settle delay is MILLISECONDS (the settings text says so). A bare number or a
 * digits-only string is ms; a string with a unit ("3s", "1min") goes through
 * parseDurationMs. Never route a bare number through parseDurationMs: it reads
 * numbers as seconds, which turned the 2000 default into a 33-minute wait.
 */
function settleWaitMs(raw) {
  if (typeof raw === 'number' && isFinite(raw)) return Math.max(0, raw);
  if (typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw.trim())) return Number(raw.trim());
  const ms = parseDurationMs(raw);
  return ms === null ? 2000 : Math.max(0, ms);
}

function parseWhenMs(value, nowMs) {
  const abs = parseDateMs(value);
  if (abs !== null) return abs;
  if (typeof value !== 'string') return null;
  const word = value.trim().toLowerCase();
  const now = new Date(nowMs);
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY = 86400000;
  if (word === 'now') return nowMs;
  if (word === 'today') return dayStart;
  if (word === 'yesterday') return dayStart - DAY;
  if (word === 'tomorrow') return dayStart + DAY;
  if (word === 'start_of_week') return dayStart - ((now.getDay() + 6) % 7) * DAY;
  if (word === 'start_of_month') return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  if (word === 'start_of_year') return new Date(now.getFullYear(), 0, 1).getTime();
  if (word === 'end_of_month') return new Date(now.getFullYear(), now.getMonth() + 1, 0).getTime();
  if (word === 'end_of_year') return new Date(now.getFullYear(), 11, 31).getTime();
  const dur = parseDurationMs(value);
  return dur === null ? null : nowMs + dur;
}

const asList = (v) => (v === undefined || v === null ? null : (Array.isArray(v) ? v : [v]));
const isBoolLike = (v) => typeof v === 'boolean' || (typeof v === 'string' && /^(true|false)$/i.test(v.trim()));
const toBool = (v) => (typeof v === 'boolean' ? v : String(v).trim().toLowerCase() === 'true');
function numOrNull(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (typeof v === 'boolean') return null;
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return null;
}

function eqValues(a, b) {
  if (isBoolLike(a) && isBoolLike(b)) return toBool(a) === toBool(b);
  const na = numOrNull(a), nb = numOrNull(b);
  if (na !== null && nb !== null) return Math.abs(na - nb) < 1e-9;
  const da = parseDateMs(a), db = parseDateMs(b);
  if (da !== null && db !== null) return da === db;
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

function weekdayOf(value) {
  if (typeof value === 'number' && value >= 0 && value <= 6) return WEEKDAYS[value];
  const s = String(value).trim().toLowerCase();
  // An empty value has no prefix to match: without this, '' startsWith-prefixes every
  // weekday and silently became "monday".
  if (!s) return null;
  return WEEKDAYS.find((w) => w.startsWith(s.slice(0, 3))) || null;
}

function monthOf(value) {
  if (typeof value === 'number' && value >= 1 && value <= 12) return value;
  const s = String(value).trim().toLowerCase();
  if (!s) return null;
  if (/^\d{1,2}$/.test(s)) { const n = Number(s); return n >= 1 && n <= 12 ? n : null; }
  const i = MONTHS.findIndex((m) => m.startsWith(s.slice(0, 3)));
  return i >= 0 ? i + 1 : null;
}

function valuesFor(cond, ctx) {
  const prop = cond.property;
  if (!prop) return null;
  if (prop.startsWith('file.')) {
    if (!FILE_PROPS.has(prop)) return null;
    const st = ctx.stat || {};
    switch (prop) {
      // Date pseudo-properties are wrapped as Date objects: parseDateMs rejects
      // bare numbers (they are values in their own right), so handing it an epoch
      // millisecond count silently made every file.mtime rule false.
      case 'file.mtime': return st.mtime != null ? [new Date(st.mtime)] : null;
      case 'file.ctime': return st.ctime != null ? [new Date(st.ctime)] : null;
      case 'file.age': return st.mtime != null ? [(ctx.now - st.mtime) / 86400000] : null;
      case 'file.size': return st.size != null ? [st.size] : null;
      case 'file.name': return [ctx.basename];
      case 'file.folder': return [ctx.folder];
      case 'file.path': return [ctx.path];
      case 'file.ext': return ['md'];
      default: return null;
    }
  }
  const fm = ctx.frontmatter || {};
  if (!Object.prototype.hasOwnProperty.call(fm, prop)) return null;
  return asList(fm[prop]);
}

function checkCondition(cond, ctx) {
  if (!cond || typeof cond !== 'object') return [false, 'empty condition'];

  if (cond.tag !== undefined) {
    const want = String(cond.tag).trim();
    if (!want) return [false, 'empty tag'];
    // "Use regular expressions to check for tags" (upstream semantics): the tag value is a
    // regex tested against each of the note's tags, '#' included, unanchored.
    if (ctx.tagRegex) {
      try { const re = new RegExp(String(cond.tag)); return [ctx.tags.some((t) => re.test(t)), '']; }
      catch (e) { return [false, 'bad tag regex: ' + e.message]; }
    }
    const tagged = want.startsWith('#') ? want : '#' + want;
    return [ctx.tags.includes(tagged), ''];
  }
  if (cond.pattern !== undefined) {
    try { return [new RegExp(cond.pattern).test(ctx.basename), '']; }
    catch (e) { return [false, 'bad pattern: ' + e.message]; }
  }

  const op = cond.op || 'equals';
  const vals = valuesFor(cond, ctx);
  const name = cond.property;
  if (vals === null) return [op === 'missing', 'no such property: ' + name];
  if (!vals.length && (op === 'exists' || op === 'not_empty')) return [false, name + ' is empty'];

  const want = cond.value;
  if (op === 'exists') return [true, ''];
  // The property is here, so it is not missing. (Without this, `missing` fell through
  // to the operator loop and reported "unknown op missing".)
  if (op === 'missing') return [false, ''];
  if (op === 'empty' || op === 'not_empty') {
    const isEmpty = !vals.length || vals.every((v) => v === '' || v === null || v === undefined);
    return op === 'empty' ? [isEmpty, ''] : [!isEmpty, ''];
  }
  if (op === 'in' || op === 'not_in') {
    const allowed = Array.isArray(want) ? want : [want];
    const hit = vals.some((v) => allowed.some((a) => eqValues(v, a)));
    return op === 'in' ? [hit, ''] : [!hit, ''];
  }
  if (op === 'between') {
    const [lo, hi] = Array.isArray(want) ? want : [null, null];
    const loMs = parseWhenMs(lo, ctx.now), hiMs = parseWhenMs(hi, ctx.now);
    return [vals.some((v) => {
      const ms = parseDateMs(v);
      if (ms !== null && loMs !== null && hiMs !== null) return ms >= loMs && ms <= hiMs;
      const n = numOrNull(v), l = numOrNull(lo), h = numOrNull(hi);
      return n !== null && l !== null && h !== null && n >= l && n <= h;
    }), ''];
  }
  if (DURATION_OPS.has(op)) {
    const dur = parseDurationMs(want);
    if (dur === null) return [false, op + ' needs a duration'];
    const threshold = ctx.now - Math.abs(dur);
    // file.age is a duration in days, not an instant: compare days to days.
    // Gated to file.age so a bare frontmatter number keeps its old (false) answer
    // instead of being silently reinterpreted as days.
    const ageDays = name === 'file.age' ? Math.abs(dur) / 86400000 : null;
    return [vals.some((v) => {
      const ms = parseDateMs(v);
      if (ms !== null) return op === 'older_than' ? ms <= threshold : ms >= threshold;
      if (ageDays !== null) {
        const n = numOrNull(v);
        if (n === null) return false;
        return op === 'older_than' ? n >= ageDays : n <= ageDays;
      }
      return false;
    }), ''];
  }
  if (op === 'weekday' || op === 'month') {
    const wanted = (Array.isArray(want) ? want : [want])
      .map(op === 'weekday' ? weekdayOf : monthOf).filter((x) => x !== null);
    if (!wanted.length) return [false, op + ' needs a valid value'];
    return [vals.some((v) => {
      const ms = parseDateMs(v);
      if (ms === null) return false;
      const d = new Date(ms);
      return op === 'weekday' ? wanted.includes(WEEKDAYS[(d.getDay() + 6) % 7]) : wanted.includes(d.getMonth() + 1);
    }), ''];
  }
  if (op === 'before' || op === 'after' || op === 'on') {
    const target = parseWhenMs(want, ctx.now);
    if (target === null) return [false, op + ' needs a date'];
    return [vals.some((v) => {
      const ms = parseDateMs(v);
      if (ms === null) return false;
      if (op === 'on') {
        const a = new Date(ms), b = new Date(target);
        return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
      }
      return op === 'before' ? ms < target : ms > target;
    }), ''];
  }

  for (const v of vals) {
    let ok = false;
    if (op === 'equals') ok = eqValues(v, want);
    else if (op === 'not_equals') ok = !eqValues(v, want);
    else if (op === 'contains') ok = String(v).toLowerCase().includes(String(want).toLowerCase());
    else if (op === 'not_contains') ok = !String(v).toLowerCase().includes(String(want).toLowerCase());
    else if (op === 'starts_with') ok = String(v).toLowerCase().startsWith(String(want).toLowerCase());
    else if (op === 'ends_with') ok = String(v).toLowerCase().endsWith(String(want).toLowerCase());
    else if (op === 'regex') {
      try { ok = new RegExp(String(want), 'i').test(String(v)); } catch (e) { return [false, 'bad regex']; }
    } else if (ORDERING_OPS.has(op)) {
      const vm = parseDateMs(v), wm = parseWhenMs(want, ctx.now);
      if (vm !== null && wm !== null) {
        ok = op === 'gt' ? vm > wm : op === 'gte' ? vm >= wm : op === 'lt' ? vm < wm : vm <= wm;
      } else {
        const vn = numOrNull(v), wn = numOrNull(want);
        if (vn === null || wn === null) return [false, 'not comparable'];
        ok = op === 'gt' ? vn > wn : op === 'gte' ? vn >= wn : op === 'lt' ? vn < wn : vn <= wn;
      }
    } else return [false, 'unknown op ' + op];
    if (ok) return [true, ''];
  }
  return [false, `${name} fails ${op}`];
}

/**
 * One rule can hold several conditions. `when` is the pill-list shape
 * ({kind, ...}); the older shapes are read into it so v1.2.0 rule arrays and the
 * flat `property` form keep behaving exactly as before.
 */
function whenOf(cond) {
  if (!cond || typeof cond !== 'object') return null;
  if (cond.kind === 'tag') return { tag: cond.value };
  if (cond.kind === 'pattern') return { pattern: cond.value };
  if (cond.kind === 'prop' || cond.property) {
    return { property: cond.property, op: cond.op || 'equals', value: cond.value };
  }
  if (cond.tag !== undefined) return { tag: cond.tag };
  if (cond.pattern !== undefined) return { pattern: cond.pattern };
  return null;
}

function ruleConditions(rule) {
  if (Array.isArray(rule.when) && rule.when.length) {
    return rule.when.map(whenOf).filter(Boolean);
  }
  if (Array.isArray(rule.conditions) && rule.conditions.length) {
    return rule.conditions.map(whenOf).filter(Boolean);
  }
  if (rule.property) {
    return [{ property: rule.property, op: rule.op || 'equals', value: rule.value }];
  }
  if (rule.pattern) return [{ pattern: rule.pattern }];
  if (rule.tag) return [{ tag: rule.tag }];
  return [];
}

/**
 * The pill form of one condition ({kind, …}). Legacy and pill shapes carry the same
 * data; this is the single mapper between them, in both directions:
 * whenOf goes pill → flat (what the matcher reads), toPill goes flat → pill (what the
 * editors and the rule sentence read). Null for anything unrecognisable, so callers
 * can drop junk instead of rendering "undefined".
 */
function toPill(cond) {
  if (!cond || typeof cond !== 'object') return null;
  // Already pill-shaped: keep every field. A field this plugin does not know about
  // (hand-added to data.json, or from a newer copy) then survives an edit and a save
  // instead of being silently dropped.
  if (cond.kind === 'tag' || cond.kind === 'pattern') return { ...cond, kind: cond.kind, value: cond.value };
  if (cond.kind === 'prop') {
    return { ...cond, kind: 'prop', property: cond.property, op: cond.op || 'equals', value: cond.value };
  }
  if (cond.kind) return { ...cond };    // unknown kind: shown as-is, never lost
  // Legacy shapes: build the pill. Their keys are replaced by kind/value, not carried.
  if (cond.tag !== undefined) return { kind: 'tag', value: cond.tag };
  if (cond.pattern !== undefined) return { kind: 'pattern', value: cond.pattern };
  if (cond.property) return { kind: 'prop', property: cond.property, op: cond.op || 'equals', value: cond.value };
  return null;
}

/** A rule's conditions as pills, whatever shape (when / conditions / flat) it was stored in. */
function condsOf(rule) {
  // A list that is already stored as pills is mapped directly, so a field this build
  // does not know about is not flattened away by the matcher's shape first.
  if (Array.isArray(rule.when) && rule.when.length) return rule.when.map(toPill).filter(Boolean);
  if (Array.isArray(rule.conditions) && rule.conditions.length) return rule.conditions.map(toPill).filter(Boolean);
  return ruleConditions(rule).map(toPill).filter(Boolean);
}

/** A rule's blockers as pills. */
function blockersOf(rule) {
  return (rule.block || []).map(toPill).filter(Boolean);
}

/**
 * Every field the rule sheet owns. Saving a rule replaces exactly these and leaves
 * anything else on the object alone.
 */
const RULE_FIELDS = ['folder', 'when', 'block', 'match', 'tag', 'pattern', 'property',
  'op', 'value', 'conditions', 'settle'];

/** Does a rule match? Blockers veto; then conditions combine with all/any. */
function ruleMatches(rule, ctx) {
  if (!rule || rule.enabled === false) return false;

  for (const b of rule.block || []) {
    const cond = whenOf(b);
    if (cond && checkCondition(cond, ctx)[0]) return false;
  }

  const conds = ruleConditions(rule);
  if (!conds.length) return false;
  const results = conds.map((c) => checkCondition(c, ctx)[0]);
  return String(rule.match || 'all').toLowerCase() === 'any'
    ? results.some(Boolean) : results.every(Boolean);
}

/**
 * Collapse back to the flat, one-trigger shape whenever a rule carries exactly
 * one condition and no blockers, so old copies and upstream's parser still read
 * it. The list shape is written only when a rule actually needs it.
 */
function applyRuleShape(rule) {
  const when = rule.when;
  if (!Array.isArray(when) || when.length !== 1) return;
  if ((rule.block || []).length) return;
  if (String(rule.match || 'all').toLowerCase() === 'any') return;

  const c = toPill(when[0]);
  // Only the three known kinds can be written flat. An unknown shape is left as it is
  // rather than being emptied (the rule would stop matching).
  if (!c || (c.kind !== 'tag' && c.kind !== 'pattern' && c.kind !== 'prop')) return;
  delete rule.when; delete rule.match; delete rule.block;
  delete rule.tag; delete rule.pattern; delete rule.property;
  delete rule.op; delete rule.value; delete rule.conditions;

  if (c.kind === 'tag') rule.tag = c.value;
  else if (c.kind === 'pattern') rule.pattern = c.value;
  else {
    rule.property = c.property;
    rule.op = c.op || 'equals';
    rule.value = c.value;
  }
}

function firstMatch(rules, ctx) {
  for (const r of rules || []) if (ruleMatches(r, ctx)) return r;
  return null;
}

/* ------------------------------------------------------------------ */
/* Vault paths                                                        */
/* ------------------------------------------------------------------ */

/**
 * A folder as the user typed it, read as a vault path: no leading or trailing
 * slashes. This is the ONLY place that normalization happens — a rule folder, an
 * excluded folder and a destination all go through it, so "Archive", "/Archive"
 * and "Archive/" are one folder everywhere (matching, exclusion, creation, move).
 */
function trimSlashes(folder) {
  return String(folder === undefined || folder === null ? '' : folder).replace(/^\/+|\/+$/g, '');
}

/** The full path a note lands on: folder + name, or just the name at the vault root. */
function destinationOf(folder, name) {
  const dir = trimSlashes(folder);
  return dir ? dir + '/' + name : name;
}

/**
 * Every tag on a note, each as "#…". Obsidian's getAllTags already merges inline and
 * frontmatter tags; the cache's own keys are the fallback when it refuses a cache.
 * This is the only reader of tags — the rule engine and the settings suggestion list
 * cannot disagree about what tags a note has.
 */
function tagsOf(cache) {
  if (!cache) return [];
  try { return obsidian.getAllTags(cache) || []; }
  catch (e) { return Object.keys(cache.tags || {}); }
}

/* ------------------------------------------------------------------ */
/* Plugin                                                             */
/* ------------------------------------------------------------------ */

const DEFAULTS = {
  trigger_auto_manual: 'Automatic',
  use_regex_to_check_for_tags: false,
  statusBar_trigger_indicator: true,
  folder_tag_pattern: [],
  use_regex_to_check_for_excluded_folder: false,
  excluded_folder: [],
  settle_ms: 2000,
};

class AutoNoteMoverPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.pending = new Map();
    this.addSettingTab(new AnmSettingTab(this.app, this));

    this.statusEl = null;
    if (this.settings.statusBar_trigger_indicator) {
      this.statusEl = this.addStatusBarItem();
      this.renderStatus();
    }

    const auto = () => String(this.settings.trigger_auto_manual) !== 'Manual';
    // Which event fired (create / change / rename) never changed the outcome: the note is
    // re-decided when the timer fires, from whatever its metadata says then.
    const onEvent = (file) => {
      if (!auto()) return;
      this.schedule(file);
    };

    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(this.app.vault.on('create', onEvent));
      this.registerEvent(this.app.metadataCache.on('changed', onEvent));
      this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
        if (!auto()) return;
        // Original guard: a rename that keeps the filename is a MOVE, not a rename.
        if (oldPath.split('/').pop() === file.name) return;
        this.schedule(file);
      }));
    });

    this.addCommand({ id: 'move-the-note', name: 'Move the note', checkCallback: (checking) => {
      const f = this.app.workspace.getActiveFile();
      if (!f) return false;
      if (!checking) this.moveNow(f, true);
      return true;
    } });
    this.addCommand({ id: 'preview-moves', name: 'Preview moves (whole vault)', callback: () => this.preview() });
    this.addCommand({ id: 'toggle-auto-manual', name: 'Toggle automatic filing', callback: async () => {
      this.settings.trigger_auto_manual = String(this.settings.trigger_auto_manual) === 'Automatic' ? 'Manual' : 'Automatic';
      await this.saveSettings();
      this.renderStatus();
      new Notice(`[Auto Note Mover+] Trigger is ${this.settings.trigger_auto_manual}.`);
    } });
  }

  onunload() {
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }

  renderStatus() {
    if (!this.statusEl) return;
    this.statusEl.setText(String(this.settings.trigger_auto_manual) === 'Automatic' ? '[A]' : '[M]');
  }

  async loadSettings() {
    const data = (await this.loadData()) || {};
    this.settings = Object.assign({}, DEFAULTS, data);
    if (!Array.isArray(this.settings.folder_tag_pattern)) this.settings.folder_tag_pattern = [];
    if (!Array.isArray(this.settings.excluded_folder)) this.settings.excluded_folder = [];
  }

  async saveSettings() { await this.saveData(this.settings); }

  /** Quiet-period debounce; a rule's own `settle` wins over the global value. */
  schedule(file) {
    if (!(file instanceof TFile) || file.extension !== 'md') return;
    const prior = this.pending.get(file.path);
    if (prior) clearTimeout(prior.timer);

    const ctx = this.context(file);
    const rule = ctx ? firstMatch(this.settings.folder_tag_pattern, ctx) : null;
    const raw = rule && rule.settle !== undefined && rule.settle !== '' ? rule.settle : this.settings.settle_ms;
    const wait = settleWaitMs(raw);

    const timer = setTimeout(() => {
      this.pending.delete(file.path);
      const fresh = this.app.vault.getAbstractFileByPath(file.path);
      if (fresh instanceof TFile) this.moveNow(fresh, true);
    }, wait);

    this.pending.set(file.path, { timer });
  }

  context(file) {
    const cache = this.app.metadataCache.getFileCache(file);
    if (!cache) return null;
    return {
      frontmatter: cache.frontmatter || {},
      tags: tagsOf(cache),
      tagRegex: !!this.settings.use_regex_to_check_for_tags, // read by checkCondition's tag branch
      basename: file.basename,
      folder: file.parent && file.parent.path !== '/' ? file.parent.path : '',
      path: file.path,
      now: Date.now(),
      stat: { mtime: file.stat && file.stat.mtime, ctime: file.stat && file.stat.ctime, size: file.stat && file.stat.size },
    };
  }

  isExcluded(ctx) {
    const useRegex = !!this.settings.use_regex_to_check_for_excluded_folder;
    for (const entry of this.settings.excluded_folder || []) {
      const folder = typeof entry === 'string' ? entry : entry && entry.folder;
      if (!folder) continue;
      if (useRegex) {
        try { if (new RegExp(folder).test(ctx.folder)) return true; } catch (e) { /* ignore */ }
      } else if (ctx.folder === trimSlashes(folder)) {
        return true;
      }
    }
    const fm = ctx.frontmatter || {};
    // Both keys exempt a note (README documents AutoNoteMover and note-mover).
    const disabled = [fm.AutoNoteMover, fm['note-mover']].some(
      (v) => typeof v === 'string' && /^disable/i.test(v.trim()));
    return disabled;
  }

  decide(file) {
    const ctx = this.context(file);
    if (!ctx) return { reason: 'no metadata yet' };
    if (this.isExcluded(ctx)) return { reason: 'excluded folder or AutoNoteMover: disable' };

    const rule = firstMatch(this.settings.folder_tag_pattern, ctx);
    if (!rule) return { reason: 'no rule matched' };

    const toDir = trimSlashes(rule.folder);
    if (toDir === ctx.folder) return { reason: 'already in place' };
    const dest = destinationOf(toDir, file.name);
    if (this.app.vault.getAbstractFileByPath(dest)) return { reason: `name collision in ${toDir || 'root'}` };

    return {
      row: {
        note: file.path, from: ctx.folder || '(root)', to: toDir || '(root)',
        toDir, dest, rule: this.ruleLabel(rule),
      },
    };
  }

  ruleLabel(rule) {
    const conds = condsOf(rule);
    if (!conds.length) return '(no trigger)';
    const joiner = String(rule.match || 'all').toLowerCase() === 'any' ? ' OR ' : ' AND ';
    let text = conds.map(describeCond).join(joiner);
    const blockers = blockersOf(rule);
    if (blockers.length) text += ' · unless ' + blockers.map(describeCond).join(' OR ');
    return text;
  }

  async moveNow(file, notify) {
    const decision = this.decide(file);
    if (!decision.row) {
      if (notify && /collision|no metadata/.test(decision.reason || '')) {
        new Notice(`[Auto Note Mover+] ${file.name}: ${decision.reason}`);
      }
      return null;
    }
    const row = decision.row;
    try {
      // The row carries where the note goes (`toDir`, `dest`); nothing here re-derives
      // a path from the display string, so the preview and the move cannot disagree.
      if (row.toDir && !this.app.vault.getAbstractFileByPath(row.toDir)) await this.app.vault.createFolder(row.toDir);
      await this.app.fileManager.renameFile(file, normalizePath(row.dest));
      if (notify) new Notice(`[Auto Note Mover+] ${file.name} → ${row.to}`);
      return row;
    } catch (e) {
      if (notify) new Notice(`[Auto Note Mover+] could not move ${file.name}: ${e.message}`);
      return null;
    }
  }

  /** How many notes in the vault a rule would claim right now. */
  countMatches(rule) {
    let n = 0;
    for (const file of this.app.vault.getMarkdownFiles()) {
      const ctx = this.context(file);
      if (ctx && ruleMatches(rule, ctx)) n++;
    }
    return n;
  }

  plan() {
    const rows = [], skipped = {};
    for (const file of this.app.vault.getMarkdownFiles()) {
      const d = this.decide(file);
      if (d.row) rows.push(d.row);
      else if (d.reason) skipped[d.reason] = (skipped[d.reason] || 0) + 1;
    }
    return { rows, skipped };
  }

  preview() {
    const { rows, skipped } = this.plan();
    new PreviewModal(this.app, rows, skipped, async (chosen) => {
      let moved = 0;
      for (const row of chosen) {
        const fresh = this.app.vault.getAbstractFileByPath(row.note);
        if (fresh instanceof TFile && await this.moveNow(fresh, false)) moved++;
      }
      new Notice(`[Auto Note Mover+] moved ${moved} of ${chosen.length}`);
    }).open();
  }
}

function describeCond(c) {
  if (!c) return '';
  if (c.kind === 'tag') return `tag ${c.value}`;
  if (c.kind === 'pattern') return `name ~ /${c.value}/`;
  return `${c.property} ${c.op || 'equals'} ${JSON.stringify(c.value)}`;
}

/* ------------------------------------------------------------------ */
/* Preview modal                                                      */
/* ------------------------------------------------------------------ */

class PreviewModal extends Modal {
  constructor(app, rows, skipped, onConfirm) {
    super(app);
    this.rows = rows; this.skipped = skipped; this.onConfirm = onConfirm;
    this.selected = new Set(rows.map((r) => r.note));
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: `Preview moves (${this.rows.length})` });
    const skippedText = Object.entries(this.skipped || {}).map(([k, v]) => `${v}× ${k}`).join(' · ');
    if (skippedText) {
      const s = contentEl.createDiv({ cls: 'anm-skipped' });
      s.createEl('strong', { text: 'Skipped: ' });
      s.createSpan({ text: skippedText });
    }
    contentEl.createEl('p', { text: 'Untick anything that should stay put, then confirm.', cls: 'anm-hint' });
    const list = contentEl.createDiv({ cls: 'anm-list' });
    for (const row of this.rows) {
      const line = list.createDiv({ cls: 'anm-row' });
      const cb = line.createEl('input', { type: 'checkbox' });
      cb.checked = true;
      cb.onchange = () => { cb.checked ? this.selected.add(row.note) : this.selected.delete(row.note); };
      line.createSpan({ text: `${row.note} → ${row.to}` });
      line.createEl('em', { text: `  [${row.rule}]` });
    }
    const bar = contentEl.createDiv({ cls: 'anm-actions' });
    const go = bar.createEl('button', { text: 'Move selected' });
    go.addClass('mod-cta');
    go.onclick = async () => {
      const chosen = this.rows.filter((r) => this.selected.has(r.note));
      this.close();
      await this.onConfirm(chosen);
    };
    bar.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
  }

  onClose() { closeSuggest(); this.contentEl.empty(); }
}

/* ------------------------------------------------------------------ */
/* Input suggestions (folder / tag) — dependency-free                 */
/* ------------------------------------------------------------------ */

/** The one suggestion list on screen, across every input and window. */
let activeSuggest = null;

/**
 * Attaches an Obsidian-styled suggestion list to a text input. Upstream Auto
 * Note Mover depends on @popperjs/core for this; here the list is positioned
 * from the input's rect and reuses Obsidian's own classes so it looks native.
 *
 * Layering rules (each one fixed a field bug):
 * - The list lives in the input's OWN document. Settings can open in a popout
 *   window (`settingsPopoutWindow`); a list on the main window's body rendered
 *   behind the settings window, out of reach.
 * - Inside a modal it mounts in that modal's container, so it paints above the
 *   modal it serves and is removed with it.
 * - It exists only while open: nothing is pre-created, nothing leaks per render.
 * - At most one is open at a time.
 * - It opens on a click or typing, never on focus — Obsidian focuses the first
 *   input of a new dialog, which popped the list open over the dialog.
 * - A pick happens on `click`, not `mousedown`: hiding the list on mousedown let
 *   the click land on whatever was underneath and press that button too.
 */
function attachSuggest(inputEl, source, onPick, app) {
  if (!inputEl) return null;

  let wrap = null;        // the list; exists only while open
  let items = [];
  let selected = 0;
  let observer = null;
  let keyWin = null;      // window holding our capture-phase key listener
  let scope = null;       // Obsidian key scope pushed while open

  const doc = () => inputEl.ownerDocument || document;
  const win = () => doc().defaultView || window;

  const close = () => {
    if (scope) { try { app.keymap.popScope(scope); } catch (e) { /* already gone */ } scope = null; }
    if (keyWin) { keyWin.removeEventListener('keydown', onKey, true); keyWin = null; }
    if (observer) { observer.disconnect(); observer = null; }
    if (wrap) { wrap.remove(); wrap = null; }
    items = [];
    if (activeSuggest === handle) activeSuggest = null;
  };

  const place = () => {
    if (!wrap) return;
    const r = inputEl.getBoundingClientRect();
    wrap.style.left = r.left + 'px';
    wrap.style.top = r.bottom + 2 + 'px';
    wrap.style.width = r.width + 'px';
    // A transformed ancestor (a modal mid-animation) re-bases `position: fixed`;
    // measure where the list actually landed and correct by the difference.
    const got = wrap.getBoundingClientRect();
    const dx = got.left - r.left;
    const dy = got.top - (r.bottom + 2);
    if (Math.abs(dx) > 1) wrap.style.left = r.left - dx + 'px';
    if (Math.abs(dy) > 1) wrap.style.top = r.bottom + 2 - dy + 'px';
  };

  const highlight = (i) => {
    if (!wrap) return;
    const els = wrap.querySelectorAll('.suggestion-item');
    selected = Math.max(0, Math.min(i, els.length - 1));
    els.forEach((el, n) => el.classList.toggle('is-selected', n === selected));
    if (els[selected] && els[selected].scrollIntoView) els[selected].scrollIntoView({ block: 'nearest' });
  };

  const pick = (value) => {
    close();
    inputEl.value = value;
    const Ev = win().Event || Event;
    inputEl.dispatchEvent(new Ev('input', { bubbles: true }));
    onPick(value);
  };

  // While the list is open it owns Escape / arrows / Enter. Obsidian's dialog
  // handles Escape in its key scope before the field sees the event, so a
  // field-level listener let one Escape close the list AND the dialog. The list
  // pushes its own scope on top (what Obsidian's built-in suggesters do), with
  // a capture-phase window listener as the fallback when no app is given.
  function onKey(ev) {
    if (!wrap || doc().activeElement !== inputEl) return;
    const stop = () => { ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation(); };
    if (ev.key === 'Escape') { stop(); close(); }
    else if (ev.key === 'ArrowDown') { stop(); highlight(selected + 1); }
    else if (ev.key === 'ArrowUp') { stop(); highlight(selected - 1); }
    else if (ev.key === 'Enter' && items[selected] !== undefined) { stop(); pick(items[selected]); }
  }

  const open = () => {
    if (!inputEl.isConnected) return close();
    const q = inputEl.value.trim().toLowerCase();
    items = source()
      .filter((v) => !q || v.toLowerCase().includes(q))
      .slice(0, 50);
    if (!items.length) return close();

    if (activeSuggest && activeSuggest !== handle) activeSuggest.close();
    activeSuggest = handle;

    const d = doc();
    if (!wrap) {
      wrap = d.createElement('div');
      wrap.className = 'suggestion-container anm-suggest';
      wrap.style.position = 'fixed';
      wrap.style.zIndex = 'var(--layer-menu, 65)';
      // Keep the input focused while the pointer is on the list.
      wrap.addEventListener('mousedown', (ev) => ev.preventDefault());
      const host = (inputEl.closest && inputEl.closest('.modal-container')) || d.body;
      host.appendChild(wrap);
      // Close when the input leaves the page (a dialog re-render empties it,
      // and a removed element never fires blur).
      const MO = win().MutationObserver || MutationObserver;
      observer = new MO(() => { if (!inputEl.isConnected) close(); });
      observer.observe(d.body, { childList: true, subtree: true });
      keyWin = win();
      keyWin.addEventListener('keydown', onKey, true);
      if (app && app.keymap && obsidian.Scope) {
        scope = new obsidian.Scope(app.keymap.scope || app.scope);
        const own = (fn) => () => { fn(); return false; };
        scope.register([], 'Escape', own(() => close()));
        scope.register([], 'ArrowDown', own(() => highlight(selected + 1)));
        scope.register([], 'ArrowUp', own(() => highlight(selected - 1)));
        scope.register([], 'Enter', own(() => { if (items[selected] !== undefined) pick(items[selected]); }));
        app.keymap.pushScope(scope);
      }
    }
    wrap.textContent = '';
    const list = d.createElement('div');
    list.className = 'suggestion';
    wrap.appendChild(list);
    items.forEach((value, i) => {
      const el = d.createElement('div');
      el.className = 'suggestion-item';
      el.textContent = value;
      el.addEventListener('mousemove', () => highlight(i));
      el.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        pick(value);
      });
      list.appendChild(el);
    });
    place();
    highlight(0);
  };

  const handle = { close, open, isOpen: () => !!wrap, el: () => wrap };

  inputEl.addEventListener('input', open);
  inputEl.addEventListener('click', open);
  inputEl.addEventListener('blur', () => setTimeout(() => {
    if (doc().activeElement !== inputEl) close();
  }, 150));
  inputEl.addEventListener('keydown', (ev) => {
    if (!wrap && ev.key === 'ArrowDown') { open(); ev.preventDefault(); }
  });
  return handle;
}

/** The element that actually scrolls `el` (itself or the nearest scrolling ancestor). */
function scrollHost(el) {
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const view = (n.ownerDocument && n.ownerDocument.defaultView) || window;
    const oy = view.getComputedStyle ? view.getComputedStyle(n).overflowY : '';
    if (oy === 'auto' || oy === 'scroll') return n;
  }
  return null;
}

/**
 * Re-draws `el` via `draw()` without moving the reader. Settings and dialogs are
 * redrawn wholesale after every change; emptying them clamps the scroll offset to
 * 0, which read as "jumps to the top whenever I change something".
 */
function keepScroll(el, draw) {
  const host = scrollHost(el);
  const top = host ? host.scrollTop : 0;
  draw();
  if (!host || !top) return;
  host.scrollTop = top;
  const view = (host.ownerDocument && host.ownerDocument.defaultView) || window;
  // Late layout (fonts, icons) can re-clamp it once more; restore after the next frame.
  if (view.requestAnimationFrame) view.requestAnimationFrame(() => { if (host.isConnected) host.scrollTop = top; });
}

/** Closes any open suggestion list (used before a dialog re-renders or closes). */
function closeSuggest() {
  if (activeSuggest) activeSuggest.close();
}

const vaultFolders = (app) => () =>
  app.vault.getAllLoadedFiles()
    .filter((f) => f.children)            // TFolder
    .map((f) => f.path)
    .filter((p) => p && p !== '/');

const vaultTags = (app) => () => {
  const set = new Set();
  for (const file of app.vault.getMarkdownFiles()) {
    for (const t of tagsOf(app.metadataCache.getFileCache(file))) set.add(t);
  }
  return [...set].sort();
};

function arrayMove(array, fromIndex, toIndex) {
  const len = array.length;
  if (len < 2) return;
  const from = ((fromIndex % len) + len) % len;
  const to = Math.max(0, Math.min(toIndex, len - 1)); // clamp: up-on-first / down-on-last are no-ops
  array.splice(to, 0, array.splice(from, 1)[0]);
}

/* ------------------------------------------------------------------ */
/* Settings — upstream layout, extended                              */
/* ------------------------------------------------------------------ */

class AnmSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }

  hide() {
    closeSuggest();
    if (super.hide) super.hide();
  }

  display() {
    const { containerEl } = this;
    closeSuggest();
    keepScroll(containerEl, () => {
      containerEl.empty();
      containerEl.addClass('anm-settings');
      this.add_auto_note_mover_setting();
    });
  }

  add_auto_note_mover_setting() {
    const s = this.plugin.settings;
    this.containerEl.createEl('h2', { text: 'Auto Note Mover Plus' });

    // Same framing sentence as upstream, with the fork's extra trigger source named.
    new Setting(this.containerEl).setDesc(
      'Auto Note Mover Plus will automatically move the active notes to their respective folders according to the rules.',
    );

    /* ---- Trigger (upstream wording) ---- */
    const descEl = document.createDocumentFragment();
    const triggerDesc = document.createDocumentFragment();
    triggerDesc.append(
      'Choose how the trigger will be activated.', descEl.createEl('br'),
      descEl.createEl('strong', { text: 'Automatic ' }),
      'is triggered when you create, edit, or rename a note, and moves the note if it matches the rules.',
      descEl.createEl('br'), 'You can also activate the trigger with a command.',
      descEl.createEl('br'), descEl.createEl('strong', { text: 'Manual ' }),
      'will not automatically move notes.', descEl.createEl('br'), 'You can trigger by command.',
    );
    new Setting(this.containerEl).setName('Trigger').setDesc(triggerDesc)
      .addDropdown((dropDown) => dropDown
        .addOption('Automatic', 'Automatic')
        .addOption('Manual', 'Manual')
        .setValue(String(s.trigger_auto_manual))
        .onChange(async (value) => {
          s.trigger_auto_manual = value;
          await this.plugin.saveSettings();
          this.plugin.renderStatus();
          this.display();
        }));

    /* ---- Added: settle delay ---- */
    const settleDesc = document.createDocumentFragment();
    settleDesc.append(
      'Choose how long a note must stay unchanged before it is moved, in milliseconds.',
      descEl.createEl('br'),
      'A note is moved only after it has been quiet for this long, so a half-typed tag does not send it away.',
      descEl.createEl('br'),
      descEl.createEl('strong', { text: '2000 ' }), 'is two seconds and suits most folders.',
      descEl.createEl('br'),
      'A single rule can set its own delay with ', descEl.createEl('strong', { text: 'Condition…' }), '.',
    );
    new Setting(this.containerEl).setName('Settle delay').setDesc(settleDesc)
      .addText((text) => text
        .setPlaceholder('2000')
        .setValue(String(s.settle_ms))
        .onChange(async (value) => {
          const n = Number(value);
          if (!Number.isNaN(n) && n >= 0) {
            s.settle_ms = n;
            await this.plugin.saveSettings();
          }
        }));

    /* ---- Use regex for tags (upstream) ---- */
    const useRegexToCheckForTags = document.createDocumentFragment();
    useRegexToCheckForTags.append(
      'If enabled, tags will be checked with regular expressions.', descEl.createEl('br'),
      'For example, if you want to match the #tag, you would write ',
      descEl.createEl('strong', { text: '^#tag$' }), descEl.createEl('br'),
      'This setting is for a specific purpose, such as specifying nested tags in bulk.',
      descEl.createEl('br'),
      descEl.createEl('strong', { text: 'If you want to use the suggested tags as they are, it is recommended to disable this setting.' }),
    );
    new Setting(this.containerEl).setName('Use regular expressions to check for tags').setDesc(useRegexToCheckForTags)
      .addToggle((toggle) => toggle.setValue(!!s.use_regex_to_check_for_tags).onChange(async (value) => {
        s.use_regex_to_check_for_tags = value;
        await this.plugin.saveSettings();
        this.display();
      }));

    /* ---- Add new rule (upstream wording, plus Preview) ---- */
    const ruleDesc = document.createDocumentFragment();
    ruleDesc.append(
      '1. Set the destination folder.', descEl.createEl('br'),
      '2. Set a tag or title that matches the note you want to move. ',
      descEl.createEl('strong', { text: 'You can set either the tag or the title. ' }),
      descEl.createEl('br'),
      '3. The rules are checked in order from the top. The notes will be moved to the folder with the ',
      descEl.createEl('strong', { text: 'first matching rule.' }), descEl.createEl('br'),
      'Tag: Be sure to add a', descEl.createEl('strong', { text: ' # ' }), 'at the beginning.',
      descEl.createEl('br'), 'Title: Tested by JavaScript regular expressions.',
      descEl.createEl('br'),
      'Condition: For a frontmatter property, a date, or a combination of them — open ',
      descEl.createEl('strong', { text: 'Condition…' }), ' on the rule.',
      descEl.createEl('br'), descEl.createEl('br'), 'Notice:', descEl.createEl('br'),
      '1. Attached files will not be moved, but they will still appear in the note.',
      descEl.createEl('br'),
      '2. Auto Note Mover Plus will not move notes that have "',
      descEl.createEl('strong', { text: 'AutoNoteMover: disable' }), '" in the frontmatter.',
    );
    new Setting(this.containerEl).setName('Add new rule').setDesc(ruleDesc)
      .addButton((button) => button
        .setTooltip('Add new rule').setButtonText('+').setCta()
        .onClick(async () => {
          s.folder_tag_pattern.push({ folder: '', tag: '', pattern: '' });
          await this.plugin.saveSettings();
          this.display();
        }))
      .addButton((button) => button
        .setTooltip('Preview moves').setButtonText('Preview moves')
        .onClick(() => this.plugin.preview()));

    /* ---- Layout switch (classic rows are upstream's) ---- */
    new Setting(this.containerEl)
      .setName('Rule layout')
      .setDesc('Pills read as one sentence and fit a phone; classic rows are the original three inputs.')
      .addDropdown((d) => d
        .addOption('pills', 'Pills')
        .addOption('rows', 'Classic rows')
        .setValue(this.uiMode())
        .onChange(async (value) => {
          s.rule_ui = value;
          await this.plugin.saveSettings();
          this.display();
        }));

    /* ---- One row per rule ---- */
    if (this.uiMode() === 'pills') {
      s.folder_tag_pattern.forEach((rule, index) => this.renderPillRow(rule, index));
    } else
    s.folder_tag_pattern.forEach((rule, index) => {
      const settings = s.folder_tag_pattern;
      const settingTag = settings.map((e) => e.tag);
      const settingPattern = settings.map((e) => e.pattern);
      const checkArr = (arr, val) => arr.some((arrVal) => val === arrVal);

      const row = new Setting(this.containerEl)
        .addSearch((cb) => {
          cb.setPlaceholder('Folder')
            .setValue(rule.folder || '')
            .onChange(async (newFolder) => {
              settings[index].folder = newFolder.trim();
              await this.plugin.saveSettings();
            });
          attachSuggest(cb.inputEl, vaultFolders(this.app), (picked) => {
            settings[index].folder = picked;
            this.plugin.saveSettings();
          }, this.app);
        })
        .addSearch((cb) => {
          cb.setPlaceholder('Tag')
            .setValue(rule.tag || '')
            .onChange(async (newTag) => {
              if (settings[index].pattern) {
                this.display();
                return new Notice('You can set either the tag or the title.');
              }
              if (this.hasCondition(settings[index])) {
                this.display();
                return new Notice('You can set either the tag, the title, or a condition.');
              }
              if (newTag && checkArr(settingTag, newTag)) {
                new Notice('This tag is already used.');
                return;
              }
              settings[index].tag = s.use_regex_to_check_for_tags ? newTag : newTag.trim();
              await this.plugin.saveSettings();
            });
          attachSuggest(cb.inputEl, vaultTags(this.app), (picked) => {
            settings[index].tag = s.use_regex_to_check_for_tags ? picked : picked.trim();
            this.plugin.saveSettings();
          }, this.app);
        })
        .addSearch((cb) => {
          cb.setPlaceholder('Title by regex')
            .setValue(rule.pattern || '')
            .onChange(async (newPattern) => {
              if (settings[index].tag) {
                this.display();
                return new Notice('You can set either the tag or the title.');
              }
              if (this.hasCondition(settings[index])) {
                this.display();
                return new Notice('You can set either the tag, the title, or a condition.');
              }
              if (newPattern && checkArr(settingPattern, newPattern)) {
                new Notice('This pattern is already used.');
                return;
              }
              settings[index].pattern = newPattern;
              await this.plugin.saveSettings();
            });
        })
        /* Added: the property / advanced editor */
        .addExtraButton((cb) => cb
          .setIcon('sliders-horizontal').setTooltip('Condition…')
          .onClick(() => {
            new ConditionModal(this.app, settings[index], async () => {
              await this.plugin.saveSettings();
              this.display();
            }).open();
          }))
        .addExtraButton((cb) => cb
          .setIcon('chevron-up').setTooltip('Move up')
          .onClick(async () => {
            arrayMove(s.folder_tag_pattern, index, index - 1);
            await this.plugin.saveSettings();
            this.display();
          }))
        .addExtraButton((cb) => cb
          .setIcon('chevron-down').setTooltip('Move down')
          .onClick(async () => {
            arrayMove(s.folder_tag_pattern, index, index + 1);
            await this.plugin.saveSettings();
            this.display();
          }))
        .addExtraButton((cb) => cb
          .setIcon('x').setTooltip('Delete')
          .onClick(async () => {
            s.folder_tag_pattern.splice(index, 1);
            await this.plugin.saveSettings();
            this.display();
          }));

      // Upstream hides the empty label column so a row reads as three inputs.
      // A rule that uses a condition keeps its label, because the condition is
      // worth seeing at a glance.
      if (this.hasCondition(rule) || blockersOf(rule).length) row.setName(this.plugin.ruleLabel(rule));
      else row.infoEl.remove();
    });

    /* ---- Excluded folders (upstream) ---- */
    const useRegexToCheckForExcludedFolder = document.createDocumentFragment();
    useRegexToCheckForExcludedFolder.append('If enabled, excluded folder will be checked with regular expressions.');
    new Setting(this.containerEl).setName('Use regular expressions to check for excluded folder').setDesc(useRegexToCheckForExcludedFolder)
      .addToggle((toggle) => toggle.setValue(!!s.use_regex_to_check_for_excluded_folder).onChange(async (value) => {
        s.use_regex_to_check_for_excluded_folder = value;
        await this.plugin.saveSettings();
        this.display();
      }));

    const excludedFolderDesc = document.createDocumentFragment();
    excludedFolderDesc.append(
      'Notes in the excluded folder will not be moved.', descEl.createEl('br'),
      'This takes precedence over the notes movement rules.',
    );
    new Setting(this.containerEl).setName('Add Excluded Folder').setDesc(excludedFolderDesc)
      .addButton((button) => button
        .setTooltip('Add Excluded Folders').setButtonText('+').setCta()
        .onClick(async () => {
          s.excluded_folder.push({ folder: '' });
          await this.plugin.saveSettings();
          this.display();
        }));

    s.excluded_folder.forEach((entry, index) => {
      const current = typeof entry === 'string' ? entry : (entry && entry.folder) || '';
      const row = new Setting(this.containerEl)
        .addSearch((cb) => {
          cb.setPlaceholder('Folder').setValue(current)
            .onChange(async (newFolder) => {
              s.excluded_folder[index] = { folder: newFolder };
              await this.plugin.saveSettings();
            });
          attachSuggest(cb.inputEl, vaultFolders(this.app), (picked) => {
            s.excluded_folder[index] = { folder: picked };
            this.plugin.saveSettings();
          }, this.app);
        })
        .addExtraButton((cb) => cb.setIcon('chevron-up').setTooltip('Move up').onClick(async () => {
          arrayMove(s.excluded_folder, index, index - 1);
          await this.plugin.saveSettings();
          this.display();
        }))
        .addExtraButton((cb) => cb.setIcon('chevron-down').setTooltip('Move down').onClick(async () => {
          arrayMove(s.excluded_folder, index, index + 1);
          await this.plugin.saveSettings();
          this.display();
        }))
        .addExtraButton((cb) => cb.setIcon('x').setTooltip('Delete').onClick(async () => {
          s.excluded_folder.splice(index, 1);
          await this.plugin.saveSettings();
          this.display();
        }));
      row.infoEl.remove();
    });

    /* ---- Status bar (upstream) ---- */
    const statusBarTriggerIndicatorDesc = document.createDocumentFragment();
    statusBarTriggerIndicatorDesc.append(
      'The status bar will display [A] if the trigger is Automatic, and [M] for Manual.', descEl.createEl('br'),
      'To change the setting, you need to restart Obsidian.', descEl.createEl('br'),
      'Desktop only.',
    );
    new Setting(this.containerEl).setName('Status Bar Trigger Indicator').setDesc(statusBarTriggerIndicatorDesc)
      .addToggle((toggle) => toggle.setValue(!!s.statusBar_trigger_indicator).onChange(async (value) => {
        s.statusBar_trigger_indicator = value;
        await this.plugin.saveSettings();
        this.display();
      }));
  }

  uiMode() {
    return String(this.plugin.settings.rule_ui || 'pills') === 'rows' ? 'rows' : 'pills';
  }

  /** One rule as a sentence: folder, condition pills, unless-blockers. */
  renderPillRow(rule, index) {
    const s = this.plugin.settings;
    const setting = new Setting(this.containerEl);
    if (setting.infoEl) setting.infoEl.remove();
    const bar = setting.controlEl.createDiv({ cls: 'anm-rule' });
    const openEditor = () => new RuleEditorModal(this.app, this.plugin, rule, async () => {
      await this.plugin.saveSettings();
      this.display();
    }).open();

    const folder = bar.createDiv({ cls: 'anm-pill anm-pill-folder' });
    folder.createSpan({ cls: 'anm-pill-glyph', text: '→' });
    folder.createSpan({ cls: 'anm-pill-text', text: rule.folder || 'choose folder' });
    folder.onclick = openEditor;

    const conds = condsOf(rule);
    const joiner = String(rule.match || 'all').toLowerCase() === 'any' ? '∨' : '∧';
    if (!conds.length) bar.createSpan({ cls: 'anm-empty-inline', text: 'no condition' });
    conds.forEach((cond, i) => {
      if (i > 0) bar.createSpan({ cls: 'anm-connector', text: joiner });
      const pill = bar.createDiv({ cls: 'anm-pill anm-pill-cond' });
      pill.createSpan({ cls: 'anm-pill-glyph', text: PILL_GLYPH[cond.kind] || '?' });
      pill.createSpan({ cls: 'anm-pill-text', text: pillText(cond) });
      pill.onclick = openEditor;
    });

    const blockers = blockersOf(rule);
    if (blockers.length) {
      bar.createSpan({ cls: 'anm-unless', text: 'unless' });
      for (const cond of blockers) {
        const pill = bar.createDiv({ cls: 'anm-pill anm-pill-block' });
        pill.createSpan({ cls: 'anm-pill-glyph', text: PILL_GLYPH[cond.kind] || '?' });
        pill.createSpan({ cls: 'anm-pill-text', text: pillText(cond) });
        pill.onclick = openEditor;
      }
    }

    setting.addExtraButton((cb) => cb.setIcon('chevron-up').setTooltip('Move up').onClick(async () => {
      arrayMove(s.folder_tag_pattern, index, index - 1);
      await this.plugin.saveSettings();
      this.display();
    }));
    setting.addExtraButton((cb) => cb.setIcon('chevron-down').setTooltip('Move down').onClick(async () => {
      arrayMove(s.folder_tag_pattern, index, index + 1);
      await this.plugin.saveSettings();
      this.display();
    }));
    setting.addExtraButton((cb) => cb.setIcon('x').setTooltip('Delete').onClick(async () => {
      s.folder_tag_pattern.splice(index, 1);
      await this.plugin.saveSettings();
      this.display();
    }));
  }

  hasCondition(rule) {
    // A rule the flat tag/pattern inputs cannot express: a property, or a list of
    // conditions. `when` counts — without it a multi-condition rule looked
    // condition-less here, and the classic inputs silently wrote a field the matcher
    // never reads.
    return !!rule.property
      || (Array.isArray(rule.when) && rule.when.length > 0)
      || (Array.isArray(rule.conditions) && rule.conditions.length > 0);
  }
}

/* ------------------------------------------------------------------ */
/* Pills — one rule reads as a sentence                               */
/* ------------------------------------------------------------------ */

const PILL_GLYPH = { tag: '#', pattern: '/', prop: '=' };

function pillText(c) {
  if (!c) return '';
  if (c.kind === 'tag') return String(c.value || '');
  if (c.kind === 'pattern') return '/' + String(c.value || '') + '/';
  const v = c.value === undefined || c.value === null ? '' : String(c.value);
  return `${c.property || 'property'} ${c.op || 'equals'}${v ? ' ' + v : ''}`;
}

/* ------------------------------------------------------------------ */
/* Vault introspection for the property editor                        */
/* ------------------------------------------------------------------ */

function collectFrontmatter(app) {
  const keys = new Map();
  for (const file of app.vault.getMarkdownFiles()) {
    const fm = (app.metadataCache.getFileCache(file) || {}).frontmatter || {};
    for (const [key, value] of Object.entries(fm)) {
      if (!keys.has(key)) keys.set(key, { key, count: 0, values: new Map() });
      const entry = keys.get(key);
      entry.count += 1;
      const vals = Array.isArray(value) ? value : [value];
      for (const v of vals) {
        if (v === null || v === undefined || typeof v === 'object') continue;
        const str = String(v);
        entry.values.set(str, (entry.values.get(str) || 0) + 1);
      }
    }
  }
  return [...keys.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

const TEXT_OPS = ['equals', 'not_equals', 'contains', 'not_contains', 'starts_with', 'ends_with',
  'regex', 'in', 'not_in', 'exists', 'missing', 'empty', 'not_empty'];
const NUMBER_OPS = ['equals', 'not_equals', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'not_in',
  'exists', 'missing', 'empty', 'not_empty'];
const DATE_OPS = ['before', 'after', 'on', 'within', 'older_than', 'newer_than', 'weekday', 'month',
  'equals', 'not_equals', 'exists', 'missing'];
const BOOL_OPS = ['equals', 'not_equals', 'exists', 'missing'];

function inferKeyType(values) {
  const sample = values.slice(0, 25).map((v) => String(v).trim()).filter(Boolean);
  if (!sample.length) return 'text';
  if (sample.every((v) => /^(true|false)$/i.test(v) && v.length)) {
    const lower = sample.map((v) => v.toLowerCase());
    if (lower.every((v) => v === 'true' || v === 'false')) return 'boolean';
  }
  if (sample.every((v) => /^-?\d+(\.\d+)?$/.test(v))) return 'number';
  if (sample.every((v) => parseDateMs(v) !== null || /^(today|yesterday|tomorrow|now)$/i.test(v))) return 'date';
  return 'text';
}

function opsForType(type) {
  if (type === 'number') return NUMBER_OPS;
  if (type === 'date') return DATE_OPS;
  if (type === 'boolean') return BOOL_OPS;
  return TEXT_OPS;
}

/**
 * What kind of value this key holds — the one place that decides it. The operator menu
 * offers exactly what the matcher can evaluate for that type, so `file.name` is text
 * (contains/starts_with work) rather than a date, and `file.age` is a day count rather
 * than anything date-shaped.
 */
function keyTypeOf(key, keys) {
  const known = (keys || []).find((k) => k.key === key);
  if (known) return inferKeyType([...known.values.keys()]);
  return FILE_PROP_TYPE[key] || 'text'; // file pseudo-properties, then keys not seen yet
}

/* ------------------------------------------------------------------ */
/* Rule sheet — folder, pills, blockers, settle                       */
/* ------------------------------------------------------------------ */

class RuleEditorModal extends Modal {
  constructor(app, plugin, rule, onDone) {
    super(app);
    this.plugin = plugin;
    this.rule = rule;
    this.onDone = onDone;
    this.when = condsOf(rule);
    this.block = blockersOf(rule);
    this.match = String(rule.match || 'all').toLowerCase() === 'any' ? 'any' : 'all';
    this.folder = rule.folder || '';
    this.settle = rule.settle === undefined ? '' : String(rule.settle);
  }

  onOpen() {
    this.render();
  }

  render() {
    keepScroll(this.contentEl, () => this.draw());
  }

  draw() {
    const { contentEl } = this;
    closeSuggest();
    contentEl.empty();
    contentEl.addClass('anm-sheet');
    contentEl.createEl('h2', { text: 'Rule' });

    const intro = contentEl.createEl('p', { cls: 'setting-item-description' });
    intro.appendText('A note is moved when it matches the conditions and none of the blockers. ');
    intro.appendText('Rules are checked from the top; the first match wins.');

    // Folder
    new Setting(contentEl)
      .setName('Folder')
      .setDesc('Where a matching note is moved.')
      .addSearch((cb) => {
        cb.setPlaceholder('Folder').setValue(this.folder)
          .onChange((value) => { this.folder = value.trim(); this.refreshCount(); });
        attachSuggest(cb.inputEl, vaultFolders(this.app), (picked) => {
          this.folder = picked;
          this.render();
        }, this.app);
      });

    // Matches all/any
    if (this.when.length > 1) {
      new Setting(contentEl)
        .setName('Conditions')
        .setDesc('Whether a note must satisfy all of them, or any one.')
        .addDropdown((d) => d
          .addOption('all', 'all')
          .addOption('any', 'any')
          .setValue(this.match)
          .onChange((value) => { this.match = value; this.refreshCount(); }));
    }

    this.renderConditions(contentEl, 'Conditions', this.when, 'No conditions yet — add one below.');
    this.renderAdders(contentEl, this.when);

    contentEl.createEl('h3', { text: 'Unless' });
    const unlessDesc = contentEl.createEl('p', { cls: 'setting-item-description' });
    unlessDesc.appendText('Any blocker that matches vetoes this rule, even when the conditions do.');
    this.renderConditions(contentEl, null, this.block, 'No blockers.');
    this.renderAdders(contentEl, this.block);

    new Setting(contentEl)
      .setName('Settle')
      .setDesc('Optional. Overrides the settle delay for this rule.')
      .addText((t) => t.setPlaceholder('2000').setValue(this.settle)
        .onChange((value) => { this.settle = value.trim(); }));

    this.countEl = contentEl.createEl('p', { cls: 'anm-count' });
    this.refreshCount();

    const err = contentEl.createEl('p', { cls: 'anm-error' });
    this.errEl = err;

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('Done').setCta().onClick(async () => {
        try {
          await this.commit();
          this.close();
        } catch (e) {
          err.setText(String(e.message || e));
        }
      }))
      .addButton((b) => b.setButtonText('Clear rule').setWarning().onClick(async () => {
        await this.clear();
        this.close();
      }))
      .addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()));
  }

  renderConditions(parent, title, list, emptyText) {
    if (title) parent.createEl('h3', { text: title });
    if (!list.length) {
      parent.createEl('p', { cls: 'anm-empty', text: emptyText });
      return;
    }
    list.forEach((cond, i) => {
      const row = new Setting(parent);
      row.setName(pillText(cond) || '(empty)');
      row.setDesc(cond.kind === 'prop'
        ? 'Frontmatter condition'
        : cond.kind === 'tag' ? 'Tag' : 'Title by regex');

      if (cond.kind !== 'prop') {
        row.addText((t) => t.setValue(String(cond.value || ''))
          .onChange((value) => {
            cond.value = cond.kind === 'tag' ? value.trim() : value;
            this.refreshCount();
          }));
      } else {
        row.addButton((b) => b.setButtonText('Edit…').onClick(() => {
          new PropertyEditorModal(this.app, this.plugin, cond, () => this.render()).open();
        }));
      }

      row.addExtraButton((cb) => cb.setIcon('x').setTooltip('Remove').onClick(async () => {
        list.splice(i, 1);
        this.render();
      }));
    });
  }

  renderAdders(parent, list) {
    const adder = new Setting(parent).setName('Add').setDesc('Tag, title by regex, or a frontmatter property.');
    adder.addButton((b) => b.setButtonText('+ Tag').onClick(() => {
      list.push({ kind: 'tag', value: '' });
      this.render();
    }));
    adder.addButton((b) => b.setButtonText('+ Title').onClick(() => {
      list.push({ kind: 'pattern', value: '' });
      this.render();
    }));
    adder.addButton((b) => b.setButtonText('+ Property').onClick(() => {
      const cond = { kind: 'prop', property: '', op: 'equals', value: '' };
      new PropertyEditorModal(this.app, this.plugin, cond, () => {
        list.push(cond);
        this.render();
      }).open();
    }));
  }

  /** Notes in the vault this rule would claim right now. */
  refreshCount() {
    if (!this.countEl) return;
    const probe = this.toRule();
    const n = this.plugin.countMatches(probe);
    this.countEl.setText(n === 1 ? '1 note in the vault matches.' : `${n} notes in the vault match.`);
  }

  toRule() {
    const rule = { folder: this.folder };
    if (this.match === 'any') rule.match = 'any';
    if (this.when.length) rule.when = this.when.map((c) => ({ ...c }));
    if (this.block.length) rule.block = this.block.map((c) => ({ ...c }));
    if (this.settle !== '') rule.settle = this.settle;
    return rule;
  }

  /**
   * Empty this rule in place. Separate from commit(): clearing must not be blocked by
   * the form's validation (an empty rule is a state the list already has — the "+"
   * button creates one), and it used to throw "Choose a destination folder." with
   * nothing catching it, so the button did nothing.
   */
  async clear() {
    for (const key of RULE_FIELDS) delete this.rule[key];
    this.rule.folder = '';
    await this.plugin.saveSettings();
    if (this.onDone) this.onDone();
  }

  async commit() {
    const next = this.toRule();
    if (!next.folder) throw new Error('Choose a destination folder.');
    if (!next.when || !next.when.length) throw new Error('Add at least one condition.');
    for (const c of [...(next.when || []), ...(next.block || [])]) {
      if (c.kind === 'prop' && !c.property) throw new Error('A property condition needs a key.');
      if (c.kind === 'tag' && !String(c.value === undefined ? '' : c.value).trim()) {
        throw new Error('A tag condition needs a tag.');
      }
      if (c.kind === 'pattern') {
        try { new RegExp(c.value || ''); } catch (e) { throw new Error('Bad regular expression: ' + e.message); }
      }
    }
    applyRuleShape(next);
    // Replace only the fields this sheet owns. A field it does not know about — an
    // `enabled: false` from a hand-edited data.json, say — survives the edit; wiping
    // every key silently re-enabled rules.
    for (const key of RULE_FIELDS) delete this.rule[key];
    Object.assign(this.rule, next);
    await this.plugin.saveSettings();
    if (this.onDone) this.onDone();
  }

  onClose() { closeSuggest(); this.contentEl.empty(); }
}

/* ------------------------------------------------------------------ */
/* Property editor — the vault's own keys and values                  */
/* ------------------------------------------------------------------ */

class PropertyEditorModal extends Modal {
  constructor(app, plugin, cond, onDone) {
    super(app);
    this.plugin = plugin;
    // Edit a copy. The dialog used to mutate the rule's condition on every keystroke, so
    // Cancel left the edit in the draft and the rule sheet's Done then saved a condition
    // the user had backed out of.
    this.original = cond;
    this.cond = { ...cond };
    this.onDone = onDone;
    this.keys = collectFrontmatter(app);
  }

  /** Write the edited copy back into the rule's condition. Only Save calls this. */
  apply() {
    for (const key of Object.keys(this.original)) delete this.original[key];
    Object.assign(this.original, this.cond);
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Property' });

    const keys = this.keys;
    const known = keys.find((k) => k.key === this.cond.property);
    let type = keyTypeOf(this.cond.property || '', keys);
    let op = this.cond.op || 'equals';

    new Setting(contentEl)
      .setName('Key')
      .setDesc('Frontmatter keys used in this vault, most common first.')
      .addDropdown((d) => {
        d.addOption('', '— choose a key —');
        for (const k of keys.slice(0, 200)) d.addOption(k.key, `${k.key} (${k.count})`);
        // The same set the engine accepts (FILE_PROPS), not a second hand-kept list.
        for (const extra of FILE_PROPS) d.addOption(extra, extra);
        return d.setValue(this.cond.property || '').onChange((value) => {
          this.cond.property = value;
          type = keyTypeOf(value, keys);
          this.cond.value = '';
          this.render();
        });
      })
      .addText((t) => t.setPlaceholder('or type a key')
        .setValue(this.cond.property || '')
        .onChange((value) => { this.cond.property = value.trim(); }));

    new Setting(contentEl)
      .setName('Operator')
      .setDesc('Filtered to the operators that suit this key.')
      .addDropdown((d) => {
        for (const o of opsForType(type)) d.addOption(o, o);
        if (!opsForType(type).includes(op)) op = opsForType(type)[0];
        return d.setValue(op).onChange((value) => { op = value; this.cond.op = value; this.refresh(); });
      });
    this.cond.op = op;

    const valueSetting = new Setting(contentEl).setName('Value').setDesc('A literal, a date, a duration such as 14d, or a list in brackets.');
    valueSetting.addText((t) => t.setPlaceholder('value')
      .setValue(this.cond.value === undefined ? '' : String(this.cond.value))
      .onChange((value) => { this.cond.value = value; this.refresh(); }));
    const values = known ? [...known.values.keys()] : [];
    if (values.length) {
      valueSetting.addDropdown((d) => {
        d.addOption('', '— seen in this vault —');
        for (const v of values.slice(0, 200)) d.addOption(v, v.length > 60 ? v.slice(0, 60) + '…' : v);
        return d.setValue('').onChange((value) => {
          if (!value) return;
          this.cond.value = value;
          this.render();
        });
      });
    }

    this.countEl = contentEl.createEl('p', { cls: 'anm-count' });
    this.refresh();

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('Save').setCta().onClick(() => {
        if (!this.cond.property) {
          new Notice('Choose a key first.');
          return;
        }
        this.apply();
        if (this.onDone) this.onDone();
        this.close();
      }))
      .addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()));
  }

  /** Re-draw after the key or a seen value changes (operators follow the key's type). */
  render() { keepScroll(this.contentEl, () => this.onOpen()); }

  refresh() {
    if (!this.countEl) return;
    const probe = { folder: '_', when: [{ ...this.cond }] };
    const n = this.plugin.countMatches(probe);
    this.countEl.setText(n === 1 ? '1 note matches this condition.' : `${n} notes match this condition.`);
  }

  onClose() { closeSuggest(); this.contentEl.empty(); }
}

/* ------------------------------------------------------------------ */
/* Condition editor — the added trigger source                        */
/* ------------------------------------------------------------------ */

class ConditionModal extends Modal {
  constructor(app, rule, onSave) { super(app); this.rule = rule; this.onSave = onSave; }

  onOpen() {
    const { contentEl } = this;
    const r = this.rule;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Condition' });

    const intro = document.createDocumentFragment();
    intro.append(
      'Use a condition instead of a tag or a title when the note is identified by its frontmatter.',
      intro.createEl('br'),
      'A note is moved when the property satisfies the operator, for example ',
      intro.createEl('strong', { text: 'due older_than 14d' }),
      intro.createEl('br'),
      'Dates are read as instants, and ', intro.createEl('strong', { text: 'today' }),
      ', ', intro.createEl('strong', { text: '-30d' }),
      ' and ', intro.createEl('strong', { text: 'start_of_month' }), ' are understood.',
    );
    const introEl = contentEl.createEl('p', { cls: 'setting-item-description' });
    introEl.appendChild(intro);

    let property = r.property || '';
    let op = r.op || 'equals';
    let value = r.value === undefined ? '' : (typeof r.value === 'string' ? r.value : JSON.stringify(r.value));
    let settle = r.settle === undefined ? '' : String(r.settle);
    let extra = JSON.stringify(r.conditions && r.conditions.length ? r.conditions : [], null, 2);
    let blockers = JSON.stringify(r.block && r.block.length ? r.block : [], null, 2);

    new Setting(contentEl).setName('Property').setDesc('The frontmatter key, or file.mtime, file.age and so on.')
      .addText((t) => t.setPlaceholder('due').setValue(property).onChange((v) => { property = v.trim(); }));

    new Setting(contentEl).setName('Operator').setDesc('How the property is compared.')
      .addDropdown((d) => {
        OPS.forEach((o) => d.addOption(o, o));
        return d.setValue(op).onChange((v) => { op = v; });
      });

    new Setting(contentEl).setName('Value').setDesc('A literal, a date, a list in brackets, or a duration such as 14d.')
      .addText((t) => t.setPlaceholder('value').setValue(value).onChange((v) => { value = v; }));

    new Setting(contentEl).setName('Settle for this rule').setDesc('Optional. Overrides the settle delay above; leave empty to inherit it.')
      .addText((t) => t.setPlaceholder('2000').setValue(settle).onChange((v) => { settle = v.trim(); }));

    // Advanced stays out of the way: two empty JSON boxes read as noise (and on
    // mobile render as little more than a pair of []), so they are collapsed
    // unless this rule already uses them.
    const hasAdvanced = (Array.isArray(r.conditions) && r.conditions.length)
      || (Array.isArray(r.block) && r.block.length);
    let advancedOpen = !!hasAdvanced;
    const advWrap = contentEl.createDiv({ cls: 'anm-advanced' });
    advWrap.style.display = advancedOpen ? '' : 'none';

    new Setting(contentEl)
      .setName('Advanced')
      .setDesc('Optional. Several conditions combined with all or any, and blockers that veto the rule. Most rules do not need this.')
      .addToggle((toggle) => toggle.setValue(advancedOpen).onChange((value) => {
        advancedOpen = value;
        advWrap.style.display = value ? '' : 'none';
      }));

    advWrap.createEl('p', { text: 'Conditions', cls: 'setting-item-name' });
    const extraArea = advWrap.createEl('textarea', { cls: 'anm-json' });
    extraArea.value = extra; extraArea.rows = 6;
    extraArea.addEventListener('input', () => { extra = extraArea.value; });

    advWrap.createEl('p', { text: 'Blockers', cls: 'setting-item-name' });
    const blockArea = advWrap.createEl('textarea', { cls: 'anm-json' });
    blockArea.value = blockers; blockArea.rows = 4;
    blockArea.addEventListener('input', () => { blockers = blockArea.value; });

    const err = contentEl.createEl('p', { cls: 'anm-error' });

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('Save').setCta().onClick(async () => {
        try {
          const parsedExtra = JSON.parse(extra || '[]');
          const parsedBlock = JSON.parse(blockers || '[]');
          if (!Array.isArray(parsedExtra) || !Array.isArray(parsedBlock)) throw new Error('conditions and blockers must be arrays');
          for (const c of parsedExtra.concat(parsedBlock)) {
            if (!c || typeof c !== 'object') throw new Error('each condition must be an object');
            if (c.op && !OPS.includes(c.op)) throw new Error(`unknown operator "${c.op}"`);
            if (c.tag === undefined && c.pattern === undefined && !c.property) {
              throw new Error('a condition needs "property", "tag" or "pattern"');
            }
          }
          if (!parsedExtra.length && !property) throw new Error('enter a property, or add a condition under Advanced');

          // A condition replaces the tag and the title, as upstream keeps them exclusive.
          delete r.tag;
          delete r.pattern;

          if (property) {
            r.property = property;
            r.op = op;
            const trimmed = String(value).trim();
            if (/^-?\d+(\.\d+)?$/.test(trimmed)) r.value = Number(trimmed);
            else if (/^\[.*\]$/.test(trimmed)) r.value = JSON.parse(trimmed);
            else r.value = trimmed;
          } else {
            delete r.property; delete r.op; delete r.value;
          }

          r.conditions = parsedExtra;
          r.block = parsedBlock;
          if (settle === '') delete r.settle; else r.settle = settle;

          await this.onSave();
          this.close();
        } catch (e) {
          err.setText('Invalid: ' + e.message);
        }
      }))
      .addButton((b) => b.setButtonText('Clear condition').onClick(async () => {
        delete r.property; delete r.op; delete r.value; delete r.conditions; delete r.block;
        await this.onSave();
        this.close();
      }))
      .addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()));
  }

  onClose() { closeSuggest(); this.contentEl.empty(); }
}

// Test seam: `_engine` is the pure rule engine, `_ui` the dialogs and helpers.
// (README documents `_engine`; the UI seam is used by the real-Obsidian suite.)
AutoNoteMoverPlugin._ui = { AnmSettingTab, ConditionModal, PreviewModal, RuleEditorModal,
  PropertyEditorModal, attachSuggest, closeSuggest, keepScroll, scrollHost, arrayMove, condsOf, blockersOf, toPill, pillText, vaultFolders, vaultTags,
  collectFrontmatter, inferKeyType, keyTypeOf, opsForType };
AutoNoteMoverPlugin._engine = {
  OPS, parseDateMs, parseDurationMs, parseWhenMs, settleWaitMs, checkCondition, ruleMatches, firstMatch, eqValues,
  whenOf, toPill, ruleConditions, condsOf, blockersOf, applyRuleShape, trimSlashes, destinationOf, tagsOf,
};
module.exports = AutoNoteMoverPlugin;
