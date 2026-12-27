/**
 * Why one Queued ticket waits on another (SP-780), worked out for the
 * Console's link icons from what the two tickets already say, never guessed.
 * Pure: pageData.mjs consoleOf reads the store and passes tickets in.
 *
 * A link's `why` is a list of plain sentences, in this order, each only when
 * it applies:
 *   1. the ticket's own explanation: the paragraph directly under its
 *      `Waits on:` line, less a "hand-run session only" line;
 *   2. "Both are parts of one request, <id>.", from their `Sliced from` lines;
 *   3. the files both will change (lib/fileHold.js readLikelyFiles), unless
 *      the ticket's own explanation already names them.
 * An empty list means the tickets do not say why; the page then says so.
 */
import waitsOnLine from '../lib/waitsOn.js';
import fileHold from '../lib/fileHold.js';

/** How many shared files a reason names before "and N more". */
export const WHY_FILES_SHOWN = 3;

const WAITS_LINE_RE = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+)?[*_]{0,2}waits on:/i;
// A line that starts the next declaration or heading: the explanation stops before it.
const NEXT_LINE_RE = /^[ \t]*(?:#{1,6}[ \t]|(?:[-*+][ \t]+)?[*_]{0,2}(?:likely files|sliced from|waits on):)/i;
// A code fence line (``` or ~~~, with or without a language): never part of a reason.
const FENCE_RE = /^[ \t]*(?:`{3,}|~{3,})/;
const SLICED_FROM_RE = /^[ \t]*Sliced from\s+([A-Za-z]+-\d+)\b/im;

const descriptionOf = (ticket) => String(waitsOnLine.waitsOnText(ticket) ?? '');

/**
 * The paragraph directly under the `Waits on:` line that names `targetId`
 * (the first such line when no id is given or none names it), as one line of
 * text, or '' when there is none. Blank lines between are skipped; a heading,
 * another declaration or a code fence line ends it or is left out. A
 * "hand-run session only" line is left out of it.
 */
export function explanationUnder(description, targetId = '') {
  const lines = String(description ?? '').split(/\r?\n/);
  const starts = lines.flatMap((l, n) => (WAITS_LINE_RE.test(l) ? [n] : []));
  if (!starts.length) return '';
  const want = String(targetId ?? '').toLowerCase();
  const at = (want && starts.find((n) => waitsOnLine.waitsOn(lines[n]).includes(want))) ?? starts[0];
  let i = at + 1;
  while (i < lines.length && !lines[i].trim()) i++;
  const kept = [];
  for (; i < lines.length && lines[i].trim(); i++) {
    if (NEXT_LINE_RE.test(lines[i])) break;
    if (FENCE_RE.test(lines[i])) continue;
    if (waitsOnLine.handRunOnly(lines[i])) continue;
    kept.push(lines[i].trim());
  }
  return kept.join(' ');
}

/** The ticket id a description says it was `Sliced from`, upper-cased, or ''. */
export function slicedFromOf(description) {
  return SLICED_FROM_RE.exec(String(description ?? ''))?.[1].toUpperCase() ?? '';
}

/** The request two tickets are both parts of, as an id, or '' (one slicing the other counts). */
export function sharedRequest(a, b) {
  const from = slicedFromOf(descriptionOf(a));
  const other = slicedFromOf(descriptionOf(b));
  const ida = String(a?.id ?? '').toUpperCase();
  const idb = String(b?.id ?? '').toUpperCase();
  if (from && (from === other || from === idb)) return from;
  if (other && other === ida) return other;
  return '';
}

/** The files both tickets name (their likely files), in the first ticket's order. */
export function sharedFiles(a, b) {
  const theirs = new Set(fileHold.readLikelyFiles(descriptionOf(b)).files);
  return fileHold.readLikelyFiles(descriptionOf(a)).files.filter((f) => theirs.has(f));
}

/** "a, b, c and 2 more" from a list of names. */
function namesOf(files) {
  const shown = files.slice(0, WHY_FILES_SHOWN);
  const more = files.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

/** Why `waiter` waits on `other`, a list of sentences (see the top of this file). */
export function whyOf(waiter, other) {
  const why = [];
  const explanation = explanationUnder(descriptionOf(waiter), other?.id);
  if (explanation) why.push(explanation);
  const request = sharedRequest(waiter, other);
  if (request) why.push(`Both are parts of one request, ${request}.`);
  const files = sharedFiles(waiter, other);
  if (files.length && !files.every((f) => explanation.includes(f))) {
    why.push(`Both change the same files, so they are built one after the other: ${namesOf(files)}.`);
  }
  return why;
}

/**
 * The links of one Queued ticket still to finish, for its answer's
 * `waitsFor`: `[{ id, name, status, why }]`, one per ticket its `Waits on:`
 * line names that is not closed. `lookup(id)` gives `{ ticket, visible }` or
 * null when the store has no such ticket. A ticket in a project the reader
 * may not see is given by id alone (no name, stage or reason); one that
 * cannot be read the same, with `unreadable: true`. `stageOf` spells a
 * ticket's status the way the page does; `closed` says a status is finished.
 */
export function waitsForOf(waiter, { lookup, stageOf, closed }) {
  const out = [];
  for (const raw of waitsOnLine.waitsOn(descriptionOf(waiter))) {
    const found = lookup(raw);
    if (!found) { out.push({ id: raw.toUpperCase(), name: null, status: null, why: [], unreadable: true }); continue; }
    if (closed(found.ticket.status)) continue;
    if (!found.visible) { out.push({ id: found.ticket.id, name: null, status: null, why: [] }); continue; }
    out.push({ id: found.ticket.id, name: found.ticket.name, status: stageOf(found.ticket.status), why: whyOf(waiter, found.ticket) });
  }
  return out;
}
