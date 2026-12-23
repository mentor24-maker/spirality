'use strict';

/**
 * Has every database change that shipped in a project's plain SQL files
 * actually been applied to production? (SP-683)
 *
 * Moved from the project that first wrote it ("move, don't rewrite"), the
 * pure half only: parsing, judging and ordering. Where it wrote a name, a
 * folder or a list of known exceptions, the caller now passes it from the
 * project's manifest (`productionSql.explained`); nothing project-specific is
 * written here. What stayed in that project is its watch script and its
 * noticeboard posting, retired by a ticket in its own queue once the whole
 * request is Live.
 *
 * WHY. Some projects ship schema changes as hand-run files with no run
 * history: the code merges and deploys on its own, the SQL waits for someone
 * to paste it into the database. Nothing checks the second half happened.
 * On 2026-10-28 two sign-in attempts and a whole screen failed on one
 * project's live site because sixteen files had merged with their code and never been
 * run, some for two weeks. A check of production against a SNAPSHOT OF
 * PRODUCTION cannot see that: a file that was never applied changes nothing,
 * so production goes on matching its own record. The question here is the
 * other one: "does production contain what the repo says it should?"
 *
 * HOW. Every file is read for the two things a probe can check cheaply and
 * without guessing: the tables it creates (`create table`) and the columns it
 * adds (`alter table … add column`). Renames and drops in ANY file are
 * followed, so a table later renamed is looked for under its new name and a
 * table later dropped is not looked for at all. Production is read once
 * (information_schema.columns) and every declared object is looked up.
 *
 * WHAT IT CANNOT SEE, said out loud: indexes, policies, functions, triggers,
 * constraints, data backfills, and any change written some other way (a
 * `create table` inside a DO block, for instance). A green run means every
 * table and column the files declare exists, not that every line ran.
 *
 * Three verdicts, never two (docs/DOCTRINE.md 3.11):
 *   OK           production was read and every declared object exists, or is
 *                explained by the project
 *   UNAPPLIED    at least one file declares something production lacks
 *   CANNOT TELL  production could not be read, never a pass
 */

const VERDICT = Object.freeze({ OK: 'OK', UNAPPLIED: 'UNAPPLIED', CANNOT_TELL: 'CANNOT TELL' });
const EXIT = Object.freeze({ OK: 0, UNAPPLIED: 1, 'CANNOT TELL': 2 });

// ── parsing ──────────────────────────────────────────────────────────────────

const IDENT = '(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)';
const QUALIFIED = `(?:${IDENT}\\s*\\.\\s*)?${IDENT}`;

/** `public."Foo"` → `foo`; anything outside the public schema → null. */
function bareName(raw) {
  const parts = String(raw).split('.').map((p) => p.trim());
  if (parts.length > 2) return null;
  if (parts.length === 2) {
    const schema = parts[0].replace(/"/g, '').toLowerCase();
    if (schema !== 'public') return null;
  }
  const last = parts[parts.length - 1];
  return last.startsWith('"') ? last.replace(/"/g, '') : last.toLowerCase();
}

/** Comments and dollar-quoted bodies (function code) removed, so neither can declare anything. */
function stripNoise(sql) {
  return String(sql)
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''");
}

const NOT_A_COLUMN = new Set(['constraint', 'primary', 'foreign', 'unique', 'check', 'exclude']);

/**
 * One file → what it declares and what it renames or drops.
 * Returns { tables, columns: [{table, column}], tableRenames: [{from, to}],
 *           columnRenames: [{table, from, to}], droppedTables, droppedColumns: [{table, column}] }
 */
function parseSql(sql) {
  const out = { tables: [], columns: [], tableRenames: [], columnRenames: [], droppedTables: [], droppedColumns: [] };
  const statements = stripNoise(sql).split(';').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  for (const stmt of statements) {
    let m = stmt.match(new RegExp(`^create\\s+(?:unlogged\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?(${QUALIFIED})`, 'i'));
    if (m) {
      const name = bareName(m[1]);
      if (name) out.tables.push(name);
      continue;
    }
    m = stmt.match(new RegExp(`^drop\\s+table\\s+(?:if\\s+exists\\s+)?((?:${QUALIFIED})(?:\\s*,\\s*${QUALIFIED})*)`, 'i'));
    if (m) {
      for (const raw of m[1].split(',')) {
        const name = bareName(raw);
        if (name) out.droppedTables.push(name);
      }
      continue;
    }
    m = stmt.match(new RegExp(`^alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(${QUALIFIED})\\s+(.*)$`, 'i'));
    if (!m) continue;
    const table = bareName(m[1]);
    if (!table) continue;
    const rest = m[2];
    let r = rest.match(new RegExp(`^rename\\s+to\\s+(${QUALIFIED})`, 'i'));
    if (r) {
      const to = bareName(r[1]);
      if (to) out.tableRenames.push({ from: table, to });
      continue;
    }
    r = rest.match(new RegExp(`^rename\\s+(?:column\\s+)?(${IDENT})\\s+to\\s+(${IDENT})`, 'i'));
    if (r) {
      out.columnRenames.push({ table, from: bareName(r[1]), to: bareName(r[2]) });
      continue;
    }
    // One ALTER may carry several comma-separated actions.
    const addRe = new RegExp(`(?:^|,)\\s*add\\s+(?:column\\s+)?(?:if\\s+not\\s+exists\\s+)?(${IDENT})`, 'gi');
    let a;
    while ((a = addRe.exec(rest))) {
      const column = bareName(a[1]);
      if (!column || NOT_A_COLUMN.has(column)) continue;
      out.columns.push({ table, column });
    }
    const dropRe = new RegExp(`(?:^|,)\\s*drop\\s+(?:column\\s+)?(?:if\\s+exists\\s+)?(${IDENT})`, 'gi');
    while ((a = dropRe.exec(rest))) {
      const column = bareName(a[1]);
      if (!column || NOT_A_COLUMN.has(column) || column === 'not' || column === 'default') continue;
      out.droppedColumns.push({ table, column });
    }
  }
  return out;
}

/** Follow a rename chain (a → b → c) to the name production should have now. */
function finalName(map, name) {
  const seen = new Set();
  let current = name;
  while (map.has(current) && !seen.has(current)) {
    seen.add(current);
    current = map.get(current);
  }
  return current;
}

/**
 * Every file → the objects production should now contain, after following
 * renames and drops across ALL files.
 *   files — [{ file, sql }]
 * Returns { expected: [{ file, kind: 'table'|'column', table, column? }], superseded: count }
 */
function expectedObjects(files) {
  const parsed = files.map(({ file, sql }) => ({ file, ...parseSql(sql) }));
  const tableRenames = new Map();
  const dropped = new Set();
  const columnRenames = new Map();
  const droppedColumns = new Set();
  for (const p of parsed) {
    for (const { from, to } of p.tableRenames) tableRenames.set(from, to);
    for (const t of p.droppedTables) dropped.add(t);
  }
  for (const p of parsed) {
    for (const { table, from, to } of p.columnRenames) {
      columnRenames.set(`${finalName(tableRenames, table)}.${from}`, `${finalName(tableRenames, table)}.${to}`);
    }
    for (const { table, column } of p.droppedColumns) droppedColumns.add(`${finalName(tableRenames, table)}.${column}`);
  }
  const expected = [];
  let superseded = 0;
  const seen = new Set();
  for (const p of parsed) {
    for (const t of p.tables) {
      const table = finalName(tableRenames, t);
      if (dropped.has(table) || dropped.has(t)) { superseded += 1; continue; }
      const key = `${p.file}|${table}`;
      if (seen.has(key)) continue;
      seen.add(key);
      expected.push({ file: p.file, kind: 'table', table });
    }
    for (const c of p.columns) {
      const table = finalName(tableRenames, c.table);
      if (dropped.has(table) || dropped.has(c.table)) { superseded += 1; continue; }
      const full = finalName(columnRenames, `${table}.${c.column}`);
      if (droppedColumns.has(full)) { superseded += 1; continue; }
      const [t, column] = full.split('.');
      const key = `${p.file}|${t}.${column}`;
      if (seen.has(key)) continue;
      seen.add(key);
      expected.push({ file: p.file, kind: 'column', table: t, column });
    }
  }
  return { expected, superseded };
}

// ── judging ──────────────────────────────────────────────────────────────────

/**
 * Judge one reading.
 *   expected — from expectedObjects()
 *   live     — [{ table, column }] from production's information_schema, or null
 *   error    — why production could not be read
 *   explained — { [file]: reason }
 *   present  — every file name read, so a caller can say WHY a
 *              file stopped being checked (deleted, or a later file drops it)
 *
 * `checked` is the files this reading actually looked production up for. It is
 * the only evidence a caller should accept for an all-clear.
 */
function judge({ expected, live, error = '', explained = {}, present = null }) {
  const checked = [...new Set(expected.map((obj) => obj.file))].sort();
  const presentList = Array.isArray(present) ? [...present].sort() : null;
  if (!Array.isArray(live)) {
    return {
      verdict: VERDICT.CANNOT_TELL,
      files: [],
      excused: [],
      checked: [],
      present: presentList,
      reason: `production's structure could not be read (${String(error || 'no reading').slice(0, 300)})`,
    };
  }
  if (!live.length) {
    // An empty public schema is not a database with nothing missing; it is a
    // read that saw nothing (wrong database, no permission). Never a pass.
    return {
      verdict: VERDICT.CANNOT_TELL,
      files: [],
      excused: [],
      checked: [],
      present: presentList,
      reason: 'production answered with no tables at all — that is a blind read, not an empty database',
    };
  }
  const tables = new Set(live.map((r) => r.table));
  const columns = new Set(live.map((r) => `${r.table}.${r.column}`));
  const byFile = new Map();
  for (const obj of expected) {
    const present = obj.kind === 'table' ? tables.has(obj.table) : columns.has(`${obj.table}.${obj.column}`);
    if (present) continue;
    if (!byFile.has(obj.file)) byFile.set(obj.file, []);
    byFile.get(obj.file).push(obj);
  }
  const files = [];
  const excused = [];
  for (const [file, missing] of [...byFile.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (explained[file]) excused.push({ file, missing, reason: explained[file] });
    else files.push({ file, missing });
  }
  if (!files.length) {
    return {
      verdict: VERDICT.OK,
      files,
      excused,
      checked,
      present: presentList,
      reason: `all ${expected.length} tables and columns declared in the database files exist in production`
        + (excused.length ? ` (${excused.length} file${excused.length === 1 ? '' : 's'} explained)` : ''),
    };
  }
  return {
    verdict: VERDICT.UNAPPLIED,
    files,
    excused,
    checked,
    present: presentList,
    reason: `${files.length} database file${files.length === 1 ? ' declares' : 's declare'} something production does not have`,
  };
}

/** `team_invitations (table)`, `segments.segment_type`. */
function describeMissing(obj) {
  return obj.kind === 'table' ? `${obj.table} (table)` : `${obj.table}.${obj.column}`;
}

// ── ordering what waits (for the SQL handed to a person to run) ─────────────

const FEATURE_MAX_CHARS = 300;

/** A `RUN AFTER <file>` header line; group 1 is everything after the label. */
const RUN_AFTER_LINE = /^RUN\s+AFTER\s+(.*)$/i;


/** The file's leading comment block, one entry per line, `--` removed. */
function headerLines(sql) {
  const out = [];
  for (const line of String(sql).split('\n')) {
    const t = line.trim();
    if (!t) { out.push(''); continue; }
    if (!t.startsWith('--')) break;
    out.push(t.replace(/^-+\s?/, ''));
  }
  return out;
}

/**
 * What breaks without this file, in plain words.
 *
 * A `-- FEATURE: …` header line says it on purpose. Without one, the first
 * paragraph of the header comment (skipping the line that only repeats the
 * file name) is the best guess there is, and `guessed` makes the ticket say so
 * — a guess presented as a statement is how a wrong priority gets set.
 * Returns { text, guessed }.
 */
function featureOf(sql, file = '') {
  const lines = headerLines(sql);
  const i = lines.findIndex((l) => /^FEATURE:/i.test(l.trim()));
  const clip = (text) => (text.length > FEATURE_MAX_CHARS ? `${text.slice(0, FEATURE_MAX_CHARS - 1).trimEnd()}…` : text);
  if (i >= 0) {
    // A FEATURE line may wrap onto the comment lines below it, up to a blank,
    // another `LABEL:` line, or a RUN AFTER line — which has no colon, and is
    // exactly the line a project's rules tell authors to write right under FEATURE.
    const parts = [lines[i].trim().replace(/^FEATURE:\s*/i, '')];
    const endsFeature = (l) => !l || /^[A-Z][A-Z ]+:/.test(l) || RUN_AFTER_LINE.test(l);
    for (let j = i + 1; j < lines.length && !endsFeature(lines[j].trim()); j += 1) {
      parts.push(lines[j].trim());
    }
    return { text: clip(parts.join(' ').trim()), guessed: false };
  }
  const paragraph = [];
  for (const raw of lines) {
    const l = raw.trim();
    if (RUN_AFTER_LINE.test(l)) {
      if (paragraph.length) break;
      continue;
    }
    if (!l || /^[=\-─#*]+$/.test(l) || (file && l.toLowerCase() === file.toLowerCase())) {
      if (paragraph.length) break;
      continue;
    }
    paragraph.push(l);
  }
  return { text: clip(paragraph.join(' ').trim()), guessed: true };
}

/** `-- RUN AFTER db/x.sql` lines, as bare file names. */
function statedRunAfter(sql) {
  const out = [];
  for (const l of headerLines(sql)) {
    const m = l.trim().match(RUN_AFTER_LINE);
    if (!m) continue;
    for (const f of m[1].matchAll(/([A-Za-z0-9_.-]+\.sql)\b/g)) out.push(f[1].split('/').pop());
  }
  return out;
}

/** Tables a file touches without creating: ALTER TABLE, REFERENCES, CREATE INDEX … ON. */
function tablesUsed(sql) {
  const used = new Set();
  const statements = stripNoise(sql).split(';').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  for (const stmt of statements) {
    let m = stmt.match(new RegExp(`^alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(${QUALIFIED})`, 'i'));
    if (m) { const n = bareName(m[1]); if (n) used.add(n); }
    m = stmt.match(new RegExp(`^create\\s+(?:unique\\s+)?index\\s+.*?\\bon\\s+(?:only\\s+)?(${QUALIFIED})`, 'i'));
    if (m) { const n = bareName(m[1]); if (n) used.add(n); }
    for (const r of stmt.matchAll(new RegExp(`\\breferences\\s+(${QUALIFIED})`, 'gi'))) {
      const n = bareName(r[1]);
      if (n) used.add(n);
    }
  }
  return used;
}

/**
 * Which waiting file must run before which.
 *   files — [{ file, sql }] for the waiting files only
 * A file runs after another waiting file when its header says so (RUN AFTER)
 * or when it alters, indexes or references a table only that file creates.
 * Returns { [file]: [file it runs after, …] }.
 */
function runAfter(files) {
  const names = new Set(files.map((f) => f.file));
  const creators = new Map();
  for (const f of files) for (const t of parseSql(f.sql).tables) if (!creators.has(t)) creators.set(t, f.file);
  const out = {};
  for (const f of files) {
    const deps = new Set(statedRunAfter(f.sql).filter((d) => names.has(d)));
    const own = new Set(parseSql(f.sql).tables);
    for (const t of tablesUsed(f.sql)) {
      const by = creators.get(t);
      if (by && by !== f.file && !own.has(t)) deps.add(by);
    }
    deps.delete(f.file);
    out[f.file] = [...deps].sort();
  }
  return out;
}

/**
 * The order Dane should run them in, top to bottom: newest merge first, except
 * that a file is always listed after everything it runs after. A cycle (which
 * would be a bug in the files) keeps the newest-first order for what is left.
 *   waiting — [{ file, addedAt }]; deps — from runAfter()
 */
function runOrder(waiting, deps = {}) {
  const newestFirst = (a, b) => (Date.parse(b.addedAt || '') || 0) - (Date.parse(a.addedAt || '') || 0)
    || a.file.localeCompare(b.file);
  const pending = [...waiting].sort(newestFirst);
  const placed = new Set();
  const order = [];
  while (pending.length) {
    const i = pending.findIndex((w) => (deps[w.file] || []).every((d) => placed.has(d) || !pending.some((p) => p.file === d)));
    const next = pending.splice(i >= 0 ? i : 0, 1)[0];
    placed.add(next.file);
    order.push(next);
  }
  return order;
}

/** `Sun, Nov 1, 7:15 PM MST` — Dane reads Mountain time. */
function mountainTime(ms) {
  return new Date(ms).toLocaleString('en-US', {
    timeZone: 'America/Denver', weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
}

module.exports = {
  VERDICT,
  EXIT,
  parseSql,
  expectedObjects,
  judge,
  describeMissing,
  featureOf,
  statedRunAfter,
  tablesUsed,
  runAfter,
  runOrder,
  mountainTime,
};
