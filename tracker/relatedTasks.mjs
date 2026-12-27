/**
 * Related Tasks (SP-778): the Add Task box's right column. Given the words
 * being typed, or the ticket being viewed, the tasks that relate to them,
 * most related first, each with the one reason that put it there.
 *
 * Pure: no store, no network, no AI. Plain word matching on what the tracker
 * already holds. The order, in words:
 *
 *   1. Series first. Tickets linked to the one in question: sliced from the
 *      same request (conflictReport's familyKeys) or joined by a `Waits on:`
 *      line in either direction, followed along the whole chain (a loop in it
 *      is visited once). A ticket id in typed words puts that ticket
 *      ("Mentioned") and its series first.
 *   2. Then the rest of the picked project, by a score adding up: shared
 *      words (rare ones count more, a word in a title more than one in a
 *      body), shared files, a shared tag or topic, the same type, and being
 *      filed around the same time. Words and files weigh most; type and time
 *      are light and mostly settle ties. Only a ticket sharing something is
 *      listed.
 *
 * Every weight is a named constant below.
 */
import fileHold from '../lib/fileHold.js';
import waitsOnLib from '../lib/waitsOn.js';
import { wordsOf } from './projectGuess.mjs';
import { familyKeys, slicedFromIds } from './conflictReport.mjs';

const { readLikelyFiles } = fileHold;
const { waitsOn } = waitsOnLib;

/** How many tasks the column lists. */
export const RELATED_MOST = 7;
/** Typed words relate only once this many of them count. */
export const MIN_TYPED_WORDS = 2;
/** What one shared word is worth, times its rarity (see rarity), doubled for a word in a title. */
export const WORD_WEIGHT = 1;
export const TITLE_FACTOR = 2;
/** A word used by more than this share of the pool says nothing and is left out. */
export const COMMON_SHARE = 0.25;
/** One shared file (times its rarity), and the most files that count. */
export const FILE_WEIGHT = 2;
export const FILES_COUNTED = 4;
/** One shared tag, one shared topic. */
export const TAG_WEIGHT = 1.5;
export const TOPIC_WEIGHT = 1.5;
/** The same type, when both are known: light. */
export const TYPE_WEIGHT = 0.4;
/** Filed around the same time: full within FULL_DAYS, fading to none at NONE_DAYS; light. */
export const TIME_WEIGHT = 0.4;
export const FULL_DAYS = 7;
export const NONE_DAYS = 30;
/** The characters of a spec's body read when it has no Asked or Brief section. */
export const BODY_FALLBACK = 600;

const DAY_MS = 86400000;
const ID_RE = /\b([A-Za-z][A-Za-z0-9]{0,9}-\d+)\b/g;

/** The text of a `## <heading>` section (up to the next `##` heading), or ''. */
function sectionOf(description, heading) {
  const m = new RegExp(`^##\\s*${heading}\\s*\\n([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'im').exec(String(description ?? ''));
  return m ? m[1] : '';
}

/**
 * The words a filed ticket is read by: its title, the words under `## Asked`
 * and its `## Brief`, never the whole spec (every spec shares its headings and
 * boilerplate). A ticket with neither section is read by its first lines.
 */
export function ticketText(ticket) {
  const body = `${sectionOf(ticket.description, 'Asked')}\n${sectionOf(ticket.description, 'Brief')}`.trim();
  return { title: String(ticket.name ?? ''), body: body || String(ticket.description ?? '').slice(0, BODY_FALLBACK) };
}

/** How much a thing used by `df` of `n` tickets is worth: rarer is more (always > 0). */
const rarity = (df, n) => Math.log(1 + n / Math.max(1, df));

/** The files a ticket is likely to change: its own line, plus its open pull request's recorded files. */
function filesOf(ticket, prFilesByTicket) {
  return new Set([...readLikelyFiles(ticket.description ?? '').files, ...(prFilesByTicket.get(ticket.id) ?? [])]);
}

/** The ids of the tickets linked to each ticket: a Waits on: line either way, or a shared family key. Upper-case ids. */
function seriesLinks(tickets) {
  const links = new Map(tickets.map((t) => [t.id.toUpperCase(), new Set()]));
  const join = (a, b) => { if (a !== b && links.has(a) && links.has(b)) { links.get(a).add(b); links.get(b).add(a); } };
  const sliced = slicedFromIds(tickets);
  const byKey = new Map();
  for (const t of tickets) {
    const id = t.id.toUpperCase();
    for (const w of waitsOn(t.description ?? '')) join(id, w.toUpperCase());
    for (const key of familyKeys(t, sliced)) {
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(id);
    }
  }
  for (const ids of byKey.values()) for (const other of ids) join(ids[0], other);
  return links;
}

/** Every ticket reachable from `seeds` through `links`, nearest first, seeds excluded. Each visited once, so a loop ends. */
function seriesFrom(seeds, links) {
  const seen = new Set(seeds);
  const out = [];
  let frontier = [...seeds];
  while (frontier.length) {
    const next = [];
    for (const id of frontier) {
      for (const other of [...(links.get(id) ?? [])].sort((a, b) => numberOf(a) - numberOf(b))) {
        if (seen.has(other)) continue;
        seen.add(other);
        out.push(other);
        next.push(other);
      }
    }
    frontier = next;
  }
  return out;
}

const numberOf = (id) => Number(/(\d+)$/.exec(id)?.[1] ?? 0);

/**
 * The related tasks.
 *
 * @param {object} input
 * @param {Array<object>} input.tickets every ticket the person may see (store tickets, each with `projectName`)
 * @param {Map<string, Array<{name: string}>>} [input.topics] ticket id to its topics
 * @param {Array<{ticket: string, files: string[]}>} [input.prFiles] open pull requests' recorded files
 * @param {string|null} [input.project] the picked project's slug; null for every project
 * @param {string} [input.name] the title being typed
 * @param {string} [input.description] the description being typed
 * @param {string|null} [input.ticket] the ticket being viewed
 * @param {number} [input.now] ms, for "filed around the same time"
 * @returns {{ basis: 'words'|'ticket'|'none', rows: Array<{ id, name, status, project, projectName, reason }> }}
 */
export function relatedTasks({ tickets, topics = new Map(), prFiles = [], project = null, name = '', description = '', ticket = null, now = Date.now(), most = RELATED_MOST }) {
  const byId = new Map(tickets.map((t) => [t.id.toUpperCase(), t]));
  const viewed = ticket ? byId.get(String(ticket).toUpperCase()) ?? null : null;
  const typed = `${name ?? ''}\n${description ?? ''}`;
  const typedWords = wordsOf(typed);
  // A ticket id in the typed words is something to relate to, even with few other words.
  const mentioned = [];
  for (const m of typed.matchAll(ID_RE)) {
    const id = m[1].toUpperCase();
    if (byId.has(id) && !mentioned.includes(id)) mentioned.push(id);
  }
  const basis = typedWords.size >= MIN_TYPED_WORDS || mentioned.length ? 'words' : viewed ? 'ticket' : 'none';
  if (basis === 'none') return { basis, rows: [] };

  const prFilesByTicket = new Map();
  for (const r of prFiles) prFilesByTicket.set(r.ticket, [...(prFilesByTicket.get(r.ticket) ?? []), ...r.files]);

  // What the question is made of: the typed words, or the viewed ticket's.
  const subject = basis === 'words'
    ? { titleWords: wordsOf(name), words: typedWords, files: new Set(readLikelyFiles(description ?? '').files), tags: new Set(), topics: new Set(), type: null, at: now }
    : (() => {
      const text = ticketText(viewed);
      return {
        titleWords: wordsOf(text.title),
        words: new Set([...wordsOf(text.title), ...wordsOf(text.body)]),
        files: filesOf(viewed, prFilesByTicket),
        tags: new Set(viewed.tags ?? []),
        topics: new Set((topics.get(viewed.id) ?? []).map((t) => t.name)),
        type: viewed.type ?? null,
        at: Date.parse(viewed.createdAt) || now,
      };
    })();

  const self = viewed ? viewed.id.toUpperCase() : null;
  const reasons = new Map();
  const order = [];
  const add = (id, reason) => {
    if (id === self || reasons.has(id) || !byId.has(id)) return;
    reasons.set(id, reason);
    order.push(id);
  };

  // 1. Series first: tickets named in the typed words, then every ticket linked to the subject.
  const links = seriesLinks(tickets);
  const seeds = [];
  if (basis === 'words') {
    for (const id of mentioned) { seeds.push(id); add(id, 'Mentioned'); }
  } else if (viewed) {
    // The ticket's own series only leads when the ticket is what the list relates to, never when words are typed.
    seeds.push(self);
  }
  for (const id of seriesFrom(seeds, links)) add(id, 'Same series');

  // 2. The rest of the picked project, by score.
  const pool = tickets.filter((t) => project == null || t.project === project);
  const n = Math.max(1, pool.length);
  const read = new Map(pool.map((t) => {
    const text = ticketText(t);
    return [t.id, { title: wordsOf(text.title), words: new Set([...wordsOf(text.title), ...wordsOf(text.body)]), files: filesOf(t, prFilesByTicket) }];
  }));
  const wordDf = new Map();
  const fileDf = new Map();
  for (const r of read.values()) {
    for (const w of r.words) wordDf.set(w, (wordDf.get(w) ?? 0) + 1);
    for (const f of r.files) fileDf.set(f, (fileDf.get(f) ?? 0) + 1);
  }
  const scored = [];
  for (const t of pool) {
    const id = t.id.toUpperCase();
    if (id === self || reasons.has(id)) continue;
    const r = read.get(t.id);
    const parts = { 'Same files': 0, 'Similar words': 0, 'Same tag': 0, 'Same topic': 0, 'Same type': 0, 'Filed near the same time': 0 };
    for (const w of subject.words) {
      if (!r.words.has(w)) continue;
      const df = wordDf.get(w) ?? 1;
      if (df / n > COMMON_SHARE && n > 8) continue;
      parts['Similar words'] += WORD_WEIGHT * rarity(df, n) * (r.title.has(w) && subject.titleWords.has(w) ? TITLE_FACTOR : r.title.has(w) || subject.titleWords.has(w) ? 1.5 : 1);
    }
    const shared = [...subject.files].filter((f) => r.files.has(f)).slice(0, FILES_COUNTED);
    for (const f of shared) parts['Same files'] += FILE_WEIGHT * rarity(fileDf.get(f) ?? 1, n);
    parts['Same tag'] = TAG_WEIGHT * (t.tags ?? []).filter((x) => subject.tags.has(x)).length;
    parts['Same topic'] = TOPIC_WEIGHT * (topics.get(t.id) ?? []).filter((x) => subject.topics.has(x.name)).length;
    if (subject.type && t.type && subject.type === t.type) parts['Same type'] = TYPE_WEIGHT;
    const days = Math.abs(subject.at - (Date.parse(t.createdAt) || 0)) / DAY_MS;
    parts['Filed near the same time'] = TIME_WEIGHT * Math.max(0, Math.min(1, (NONE_DAYS - days) / (NONE_DAYS - FULL_DAYS)));
    const score = Object.values(parts).reduce((a, b) => a + b, 0);
    if (score <= 0) continue;
    const [reason] = Object.entries(parts).sort((a, b) => b[1] - a[1])[0];
    scored.push({ id, score, reason, at: Date.parse(t.createdAt) || 0 });
  }
  scored.sort((a, b) => b.score - a.score || b.at - a.at || numberOf(b.id) - numberOf(a.id));
  for (const s of scored) add(s.id, s.reason);

  return {
    basis,
    rows: order.slice(0, most).map((id) => {
      const t = byId.get(id);
      return { id: t.id, name: t.name, status: t.status, project: t.project, projectName: t.projectName ?? t.project, reason: reasons.get(id) };
    }),
  };
}
