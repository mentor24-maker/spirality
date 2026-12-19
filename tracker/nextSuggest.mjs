/**
 * Suggest a project's next few tasks (SP-250, slice 2 of SP-249's "Autosuggest
 * next tasks"). When someone asks, the tracker makes a shallow copy of the
 * project's `main` from its GitHub repository (the project's `repo`
 * setting) into a fresh folder under the system's temp folder, runs
 * `claude -p` there with the suggest-next skill and read-only tools (Read,
 * Grep, Glob), and reads back three to seven suggestions:
 * `[{ title, description, why }]`.
 *
 * - Claude runs in restricted mode (`--restricted`), which confines its file
 *   tools to the copy. Without it, Read and Grep reach any file on the
 *   machine (tested on the Mini, SP-250's review): a ticket or a file in the
 *   copy could tell Claude to read the tracker's database or a key and put
 *   it in a suggestion, which the tracker keeps and shows to the project.
 *   Restricted mode also refuses a symlink in the copy that points outside
 *   it, and ignores the machine's own Claude settings files.
 *   `npm run check:suggest-confinement` proves it with the real `claude`
 *   against a file outside the folder (scripts/check_suggest_confinement.mjs).
 *   The local-model path (which reads CLAUDE.md and docs/PLAN.md itself into
 *   its prompt) keeps the same rule: a file whose real path (every folder on
 *   the way resolved) leaves the copy is never read.
 *
 * - The copy is never the lanes' own checkout, and it is removed afterwards
 *   whatever happens (a good answer, a bad one, a crash, the time limit).
 * - The open tickets go to `claude` on standard input, never on its command
 *   line, where any other process on the machine could read them.
 * - The whole run (copy and Claude) has one time limit, 10 minutes unless
 *   set; past it the run is stopped and fails.
 * - Which `claude` to run comes from the server's settings
 *   (TRACKER_CLAUDE, the same one the title suggester runs; default `claude`
 *   on the PATH), so tests swap in a
 *   stub. It uses the Claude sign-in the Mini's loops already use: no new key.
 * - A run may be asked for one type of task (SP-544): the type goes in with
 *   the tickets, each suggestion carries it, and one of any other type is
 *   dropped. Fewer than three left is still shown; none left fails the run.
 * - A run may carry the asker's guidance (SP-545), a few lines of their own
 *   saying what to look for. It goes in with the tickets, on standard input,
 *   and the kept run remembers it.
 * - The project's Context Documents (the files on its Docs page) go in with
 *   the tickets too (SP-565), on standard input and never as files in the
 *   copy: text files with their text, cut to a limit each and in all, and
 *   any other file by name only.
 * - A run may leave out the operator's own steps (SP-563,
 *   `leaveOutOperator`): that goes in with the tickets, an answer item still
 *   marked `operator` is dropped, and the kept run remembers it.
 * - The tickets closed lately go in too (SP-562), by id, name and ending
 *   only, so work just finished or turned down is not suggested again.
 * - A run may be asked for a map instead of tasks (`shape: 'map'`): one
 *   inventory of a subject, what exists, what is missing and a suggested
 *   order, read by `readMap`.
 * - A run writes no ticket. The latest finished run per project is kept in
 *   the store (`saveNextSuggestions`), so a reload or a restart still shows it.
 *
 * `readSuggestions` and `readMap` are the pure readers for Claude's answer; `runSuggest` is
 * one run; `createSuggester` keeps at most one run per project going.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import loopStatuses from '../lib/loopStatuses.js';
import { parseSkill, REPO_ROOT } from './commands.mjs';
import { CLAUDE_COMMAND_VAR, claudeEnv, hideToken } from './titleSuggest.mjs';
import { localFirst, answeredLine } from './localModel.mjs';

/** The time limit for one whole run: the copy and Claude together. */
export const SUGGEST_TIME_LIMIT_MS = 10 * 60 * 1000;
/** How many suggestions a good answer holds. */
export const MIN_SUGGESTIONS = 3;
export const MAX_SUGGESTIONS = 7;
/** The most items a map keeps in each of its lists, and the longest its fields may be. */
export const MAP_LIMITS = Object.freeze({ items: 60, title: 160, summary: 1200, name: 200, note: 400, planNote: 600 });
/** The longest guidance a run takes, in characters, once trimmed. */
export const GUIDANCE_LIMIT = 1000;
/** The longest each field may be; longer is cut, with an ellipsis. */
export const FIELD_LIMITS = Object.freeze({ title: 160, description: 2000, why: 600, about: 1200, label: 120, related: 8, topics: 8, tags: 8, links: 8 });
/** The read-only tools Claude may use in the copy; nothing that writes or runs a command. */
export const READ_ONLY_TOOLS = Object.freeze(['Read', 'Grep', 'Glob']);
/** The skill the run follows, in this checkout (the tracker's), not the project's copy. */
export const SKILL_FILE = join(REPO_ROOT, '.claude', 'skills', 'suggest-next', 'SKILL.md');
/** The setting that names which `claude` to run: one for every Claude run the tracker makes. */
export const CLAUDE_BIN_SETTING = CLAUDE_COMMAND_VAR;
/** How much of each open ticket goes to Claude: its newest comments, and caps on long text. */
const TICKET_COMMENTS = 5;
const TICKET_DESCRIPTION_LIMIT = 4000;
const COMMENT_LIMIT = 1500;
/** How much text of one context document goes to Claude, and of all of them together. */
export const DOCUMENT_LIMIT = 20000;
export const DOCUMENTS_TOTAL_LIMIT = 60000;
/** Which closed tickets go to Claude: those closed within these days, at most this many. */
export const RECENTLY_CLOSED_DAYS = 30;
export const RECENTLY_CLOSED_LIMIT = 40;
/** How much of a failed step's own output a failure message quotes. */
const QUOTE_LIMIT = 300;
/** How much of a step's output is kept; past it the rest is dropped. */
export const MAX_OUTPUT = 256 * 1024;
/** What every run's temp folder is called, under the system's temp folder. */
export const FOLDER_PREFIX = 'spirality-suggest-';

/**
 * The arguments for one Claude run with `prompt`. `--restricted` is what
 * keeps the file tools inside the copy (the working folder); `--tools`
 * leaves only the read-only ones. The run's input never goes here: it goes
 * on standard input.
 */
export function claudeArgs(prompt) {
  const tools = READ_ONLY_TOOLS.join(',');
  return ['-p', prompt, '--output-format', 'text', '--restricted', '--tools', tools, '--allowedTools', tools, '--strict-mcp-config', '--no-session-persistence'];
}

/** A failed run, with a plain message saying why; `code` names the kind. */
export class SuggestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SuggestError';
    this.code = code;
  }
}

/** `text` cut to `limit` characters, with an ellipsis when cut. */
function cap(text, limit) {
  const s = String(text ?? '').trim();
  return s.length > limit ? `${s.slice(0, limit - 1).trimEnd()}…` : s;
}

/**
 * A title with any leading numbering taken off: "1. ", "2) ", "3: ", "#4 ",
 * "- ", "* ". A bare number is part of the title ("2 factor sign-in").
 */
export function stripNumbering(title) {
  return title.replace(/^\s*(?:(?:#\d+[.):]?|\d+[.):]|[-*•])\s+)+/, '').trim();
}

/**
 * Claude's answer as the suggestions it holds: `[{ title, description, why }]`,
 * three to seven of them. A code fence around the JSON is allowed, and so is
 * text before or after it (the array is found by its brackets). Numbering is
 * taken off each title, a title already given is dropped (case and spacing
 * ignored), and each field is cut to FIELD_LIMITS. Anything else (not JSON,
 * not a list, an item with no title, fewer than three or more than seven
 * after duplicates go) throws a SuggestError `bad-answer`: never a half list.
 *
 * SP-305: each suggestion may also carry `about`, `related`, `topics`,
 * `tags` and `links` (extras), kept only when real against `known`
 * (suggestKnown: the open tickets, topics and tags that went in). A field
 * that is wrong is dropped, never the whole answer; an answer without them
 * reads as before.
 *
 * `whose` (SP-567), the run's guess at who does it, is kept only when it is
 * `loop` or `operator` in any case, stored lower case; anything else is left
 * off and the suggestion stays.
 *
 * With `leaveOutOperator` (SP-563), a suggestion marked `operator` is
 * dropped (an unmarked one is kept), and as with a type, one to seven left is
 * a good answer.
 *
 * With a `type` (SP-544: 'Feature', 'Fix', ...), only suggestions of that
 * type are kept, each carrying it, and one to seven of them is a good
 * answer. One with no `type` is dropped too; when that leaves none, the
 * message says the types were missing if no item carried one. Without one, nothing changes.
 */
export function readSuggestions(text, known = null, type = null, { leaveOutOperator = false } = {}) {
  const raw = String(text ?? '');
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start === -1 || end < start) throw new SuggestError('bad-answer', `Claude's answer held no list of suggestions${quote(raw)}.`);
  let parsed;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new SuggestError('bad-answer', `Claude's answer was not valid JSON${quote(raw)}.`);
  }
  if (!Array.isArray(parsed)) throw new SuggestError('bad-answer', 'Claude\'s answer was not a list of suggestions.');
  const out = [];
  const seen = new Set();
  let untyped = 0;
  let operators = 0;
  for (const [i, item] of parsed.entries()) {
    if (item == null || typeof item !== 'object' || Array.isArray(item)) {
      throw new SuggestError('bad-answer', `suggestion ${i + 1} in Claude's answer is not a { title, description, why } item.`);
    }
    const title = cap(stripNumbering(typeof item.title === 'string' ? item.title : ''), FIELD_LIMITS.title);
    if (!title) throw new SuggestError('bad-answer', `suggestion ${i + 1} in Claude's answer has no title.`);
    // Dropped before the repeat check, so a stray one never hides a wanted one with its title.
    const given = String(item.type ?? '').trim().toLowerCase();
    if (type && given !== type.toLowerCase()) {
      if (!given) untyped += 1;
      continue;
    }
    // Dropped before the repeat check too, for the same reason.
    if (leaveOutOperator && whoseOf(item).whose === 'operator') {
      operators += 1;
      continue;
    }
    const key = title.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title,
      description: cap(typeof item.description === 'string' ? item.description : '', FIELD_LIMITS.description),
      why: cap(typeof item.why === 'string' ? item.why : '', FIELD_LIMITS.why),
      ...(type ? { type } : {}),
      ...whoseOf(item),
      ...extras(item, known),
    });
  }
  if (leaveOutOperator && !out.length && operators) throw new SuggestError('bad-answer', 'Claude suggested only steps that are yours, which this run leaves out.');
  if (leaveOutOperator && !type) {
    if (!out.length) throw new SuggestError('bad-answer', 'Claude gave no suggestions this time.');
    if (out.length > MAX_SUGGESTIONS) throw new SuggestError('bad-answer', `Claude gave ${out.length} suggestions; a good answer has at most ${MAX_SUGGESTIONS}.`);
    return out;
  }
  if (type) {
    if (!out.length && untyped && untyped === parsed.length) throw new SuggestError('bad-answer', `Claude's answer did not say what type its suggestions were, so none could be shown as ${type}; run it again.`);
    if (!out.length) throw new SuggestError('bad-answer', `Claude suggested no ${type} tasks this time.`);
    if (out.length > MAX_SUGGESTIONS) throw new SuggestError('bad-answer', `Claude gave ${out.length} suggestions; a good answer has at most ${MAX_SUGGESTIONS}.`);
    return out;
  }
  if (out.length < MIN_SUGGESTIONS || out.length > MAX_SUGGESTIONS) {
    throw new SuggestError('bad-answer', `Claude gave ${out.length} suggestion${out.length === 1 ? '' : 's'}${out.length === parsed.length ? '' : ` once repeats were dropped (${parsed.length} in all)`}; a good answer has ${MIN_SUGGESTIONS} to ${MAX_SUGGESTIONS}.`);
  }
  return out;
}

/** `{ whose }` when the item says `loop` or `operator` (any case), else nothing. */
function whoseOf(item) {
  const whose = typeof item.whose === 'string' ? item.whose.toLowerCase() : '';
  return whose === 'loop' || whose === 'operator' ? { whose } : {};
}

/**
 * A plain path inside the project's copy: relative, with no `..` part, no
 * web address or scheme (no `:` at all), no backslash or control
 * character, and not a folder ending in `/`. Anything else is null.
 */
export function plainPath(value) {
  if (typeof value !== 'string') return null;
  const path = value.trim().replace(/^\.\/+/, '');
  if (!path || path.length > 300) return null;
  if (/[\u0000-\u001f\u007f\\:]/.test(path) || path.startsWith('/') || path.endsWith('/') || /^https?/i.test(path)) return null;
  const parts = path.split('/');
  if (parts.some((p) => p === '' || p === '..')) return null;
  return path;
}

/** The names in `list` (strings) that `names` (lowercased name to name) holds, as that name, each once, at most `limit`. */
function knownNames(list, names, limit) {
  if (!Array.isArray(list) || !names) return [];
  const out = [];
  for (const v of list) {
    const name = typeof v === 'string' ? names.get(v.trim().toLowerCase()) : undefined;
    if (name && !out.includes(name)) out.push(name);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * A suggestion's SP-305 fields, each kept only when real, and only when it
 * has something in it:
 * - `about`: plain text, cut to FIELD_LIMITS.about;
 * - `related`: `[{ id, name }]`, open tickets from `known.tickets` only;
 * - `topics`, `tags`: names from `known.topics` / `known.tags` only, as the
 *   project spells them;
 * - `links`: `[{ label, path }]` (plainPath) or `[{ label, ticket }]` (an
 *   open ticket's id), never a web address.
 * With no `known`, nothing can be checked, so only `about` and file links
 * are kept.
 */
function extras(item, known) {
  const out = {};
  const about = cap(typeof item.about === 'string' ? item.about : '', FIELD_LIMITS.about);
  if (about) out.about = about;
  const tickets = known?.tickets ?? null;
  const ticketOf = (v) => (typeof v === 'string' && tickets ? tickets.get(v.trim().toUpperCase()) ?? null : null);
  const related = [];
  for (const v of Array.isArray(item.related) ? item.related : []) {
    const t = ticketOf(v);
    if (t && !related.some((r) => r.id === t.id)) related.push({ id: t.id, name: t.name });
    if (related.length >= FIELD_LIMITS.related) break;
  }
  if (related.length) out.related = related;
  const topics = knownNames(item.topics, known?.topics, FIELD_LIMITS.topics);
  if (topics.length) out.topics = topics;
  const tags = knownNames(item.tags, known?.tags, FIELD_LIMITS.tags);
  if (tags.length) out.tags = tags;
  const links = [];
  for (const v of Array.isArray(item.links) ? item.links : []) {
    const link = oneLink(v, ticketOf);
    const key = link && (link.ticket ?? link.path);
    if (link && !links.some((l) => (l.ticket ?? l.path) === key)) links.push(link);
    if (links.length >= FIELD_LIMITS.links) break;
  }
  if (links.length) out.links = links;
  return out;
}

/** One link as kept: an open ticket (`ticketOf` finds it) or a plain path in the copy; anything else is null. */
function oneLink(v, ticketOf) {
  if (v == null || typeof v !== 'object' || Array.isArray(v)) return null;
  const label = cap(typeof v.label === 'string' ? v.label : '', FIELD_LIMITS.label);
  if (v.ticket !== undefined) {
    const t = ticketOf(v.ticket);
    return t ? { ticket: t.id, label: label || t.name } : null;
  }
  const path = plainPath(v.path);
  return path ? { path, label: label || path } : null;
}

/**
 * Claude's answer to a map run as the map it holds: `{ title, summary, have,
 * missing, order, planNote }`. `have` is `[{ name, note, seen? }]` (`seen` a
 * link as above, dropped when not real against `known`), `missing` is
 * `[{ name, why, from }]`, and `order` names every missing item once: the
 * ones the answer ordered first, then the rest. An item with no name and a
 * name already given are dropped, lists and long text are cut to MAP_LIMITS.
 * Not a JSON object, or nothing in both `have` and `missing`, throws a
 * SuggestError `bad-answer`.
 */
export function readMap(text, known = null) {
  const raw = String(text ?? '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end < start) throw new SuggestError('bad-answer', `Claude's answer held no map${quote(raw)}.`);
  let parsed;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new SuggestError('bad-answer', `Claude's answer was not valid JSON${quote(raw)}.`);
  }
  const tickets = known?.tickets ?? null;
  const ticketOf = (v) => (typeof v === 'string' && tickets ? tickets.get(v.trim().toUpperCase()) ?? null : null);
  const textOf = (v, limit) => cap(typeof v === 'string' ? v : '', limit);
  const items = (list, fields) => {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(list) ? list : []) {
      const name = textOf(item?.name, MAP_LIMITS.name);
      const key = name.toLowerCase().replace(/\s+/g, ' ');
      if (!name || seen.has(key)) continue;
      seen.add(key);
      out.push({ name, ...fields(item) });
      if (out.length >= MAP_LIMITS.items) break;
    }
    return out;
  };
  const have = items(parsed?.have, (item) => {
    const link = oneLink(item.seen, ticketOf);
    return { note: textOf(item.note, MAP_LIMITS.note), ...(link ? { seen: link } : {}) };
  });
  const missing = items(parsed?.missing, (item) => ({ why: textOf(item.why, MAP_LIMITS.note), from: textOf(item.from, MAP_LIMITS.note) }));
  if (!have.length && !missing.length) throw new SuggestError('bad-answer', 'Claude\'s map named nothing the project has and nothing it is missing; run it again.');
  const names = new Map(missing.map((m) => [m.name.toLowerCase().replace(/\s+/g, ' '), m.name]));
  const order = [];
  for (const v of Array.isArray(parsed.order) ? parsed.order : []) {
    const name = names.get(textOf(v, MAP_LIMITS.name).toLowerCase().replace(/\s+/g, ' '));
    if (name && !order.includes(name)) order.push(name);
  }
  for (const m of missing) if (!order.includes(m.name)) order.push(m.name);
  return {
    title: cap(stripNumbering(typeof parsed.title === 'string' ? parsed.title : ''), MAP_LIMITS.title) || 'Write the map of what this project has and is missing',
    summary: textOf(parsed.summary, MAP_LIMITS.summary),
    have,
    missing,
    order,
    planNote: textOf(parsed.planNote, MAP_LIMITS.planNote),
  };
}

/**
 * What a run's answer is checked against (SP-305): the open tickets that
 * went in (upper-cased id to `{ id, name }`), and the project's topic and
 * tag names (lower-cased name to name).
 */
export function suggestKnown(tickets, { topics = [], tags = [] } = {}) {
  const byName = (names) => new Map(names.filter((n) => typeof n === 'string' && n.trim()).map((n) => [n.trim().toLowerCase(), n]));
  return {
    tickets: new Map(tickets.map((t) => [String(t.id).toUpperCase(), { id: t.id, name: t.name }])),
    topics: byName(topics),
    tags: byName(tags),
  };
}

/** `: "<the start of text>"`, for a failure message, or nothing for no text. */
function quote(text) {
  const s = String(text ?? '').trim().replace(/\s+/g, ' ');
  return s ? `: "${cap(s, QUOTE_LIMIT)}"` : '';
}

/** Whether a context document is a text file: by its type, or by how its name ends. */
function isTextDocument({ name, type }) {
  const kind = String(type ?? '').split(';')[0].trim().toLowerCase();
  return kind.startsWith('text/') || kind === 'application/json' || /\.(md|txt|csv|json)$/i.test(String(name ?? ''));
}

/**
 * The project's context documents (`{ name, type, size, bytes }`, in the
 * order given) as they go to Claude: each one's name, type and size, and its
 * `text` read as UTF-8, cut to DOCUMENT_LIMIT, while DOCUMENTS_TOTAL_LIMIT
 * lasts. One that is not text, or that comes after the total is used up, has
 * no `text` and a `note` saying why.
 */
function documentsInput(docs) {
  let left = DOCUMENTS_TOTAL_LIMIT;
  return docs.map((d) => {
    const listed = { name: d.name, type: d.type, size: d.size };
    if (!isTextDocument(d)) return { ...listed, note: 'not a text file, so only its name is given.' };
    if (left <= 0) return { ...listed, note: 'left out: the documents before it used all the room for document text.' };
    const text = cap(Buffer.from(d.bytes).toString('utf8'), Math.min(DOCUMENT_LIMIT, left));
    left -= text.length;
    return { ...listed, text };
  });
}

/**
 * The tickets in `tickets` that are closed and were last changed within
 * RECENTLY_CLOSED_DAYS of `at` (a time in ms), newest first, at most
 * RECENTLY_CLOSED_LIMIT.
 */
export function recentlyClosedOf(tickets, at = Date.now()) {
  const since = at - RECENTLY_CLOSED_DAYS * 24 * 60 * 60 * 1000;
  return tickets
    .filter((t) => loopStatuses.TERMINAL_STATUSES.includes(t.status) && Date.parse(t.updatedAt) >= since)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, RECENTLY_CLOSED_LIMIT);
}

/**
 * What goes to Claude on standard input: the open tickets as JSON, each with
 * its id, name, status, priority, tags, topics (`topicsOf(id)` answers a
 * ticket's topic names), description and newest comments (`commentsOf(id)`
 * answers a ticket's comments, oldest first), long text cut; then the
 * project's own topic and tag names (SP-305), the only ones a suggestion
 * may name. A `type` asked for goes first, as `wantedType`; the asker's
 * `guidance`, when given, comes next; then the project's `docs`
 * (documentsInput) as `contextDocuments`, before `openTickets`. A map run's
 * input starts with `wantedShape: 'map'`. `leaveOutOperator`, only when
 * asked, follows the type. After `openTickets` comes
 * `recentlyClosed` (recentlyClosedOf): each one's id, name and `endedAs` (its
 * ending, or null) and nothing else, so the input stays small.
 */
export function ticketsInput(tickets, commentsOf = () => [], { topicsOf = () => [], topics = [], tags = [], type = null, guidance = '', docs = [], shape = null, recentlyClosed = [], leaveOutOperator = false } = {}) {
  const open = tickets.map((t) => ({
    id: t.id,
    name: t.name,
    status: t.status,
    priority: t.priority ?? null,
    tags: Array.isArray(t.tags) ? t.tags : [],
    topics: topicsOf(t.id),
    description: cap(t.description, TICKET_DESCRIPTION_LIMIT),
    recentComments: commentsOf(t.id).slice(-TICKET_COMMENTS).map((c) => ({ at: c.createdAt, body: cap(c.body, COMMENT_LIMIT) })),
  }));
  const closed = recentlyClosed.map((t) => ({ id: t.id, name: t.name, endedAs: t.outcome ?? null }));
  return `${JSON.stringify({ ...(shape === 'map' ? { wantedShape: 'map' } : {}), ...(type ? { wantedType: type } : {}), ...(leaveOutOperator ? { leaveOutOperator: true } : {}), ...(guidance ? { guidance } : {}), contextDocuments: documentsInput(docs), openTickets: open, recentlyClosed: closed, projectTopics: topics, projectTags: tags }, null, 2)}\n`;
}

/** The skill's steps (the text under its front matter), read from `file`. */
export function skillPrompt(file = SKILL_FILE) {
  const text = readFileSync(file, 'utf8');
  const steps = parseSkill(text)?.steps ?? text;
  return `${steps.trim()}\n\nThe open tickets follow as JSON on standard input.`;
}

/** Where a project's repository is copied from: GitHub, by its `owner/name`. */
export function githubSource(repo) {
  return `https://github.com/${repo}.git`;
}

/** The most characters the local model's whole prompt (steps, tickets and files) may hold. */
export const LOCAL_PROMPT_LIMIT = 60000;
/** The files part of the local prompt is not worth sending under this many characters. */
const LOCAL_FILES_MIN = 2000;
const LOCAL_RULES_LIMIT = 12000;
const LOCAL_PLAN_LIMIT = 16000;
const LOCAL_PATHS_LIMIT = 8000;
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', '.claude', 'dist', 'build', 'coverage']);

function readCapped(root, parts, limit) {
  try {
    // Resolve every link on the way (a symlinked folder too) and read only what stays inside the copy.
    const base = realpathSync(root);
    const real = realpathSync(join(root, ...parts));
    if (!real.startsWith(base + sep)) return null;
    if (!statSync(real).isFile()) return null;
    const text = readFileSync(real, 'utf8');
    return text.length > limit ? `${text.slice(0, limit)}\n[cut here: the file goes on]` : text;
  } catch {
    return null;
  }
}

/** The project's file paths (relative, `/`-separated, sorted), at most `limit` characters of them. */
function pathListing(root, limit) {
  const paths = [];
  let size = 0;
  const walk = (dir, prefix) => {
    if (size > limit) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      if (size > limit) return;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(e.name)) walk(join(dir, e.name), `${prefix}${e.name}/`);
      } else {
        paths.push(`${prefix}${e.name}`);
        size += prefix.length + e.name.length + 1;
      }
    }
  };
  walk(root, '');
  let out = '';
  for (const p of paths) {
    if (out.length + p.length + 1 > limit) return `${out}[more files not listed]\n`;
    out += `${p}\n`;
  }
  return out;
}

/**
 * What the local model reads in place of exploring: the copy's `CLAUDE.md`,
 * `docs/PLAN.md` when there is one, and the file paths, each capped, and the
 * whole cut to `budget` characters. Null when `budget` is too small to be
 * worth sending.
 */
export function localFilesText(root, budget) {
  if (budget < LOCAL_FILES_MIN) return null;
  const parts = [];
  const rules = readCapped(root, ['CLAUDE.md'], LOCAL_RULES_LIMIT);
  if (rules !== null) parts.push(`## CLAUDE.md\n${rules}`);
  const plan = readCapped(root, ['docs', 'PLAN.md'], LOCAL_PLAN_LIMIT);
  if (plan !== null) parts.push(`## docs/PLAN.md\n${plan}`);
  parts.push(`## File paths\n${pathListing(root, LOCAL_PATHS_LIMIT)}`);
  const text = parts.join('\n\n');
  return text.length > budget ? text.slice(0, budget) : text;
}

/** A time limit in words: "10-minute", or "2-second" for a short one. */
function limitText(ms) {
  return ms >= 60000 && ms % 60000 === 0 ? `${ms / 60000}-minute` : `${Math.max(1, Math.round(ms / 1000))}-second`;
}

/**
 * Run `command` with `args` in `cwd`, `input` on standard input, until
 * `deadline` (a time in ms). Resolves `{ code, stdout, stderr }`; rejects a
 * SuggestError `time-limit` when the deadline passes (once the process has
 * been stopped), and `not-found` when the command is not there.
 */
function runProcess(command, args, { cwd, input = '', deadline, limitMs, env, what, now }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      // In the tracker's own process group, not one of its own, so a tracker
      // restart (launchctl kickstart -k, every pull that changes it: SP-150)
      // stops a run going too instead of leaving it behind.
      child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      reject(new SuggestError('not-found', `${what} could not be started (${err.message}).`));
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    let timedOut = false;
    let killer = null;
    const stop = (signal) => {
      try { child.kill(signal); } catch { /* already gone */ }
    };
    const finish = (fn) => { if (!done) { done = true; clearTimeout(timer); clearTimeout(killer); fn(); } };
    // Past the deadline the process is asked to stop, then made to; the run
    // fails only once it has gone, so nothing is still writing in the temp
    // folder when it is removed.
    const timer = setTimeout(() => {
      timedOut = true;
      stop('SIGTERM');
      killer = setTimeout(() => stop('SIGKILL'), 2000);
    }, Math.max(0, deadline - now()));
    child.stdout.on('data', (d) => { if (stdout.length < MAX_OUTPUT) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < MAX_OUTPUT) stderr += d; });
    child.on('error', (err) => finish(() => reject(err.code === 'ENOENT'
      ? new SuggestError('not-found', `${what} was not found (no "${command}" on this machine).`)
      : new SuggestError('failed', `${what} could not be started (${err.message}).`))));
    // A stopped process may leave a pipe open behind it, so a timed-out run
    // ends when the process exits, not when its output closes.
    const tooLong = () => finish(() => reject(new SuggestError('time-limit', `${what} was still running when the ${limitText(limitMs)} limit for a run passed, so it was stopped.`)));
    child.on('exit', () => { if (timedOut) tooLong(); });
    child.on('close', (code) => (timedOut ? tooLong() : finish(() => resolve({ code, stdout, stderr }))));
    // A command that exits before reading its input is not an error here.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/**
 * Removes temp folders left by runs that cannot still be going: any
 * `spirality-suggest-*` folder in `tmpRoot` older than `olderThanMs`. A run
 * cut off by a tracker restart never reaches its own clean-up, so the next
 * run does it. Never throws: a folder it cannot remove is left for next time.
 */
export function sweepOldFolders({ tmpRoot = tmpdir(), olderThanMs = SUGGEST_TIME_LIMIT_MS + 60000, now = Date.now } = {}) {
  let names = [];
  try { names = readdirSync(tmpRoot); } catch { return []; }
  const removed = [];
  for (const name of names) {
    if (!name.startsWith(FOLDER_PREFIX)) continue;
    const path = join(tmpRoot, name);
    try {
      if (now() - statSync(path).mtimeMs < olderThanMs) continue;
      rmSync(path, { recursive: true, force: true });
      removed.push(path);
    } catch { /* left for next time */ }
  }
  return removed;
}

/**
 * One run: copy `repo`'s main into a fresh temp folder, run `claude` there
 * with the skill and `input` (ticketsInput) on standard input, and read its
 * answer. Resolves the suggestions, or with `shape: 'map'` the map; rejects a SuggestError with a plain
 * message. The temp folder is removed before it settles, either way.
 *
 * `claudeBin` is the command to run; `source(repo)` is where the copy comes
 * from (GitHub unless a test says otherwise); `timeLimitMs` covers the
 * whole run; `onFolder(path)` is told the temp folder (for tests).
 * `known` (suggestKnown) is what the answer's tickets, topics and tags are
 * checked against. `claudeToken` is the long-lived sign-in
 * (titleSuggest.mjs's CLAUDE_TOKEN_VAR) for Claude's environment only,
 * never the copy's; null runs Claude on the machine's own sign-in as before.
 */
export async function runSuggest({ repo, input, known = null, claudeBin = 'claude', source = githubSource, timeLimitMs = SUGGEST_TIME_LIMIT_MS, skillFile = SKILL_FILE, tmpRoot = tmpdir(), env = process.env, claudeToken = null, type = null, shape = null, leaveOutOperator = false, now = Date.now, onFolder = () => {}, local = null, fetchImpl, log = () => {} }) {
  if (!repo) throw new SuggestError('no-repo', 'this project has no GitHub repository set, so there is nothing to read; set one on its Edit Project page.');
  const deadline = now() + timeLimitMs;
  const prompt = skillPrompt(skillFile);
  sweepOldFolders({ tmpRoot, olderThanMs: timeLimitMs + 60000, now });
  const folder = mkdtempSync(join(tmpRoot, FOLDER_PREFIX));
  onFolder(folder);
  try {
    const copy = join(folder, 'project');
    // Never asks for a password: a repository that needs one fails at once.
    const gitEnv = { ...env, GIT_TERMINAL_PROMPT: '0' };
    const git = await runProcess('git', ['clone', '--quiet', '--depth', '1', '--single-branch', '--branch', 'main', source(repo), copy], { cwd: folder, deadline, limitMs: timeLimitMs, env: gitEnv, what: 'Copying the project', now });
    if (git.code !== 0) throw new SuggestError('copy-failed', `the project's main branch could not be copied from ${repo}${quote(git.stderr)}.`);
    const read = (text) => (shape === 'map' ? readMap(text, known) : readSuggestions(text, known, type, { leaveOutOperator }));
    if (local?.url) {
      // The model cannot open files, so the reading goes into its prompt, whole prompt under the cap.
      const budget = LOCAL_PROMPT_LIMIT - prompt.length - input.length - 200;
      const files = localFilesText(copy, budget);
      const attempt = files === null
        ? { reason: 'too-big' }
        : await localFirst({ system: prompt, input: `You have no tools and cannot open files: cite only the files given here.\n\nThe project's files, read for you:\n\n${files}\n\nThe tickets, as JSON:\n${input}`, read }, { config: { ...local, timeoutMs: Math.max(1, Math.min(local.timeoutMs ?? Infinity, deadline - now())) }, fetchImpl });
      log(answeredLine('suggest-next', attempt));
      if (attempt.value !== undefined) return attempt.value;
    } else {
      log(answeredLine('suggest-next', { reason: 'not-configured' }));
    }
    const claude = await runProcess(claudeBin, claudeArgs(prompt), { cwd: copy, input, deadline, limitMs: timeLimitMs, env: claudeEnv(claudeToken, env), what: 'Claude', now }).catch((err) => {
      if (err.code === 'not-found') throw new SuggestError('not-found', `Claude was not found on this machine (no "${claudeBin}"); install Claude Code there, or set ${CLAUDE_BIN_SETTING} to where it is.`);
      throw err;
    });
    if (claude.code !== 0) throw new SuggestError('claude-failed', `Claude stopped with exit ${claude.code}${quote(hideToken(claude.stderr || claude.stdout, claudeToken))}.`);
    return read(hideToken(claude.stdout, claudeToken));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Keeps at most one run per project going. `start(project)` begins one
 * (or answers the run already going) and returns it at once:
 * `{ id, state: 'running', at }`. `latest(slug)` answers the run going, or
 * the latest finished one from the store, `{ state, suggestions?, message?,
 * at }`, or null when none was ever asked for. `start(project, type)` asks for
 * one type of task, and both answers then carry that `type`; a third
 * argument is the asker's guidance, carried the same way, and a fourth,
 * `'map'`, asks for a map: its answers carry `shape: 'map'`, and a finished
 * one `map` in place of `suggestions`. A fifth, true, leaves out the
 * operator's own steps; the answers then carry `leaveOutOperator: true`.
 *
 * `run(options)` is runSuggest (tests swap it); `inputOf(project)` builds
 * the tickets' input: the text, or `{ input, known }` (SP-305) with what the
 * answer is checked against; a finished run is saved with
 * `store.saveNextSuggestions` and read with `store.nextSuggestions`.
 */
export function createSuggester({ store, inputOf, run = runSuggest, options = {}, log = () => {}, now = () => new Date().toISOString() }) {
  const going = new Map();
  let counter = 0;

  function start(project, type = null, guidance = '', shape = null, leaveOutOperator = false) {
    const left = leaveOutOperator ? { leaveOutOperator: true } : {};
    const map = shape === 'map';
    const already = going.get(project.slug);
    if (already) return { ...already.run, already: true };
    counter += 1;
    const entry = { run: { id: `${project.slug}-${Date.now()}-${counter}`, state: 'running', at: now(), ...(type ? { type } : {}), ...(guidance ? { guidance } : {}), ...(map ? { shape } : {}), ...left } };
    going.set(project.slug, entry);
    log(`suggest-next: started run ${entry.run.id} for ${project.slug}`);
    entry.done = (async () => {
      let outcome;
      try {
        const given = inputOf(project, type, guidance, shape, leaveOutOperator);
        const { input, known = null } = typeof given === 'string' ? { input: given } : given;
        const answer = await run({ ...options, repo: project.repo, input, known, ...(type ? { type } : {}), ...(map ? { shape } : {}), ...left });
        outcome = { state: 'done', ...(map ? { suggestions: null, map: answer } : { suggestions: answer }), message: null };
      } catch (err) {
        outcome = { state: 'failed', suggestions: null, message: err instanceof SuggestError ? err.message : `the run failed (${err?.message ?? err}).` };
      }
      try {
        store.saveNextSuggestions({ project: project.slug, ...outcome, type, guidance: guidance || null, ...(map ? { shape } : {}), ...left, at: now() });
      } catch (err) {
        log(`suggest-next: run ${entry.run.id} for ${project.slug} finished ${outcome.state} but could not be kept (${err.message}).`);
      }
      going.delete(project.slug);
      const gave = outcome.map ? ' with a map' : ` with ${outcome.suggestions?.length} suggestions`;
      log(`suggest-next: run ${entry.run.id} for ${project.slug} ${outcome.state}${outcome.message ? `: ${outcome.message}` : gave}`);
      return outcome;
    })();
    return { ...entry.run };
  }

  function latest(slug) {
    const g = going.get(slug);
    if (g) return { ...g.run };
    const kept = store.nextSuggestions(slug);
    if (!kept) return null;
    const out = { id: kept.id, state: kept.state, at: kept.at };
    if (kept.suggestions) out.suggestions = kept.suggestions;
    if (kept.shape) out.shape = kept.shape;
    if (kept.map) out.map = kept.map;
    if (kept.message) out.message = kept.message;
    if (kept.type) out.type = kept.type;
    if (kept.guidance) out.guidance = kept.guidance;
    if (kept.leaveOutOperator) out.leaveOutOperator = true;
    return out;
  }

  /** The run going for `slug`, as a promise of its outcome, or null (for tests and a clean shutdown). */
  function settled(slug) {
    return going.get(slug)?.done ?? null;
  }

  return { start, latest, settled };
}
