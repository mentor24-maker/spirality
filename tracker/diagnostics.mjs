/**
 * The Reporting page's Diagnostics section: Alerts Needing You. Everything is
 * read from records the tracker already keeps, across every project the
 * reader can see; nothing is checked live and nothing is written or sent.
 *
 * Which tickets are the reader's move is not decided here: it is
 * pageData.waitingFor, the same answer the bell and Waiting on You show, so
 * the list cannot drift from them. A source that cannot be read is named in
 * `unread`, never counted as having nothing in it.
 */
import busFallback from '../lib/busFallback.js';
import trackerBus from '../lib/trackerBus.js';
import { waitingFor } from './pageData.mjs';
import { visibleProjects } from './pageData-common.mjs';
import { cardAsk } from './web/render.mjs';

const { isTeamChatTask } = busFallback;
const { isAlarmPost, postMessage } = trackerBus;

/** How far back an alarm on a Team chat is still listed. */
const ALARM_WINDOW_MS = 24 * 60 * 60_000;

/** When `ticket` entered the status it is in now: its newest move there, or its filing. */
function enteredAt(store, ticket) {
  const move = store.listEvents(ticket.id).filter((e) => e.field === 'status' && e.to === ticket.status).at(-1);
  return move?.at ?? store.getTicket(ticket.id).createdAt;
}

/**
 * The `Your move:` line of the ticket's newest operator card, without the
 * label, or "Open the ticket" when there is no card or its ask names no
 * move. A card is a loop's: one a person pasted into a comment is not read.
 */
function moveOf(store, ticketId) {
  for (const comment of store.listComments(ticketId).reverse()) {
    if (store.getActor(comment.author)?.kind === 'human') continue;
    const ask = cardAsk(comment.body);
    if (ask == null) continue;
    const last = ask.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
    const move = /^\**\s*Your move:\s*\**\s*((?:Merge|Close|Reply)\b.*)$/i.exec(last);
    return move ? move[1].replace(/\*+\s*$/, '').trim() : 'Open the ticket';
  }
  return 'Open the ticket';
}

/** The tickets that are the reader's move, and the ones the verdict cannot decide. */
function ticketAlerts(store, { viewerId, only, pipeline, prStates }) {
  const { waiting, unsure } = waitingFor(store, viewerId, { only, pipeline, prStates });
  const row = (t, action) => ({
    project: t.projectName,
    what: `${t.id} ${t.name}`,
    since: enteredAt(store, t),
    action,
    link: `/t/${encodeURIComponent(t.id)}`,
  });
  return [
    ...waiting.map((t) => row(t, moveOf(store, t.id))),
    ...unsure.map((t) => row(t, 'Cannot tell')),
  ];
}

/** Every alarm posted on a Team chat in the last 24 hours, newest first. */
function alarmAlerts(store, { only, now }) {
  const rows = [];
  for (const project of visibleProjects(store, only)) {
    for (const ticket of store.listTickets(project.slug).filter(isTeamChatTask)) {
      for (const comment of store.listComments(ticket.id)) {
        if (now - Date.parse(comment.createdAt) > ALARM_WINDOW_MS || !isAlarmPost(comment.body)) continue;
        rows.push({
          project: project.name,
          what: postMessage(comment.body).split('\n')[0].trim(),
          since: comment.createdAt,
          action: 'Read it on Team chat',
          link: `/t/${encodeURIComponent(ticket.id)}`,
        });
      }
    }
  }
  return rows.sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
}

/**
 * The alerts for one reader: `{ rows, unread }`. Each row is `{ project,
 * what, since, action, link }`, `since` in ISO; `unread` names each source
 * that could not be read. `only`, `pipeline` and `prStates` are what
 * waitingFor takes for the bell; `log` gets why a source failed.
 */
export function alertsOf(store, { viewerId, only = null, pipeline = null, prStates = null, now = Date.now(), log = () => {} }) {
  const rows = [];
  const unread = [];
  const sources = [
    ['tickets waiting on you', () => ticketAlerts(store, { viewerId, only, pipeline, prStates })],
    ['Team chat alarms', () => alarmAlerts(store, { only, now })],
  ];
  for (const [source, read] of sources) {
    try {
      rows.push(...read());
    } catch (err) {
      log(`diagnostics: ${source} could not be read (${err.message}).`);
      unread.push(source);
    }
  }
  return { rows, unread };
}
