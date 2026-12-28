/**
 * The hand-over email (docs/TRACKER_MVP.md, "How he hears about a
 * hand-over"; Dane's decision, 2026-10-26): when a ticket enters one of the
 * operator's two statuses, one email goes out naming the ticket, its
 * project, the card's ask and a link to the ticket's page.
 *
 * The rules this module keeps:
 *
 *  - **One email per hand-over, never two.** A hand-over is one status
 *    change into the operator's lane, and a change has its own ticket
 *    version, so `<ticket>@<version>` names it. A key that was sent is never
 *    sent again, and a ticket holds at most one unsent hand-over: a newer one
 *    replaces the older.
 *  - **A move between machine statuses sends nothing.** Neither does a
 *    change that leaves the status alone.
 *  - **A failed send never fails the move.** The server answers the caller
 *    first and only then tells this module; a send that throws is logged and
 *    kept, and tried again on the next change the tracker writes. A kept one
 *    whose ticket has left the operator's lane by then is dropped: he has
 *    already answered it.
 *  - **Sends happen one at a time** on each channel, so two writes arriving
 *    together cannot both retry the same kept email. The email and the text
 *    each have their own queue, so a slow one never holds up the other.
 *
 * **Off unless the project turns it on** (Dane, SP-488, 2026-12-01: "I
 * never check them. I am just checking the web list throughout the day").
 * Each project has a Hand-Over Email switch on its Edit Project page, off
 * for every project until he checks it. A hand-over in a project with the
 * switch off sends no email and keeps none to send later; the list on the
 * page is how he hears of it. The text and the bus alarm below do not read
 * the switch.
 *
 * **Where it goes.** To the ticket's project's alert email when the project
 * has one (its Edit project page), else to TRACKER_NOTIFY_TO, the tracker's
 * default address. The log line says which of the two, never the address. A
 * project switched on with neither gets none, said once in the log until it
 * has one.
 *
 * The mail service itself is a `send({ to, subject, text })` function handed
 * in, which resolves when the service accepted the message and throws when
 * it did not. Tests hand in a fake. The real one is Resend (Dane's choice,
 * 2026-10-28): `resendSender` makes it, and `mailSettingsFromEnv` builds it
 * from RESEND_API_KEY, which lives in Doppler, with TRACKER_NOTIFY_TO, the
 * default address, beside it when Doppler has one. With no key the email is
 * off, said once in the server's log (`handOverEmailLine`). The
 * key stays inside the sender; a log line here carries only a ticket id, a
 * status and the service's error message, with the key cut out of it.
 *
 * **The text** (SP-114) is a second channel beside the email, with the same
 * rules and its own record of what it sent and kept, so one failing never
 * stops or repeats the other. It goes to the project's alert phone through
 * Messages on this Mac (`imessageSender` below); a project with no alert
 * phone gets none.
 *
 * **The bus alarm** (Dane's choice D on the bus ticket) rides the text: a comment starting `ALARM:` on
 * a "Team chat" ticket goes to that ticket's project's alert phone, with its
 * own record (createAlarmChannel below). There is no alarm email.
 *
 * What is kept between tries lives in memory: a restart of the server drops
 * an unsent email or text. The page's waiting count is the backstop for that.
 */
import { existsSync } from 'node:fs';
import waitingOnOperator from '../lib/waitingOnOperator.js';
import { cardAsk } from './web/render.mjs';
import busFallback from '../lib/busFallback.js';
import trackerBus from '../lib/trackerBus.js';

const { isTeamChatTask } = busFallback;
const { isAlarmPost, alarmText, postMessage } = trackerBus;

const { OPERATOR_LANE } = waitingOnOperator;

/** A status as the contract writes it: "needs your input" -> "Needs your input". */
const statusName = (s) => String(s ?? '').replace(/^./, (c) => c.toUpperCase());

/** One line, for a subject: a newline in a ticket name must not reach a mail header. */
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** True when `status` is one of the operator's two. */
export function isHandOverStatus(status) {
  return OPERATOR_LANE.includes(status);
}

/** The ask on the newest comment that carries an operator card, or null. */
export function newestAsk(comments) {
  for (let i = comments.length - 1; i >= 0; i -= 1) {
    const ask = cardAsk(comments[i].body);
    if (ask) return ask;
  }
  return null;
}

/** The email for one hand-over: `{ subject, text }`. `pageUrl` is the tracker's address as Dane opens it. */
export function handOverEmail({ ticket, projectName, ask, pageUrl }) {
  const link = `${String(pageUrl).replace(/\/+$/, '')}/t/${encodeURIComponent(ticket.id)}`;
  return {
    subject: oneLine(`Waiting on you: ${ticket.name}`),
    text: [
      ticket.name,
      '',
      `Project: ${projectName}`,
      `Status:  ${statusName(ticket.status)}`,
      `Needed:  ${ask ?? '(no question card on the ticket; open it to see why it is yours)'}`,
      '',
      `Open it: ${link}`,
      '',
    ].join('\n'),
  };
}

/**
 * The text for one hand-over: two lines, the ticket id and name, then the
 * phone page's link to its ask (`/mlist?ticket=<id>`, encoded as the phone
 * page's own links are). The question itself is read on the page the link
 * opens, never in the text.
 */
export function handOverText({ ticket, pageUrl }) {
  const base = String(pageUrl).replace(/\/+$/, '');
  const phoneLink = `${base}/mlist?${new URLSearchParams({ ticket: ticket.id })}`;
  return [
    `Waiting on you: ${ticket.id} ${oneLine(ticket.name)}`,
    phoneLink,
  ].join('\n');
}

/**
 * One channel of the notifier (the email, or the text): its own record of
 * what it sent and what it keeps, and its own queue, so one channel failing
 * or hanging never stops, delays or repeats the other. `deliver(ticket,
 * project)` sends one hand-over and resolves to the words the log line ends
 * with ("to TRACKER_NOTIFY_TO"), throws when the service refused, or
 * resolves to null when this project cannot get one (a text to a project
 * with no alert phone), and then the hand-over is dropped rather than kept.
 * `wants(ticket)` (default: always) says whether a new hand-over is kept at
 * all: false for an email in a project whose switch is off.
 *
 * `retryMs` (0: the next change) is how long a kept hand-over waits before
 * it is tried again, doubling with each failed try up to `maxRetryMs`. A
 * write to the kept ticket itself tries it again at once.
 */
function createChannel({ kind, store, deliver, log, wants = () => true, retryMs = 0, maxRetryMs = retryMs, now = Date.now }) {
  const sent = new Set();
  /** ticket id -> the one unsent hand-over it holds: `{ key, attempts, notBefore }`. */
  const pending = new Map();
  let queue = Promise.resolve();
  /** A flush queued and not yet started: a write arriving meanwhile joins it rather than queueing another. */
  let waiting = null;

  const waitFor = (attempts) => (retryMs > 0 ? Math.min(retryMs * 2 ** (attempts - 1), maxRetryMs) : 0);
  const whenAgain = (ms) => (ms > 0
    ? `It is tried again in ${ms >= 60_000 ? `${Math.round(ms / 60_000)} minute(s)` : `${Math.round(ms / 1000)} second(s)`}, or at once on that ticket's next change.`
    : 'It is tried again on the next change.');

  async function trySend(ticketId) {
    const wanted = pending.get(ticketId);
    if (!wanted || wanted.notBefore > now()) return;
    const ticket = store.getTicket(ticketId);
    if (!ticket || !isHandOverStatus(ticket.status)) {
      pending.delete(ticketId);
      log(`hand-over ${kind} dropped: ${ticketId} is no longer waiting on the operator (it is "${ticket?.status ?? 'gone'}").`);
      return;
    }
    const project = store.getProject(ticket.project);
    wanted.attempts += 1;
    let where;
    try {
      where = await deliver(ticket, project, wanted);
    } catch (err) {
      const ms = waitFor(wanted.attempts);
      wanted.notBefore = now() + ms;
      log(`hand-over ${kind} NOT sent: ${ticketId} (${ticket.status}) ${err?.where ?? ''}${err?.where ? ', ' : ''}try ${wanted.attempts}: ${err?.message ?? err}. ${whenAgain(ms)}`);
      return;
    }
    if (pending.get(ticketId) === wanted) pending.delete(ticketId);
    if (where == null) return;
    sent.add(wanted.key);
    log(`hand-over ${kind} sent: ${ticketId} (${ticket.status}) ${where}.`);
  }

  async function flush() {
    for (const id of [...pending.keys()]) {
      try {
        await trySend(id);
      } catch (err) {
        log(`hand-over ${kind} failed unexpectedly: ${err?.message ?? err}`);
      }
    }
  }

  return {
    /** Hear one write: a new hand-over is kept to send; a write to a kept ticket makes it due now. */
    note(ticket, changed) {
      if (!ticket) return;
      if (changed.includes('status') && isHandOverStatus(ticket.status)) {
        if (!wants(ticket)) return;
        const key = `${ticket.id}@${ticket.version}`;
        if (!sent.has(key)) pending.set(ticket.id, { key, attempts: 0, notBefore: 0 });
      } else if (pending.has(ticket.id)) {
        pending.get(ticket.id).notBefore = 0;
      }
    },
    /** Queue a try of everything kept and due, behind this channel's own earlier tries only. */
    kick() {
      if (waiting) return waiting;
      const mine = queue.then(() => { waiting = null; return flush(); });
      waiting = mine;
      queue = mine.catch(() => {});
      return queue;
    },
    settled() {
      return queue;
    },
    pending() {
      return [...pending.values()].map((p) => p.key);
    },
  };
}

/** An error that carries the words naming where a send was going, for the log line. */
function failedTo(where, err) {
  const out = err instanceof Error ? err : new Error(String(err));
  out.where = where;
  return out;
}

/**
 * THE BUS ALARM TEXT (Dane's choice D on the bus ticket, 2026-11-09: "a text for
 * alarms only, plus the page count for everything else"). A comment on a
 * "Team chat" ticket whose message starts with `ALARM:` (lib/trackerBus.js,
 * isAlarmPost) is texted to that ticket's project's alert phone: the bus
 * project's. Any other post sends nothing; the page's header counts it.
 *
 * Its own record and queue, beside the hand-over text's, with the same
 * rules: one text per alarm (the comment's id names it, and a sent one is
 * never sent again), a failed send never fails the post, and a kept one is
 * tried again after `retryMs`, doubling up to `maxRetryMs`: on a timer set
 * for when it falls due, or on the next write the tracker hears if that
 * comes first. The timer matters because alarms fire just when the loops are
 * quiet, so the next write can be hours away. A bus project with no alert
 * phone gets none, said once in the log until it has one.
 *
 * `setTimer(fn, ms)` returns a handle `clearTimer` takes (default: an
 * unref'd setTimeout, so a waiting retry never holds the process open).
 */
function createAlarmChannel({
  store, sendText, pageUrl, log, retryMs = 0, maxRetryMs = retryMs, now = Date.now,
  setTimer = defaultSetTimer, clearTimer = clearTimeout, repeatHoldMs = ALARM_REPEAT_HOLD_MS,
}) {
  const sent = new Set();
  /** problem key -> when an alarm of that problem was last texted. In memory, like the rest. */
  const lastTexted = new Map();
  /** comment id -> `{ ticketId, text, attempts, notBefore }`. */
  const pending = new Map();
  const toldNoPhone = new Set();
  let queue = Promise.resolve();
  let waiting = null;
  /** The one retry timer: `{ handle, at }`, or null. */
  let timer = null;
  const waitFor = (attempts) => (retryMs > 0 ? Math.min(retryMs * 2 ** (attempts - 1), maxRetryMs) : 0);

  async function trySend(commentId) {
    const wanted = pending.get(commentId);
    if (!wanted) return;
    // Not due yet: make sure a timer still wakes for it (one that fired a
    // moment early must not leave it waiting on a write).
    if (wanted.notBefore > now()) { wakeAt(wanted.notBefore); return; }
    const ticket = store.getTicket(wanted.ticketId);
    const project = ticket && store.getProject(ticket.project);
    const slug = project?.slug ?? ticket?.project ?? '?';
    if (!project?.alertPhone) {
      pending.delete(commentId);
      if (!toldNoPhone.has(slug)) {
        toldNoPhone.add(slug);
        log(`bus alarm text: off for project "${slug}", which has no alert phone (its Edit project page sets one). Comment ${commentId} on ${wanted.ticketId} was not texted.`);
      }
      return;
    }
    toldNoPhone.delete(slug);
    // The same problem texted a moment ago: hold this one (it stays on the bus
    // and in the page count). Production SQL waiting is never held.
    const key = `${project.slug ?? slug}|${alarmKey(wanted.text)}`;
    const before = lastTexted.get(key);
    if (before !== undefined && now() - before < repeatHoldMs && !isProductionSqlAlarm(wanted.text)) {
      pending.delete(commentId);
      sent.add(commentId);
      log(`bus alarm text held: comment ${commentId} on ${ticket.id}, the same alarm was texted at ${mountainTime(before)}.`);
      return;
    }
    wanted.attempts += 1;
    try {
      await sendText({ to: project.alertPhone, text: alarmText({ projectName: project.name, text: wanted.text, pageUrl }) });
    } catch (err) {
      const ms = waitFor(wanted.attempts);
      wanted.notBefore = now() + ms;
      if (ms > 0) wakeAt(wanted.notBefore);
      log(`bus alarm text NOT sent: comment ${commentId} on ${ticket.id} to the project's alert phone, try ${wanted.attempts}: ${err?.message ?? err}. It is tried again ${ms > 0 ? `in ${Math.round(ms / 1000)} second(s), or on the next write after that` : 'on the next write'}.`);
      return;
    }
    pending.delete(commentId);
    sent.add(commentId);
    lastTexted.set(key, now());
    log(`bus alarm text sent: comment ${commentId} on ${ticket.id} to the project's alert phone.`);
  }

  /** Wake at `at` to try the kept alarms again, unless a timer already wakes sooner. */
  function wakeAt(at) {
    if (timer && timer.at <= at) return;
    if (timer) clearTimer(timer.handle);
    const mine = { at, handle: null };
    mine.handle = setTimer(() => {
      if (timer === mine) timer = null;
      kick();
    }, Math.max(0, at - now()));
    timer = mine;
  }

  function kick() {
    if (waiting) return waiting;
    const mine = queue.then(() => { waiting = null; return flush(); });
    waiting = mine;
    queue = mine.catch(() => {});
    return queue;
  }

  async function flush() {
    for (const id of [...pending.keys()]) {
      try {
        await trySend(id);
      } catch (err) {
        log(`bus alarm text failed unexpectedly: ${err?.message ?? err}`);
      }
    }
  }

  return {
    /** Hear one new comment: an alarm on a Team chat ticket is kept to send. */
    note(comment, on) {
      if (!comment || !on || !isTeamChatTask(on) || !isAlarmPost(comment.body)) return;
      const id = String(comment.id);
      if (!sent.has(id) && !pending.has(id)) pending.set(id, { ticketId: on.id, text: comment.body, attempts: 0, notBefore: 0 });
    },
    kick,
    settled() {
      return queue;
    },
    pending() {
      return [...pending.keys()];
    },
    /** Drop the retry timer (the server is closing). */
    stop() {
      if (timer) clearTimer(timer.handle);
      timer = null;
    },
  };
}

/**
 * THE HAND-OVER DIGEST (SP-675; Dane chose "every two hours, 8am to 8pm" on
 * 2026-12-22). About 610 hand-over texts a week buried the alarms, so a
 * hand-over no longer texts at once: it waits for the next digest time
 * (`DIGEST_HOURS`, Mountain time), when one text per alert phone lists every
 * ticket that entered one of his two statuses since the last digest and is
 * still in one. The page's waiting count and /my-move show it at once.
 *
 *  - A ticket that left his statuses and came back between two digests is
 *    listed once; a ticket already listed is not listed again while it stays.
 *  - Nothing new waiting: no text. A hand-over at 11pm rolls into the 8am digest.
 *  - Projects sharing an alert phone share one text, grouped by project name.
 *  - More than `DIGEST_LIST_MAX` tickets: the first ones, then "and <n> more"
 *    (the rest are listed in the next digest).
 *  - What waits lives in memory, so at start it is rebuilt from the tickets
 *    now in his statuses that entered after the previous digest time, so a
 *    restart never lists a ticket a second time.
 *  - A failed send keeps its tickets and is tried again after `retryMs`,
 *    doubling up to `maxRetryMs`, on a timer.
 *
 * Alarms never wait for a digest (createAlarmChannel).
 */
export const DIGEST_HOURS = Object.freeze([8, 10, 12, 14, 16, 18, 20]);
export const DIGEST_LIST_MAX = 10;
const HOUR_MS = 3_600_000;
const mountainHour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', hour: 'numeric', hourCycle: 'h23' });

/** The first digest time strictly after `from` (ms): a whole Mountain hour listed in `hours`. */
export function nextDigestAt(from, hours = DIGEST_HOURS) {
  let t = Math.floor(from / HOUR_MS) * HOUR_MS + HOUR_MS;
  for (let i = 0; i < 48; i += 1, t += HOUR_MS) {
    if (hours.includes(Number(mountainHour.format(t)))) return t;
  }
  return null;
}

/** The last digest time at or before `from` (ms), or null when the schedule has none. */
export function previousDigestAt(from, hours = DIGEST_HOURS) {
  let t = Math.floor(from / HOUR_MS) * HOUR_MS;
  for (let i = 0; i < 48; i += 1, t -= HOUR_MS) {
    if (hours.includes(Number(mountainHour.format(t)))) return t;
  }
  return null;
}

/**
 * The digest text for one alert phone: a count line, the tickets grouped by
 * project (`groups`: `[{ name, tickets }]`), at most `max` lines, "and <n>
 * more", then one link to the phone page.
 */
export function digestText({ groups, pageUrl, max = DIGEST_LIST_MAX }) {
  const total = groups.reduce((n, g) => n + g.tickets.length, 0);
  const lines = [`Waiting on you: ${total} ticket${total === 1 ? '' : 's'}`];
  let room = max;
  for (const g of groups) {
    if (room <= 0) break;
    lines.push(oneLine(g.name));
    for (const t of g.tickets.slice(0, room)) lines.push(`${t.id} ${oneLine(t.name)}`);
    room -= g.tickets.length;
  }
  if (total > max) lines.push(`and ${total - max} more`);
  lines.push(`${String(pageUrl).replace(/\/+$/, '')}/mlist`);
  return lines.join('\n');
}

function createDigestChannel({
  store, sendText, pageUrl, log, retryMs = 0, maxRetryMs = retryMs, now = Date.now,
  setTimer = defaultSetTimer, clearTimer = clearTimeout, hours = DIGEST_HOURS, max = DIGEST_LIST_MAX,
}) {
  /** Ticket ids that entered his statuses and are not yet listed, in order. */
  const unlisted = new Set();
  /** Ticket ids already listed and still waiting. */
  const listed = new Set();
  const toldNoPhone = new Set();
  let attempts = 0;
  let queue = Promise.resolve();
  let timer = null;

  function wakeAt(at) {
    if (timer) clearTimer(timer.handle);
    const mine = { at, handle: null };
    mine.handle = setTimer(() => {
      if (timer === mine) timer = null;
      queue = queue.then(() => run(at)).catch(() => {});
    }, Math.max(0, at - now()));
    timer = mine;
  }

  async function run(firedFor) {
    let failedWait = 0;
    try {
      failedWait = await send();
    } catch (err) {
      log(`hand-over digest failed unexpectedly: ${err?.message ?? err}`);
    }
    // Only a digest with something left to list is set: an idle channel holds no timer.
    if (!unlisted.size) return;
    const regular = nextDigestAt(Math.max(firedFor, now()), hours);
    wakeAt(failedWait > 0 ? Math.min(regular ?? Infinity, now() + failedWait) : regular);
  }

  /** Send the digest. Returns the ms to wait before trying again when a send failed, else 0. */
  async function send() {
    /** phone -> project slug -> `{ name, tickets }` */
    const byPhone = new Map();
    for (const id of [...unlisted]) {
      const ticket = store.getTicket(id);
      if (!ticket || !isHandOverStatus(ticket.status)) { unlisted.delete(id); continue; }
      const project = store.getProject(ticket.project);
      const slug = project?.slug ?? ticket.project;
      if (!project?.alertPhone) {
        unlisted.delete(id);
        if (!toldNoPhone.has(slug)) {
          toldNoPhone.add(slug);
          log(`hand-over digest: off for project "${slug}", which has no alert phone (its Edit project page sets one).`);
        }
        continue;
      }
      toldNoPhone.delete(slug);
      if (!byPhone.has(project.alertPhone)) byPhone.set(project.alertPhone, new Map());
      const projects = byPhone.get(project.alertPhone);
      if (!projects.has(slug)) projects.set(slug, { name: project.name ?? slug, tickets: [] });
      projects.get(slug).tickets.push(ticket);
    }
    let failed = false;
    for (const [phone, projects] of byPhone) {
      const groups = [...projects.values()];
      const text = digestText({ groups, pageUrl, max });
      const shown = [];
      let room = max;
      for (const g of groups) { shown.push(...g.tickets.slice(0, Math.max(0, room))); room -= g.tickets.length; }
      try {
        await sendText({ to: phone, text });
      } catch (err) {
        failed = true;
        attempts += 1;
        log(`hand-over digest NOT sent: ${shown.length} ticket(s) to the alert phone, try ${attempts}: ${err?.message ?? err}. It is tried again in ${Math.round(waitFor(attempts) / 1000)} second(s), or at the next digest time.`);
        continue;
      }
      for (const t of shown) { unlisted.delete(t.id); listed.add(t.id); }
      log(`hand-over digest sent: ${shown.length} ticket(s) to the alert phone.`);
    }
    if (!failed) attempts = 0;
    return failed ? waitFor(attempts) : 0;
  }

  const waitFor = (n) => (retryMs > 0 ? Math.min(retryMs * 2 ** (n - 1), maxRetryMs) : 0);

  /** When the ticket's newest move into one of his statuses happened (ms), or null when none is recorded. */
  function enteredAt(ticket) {
    // A ticket filed straight into his status has no move: its filing time stands.
    let at = Date.parse(ticket.createdAt);
    for (const e of store.listEvents(ticket.id)) {
      if (e.field === 'status' && isHandOverStatus(e.to)) at = Date.parse(e.at);
    }
    return Number.isNaN(at) ? null : at;
  }

  /**
   * Rebuild what waits, and set the first timer. Only a ticket that entered his
   * statuses after the previous digest time is rebuilt: an older one was
   * already listed, and a restart must not text it again.
   */
  function start() {
    const since = previousDigestAt(now(), hours);
    for (const project of store.listProjects()) {
      for (const status of OPERATOR_LANE) {
        for (const t of store.listTickets(project.slug, { status })) {
          if (listed.has(t.id)) continue;
          const at = enteredAt(t);
          if (since !== null && at !== null && at <= since) continue;
          unlisted.add(t.id);
        }
      }
    }
    if (unlisted.size) wakeAt(nextDigestAt(now(), hours));
  }
  start();

  return {
    note(ticket, changed) {
      if (!ticket || !changed.includes('status')) return;
      if (isHandOverStatus(ticket.status)) {
        if (!listed.has(ticket.id)) {
          unlisted.add(ticket.id);
          if (!timer) wakeAt(nextDigestAt(now(), hours));
        }
      } else {
        unlisted.delete(ticket.id);
        listed.delete(ticket.id);
      }
    },
    kick() { return queue; },
    settled() { return queue; },
    pending() { return [...unlisted]; },
    stop() {
      if (timer) clearTimer(timer.handle);
      timer = null;
    },
  };
}

/** How long a repeat of the same machine alarm is held after one was texted. */
export const ALARM_REPEAT_HOLD_MS = 6 * 60 * 60_000;

/** The alarm's first line with numbers (times, percentages, sizes, ticket ids) blanked, so repeats share a key. */
function alarmKey(text) {
  const first = postMessage(text).split('\n').find((l) => l.trim()) ?? '';
  return first.toLowerCase().replace(/\b[a-z]{1,6}-\d+\b/g, '#').replace(/\d+(?:[.,:/]\d+)*/g, '#').replace(/\s+/g, ' ').trim();
}

/** An alarm about production SQL waiting to run: always texted, never held. */
function isProductionSqlAlarm(text) {
  return /\bsql\b/i.test(postMessage(text).split('\n').find((l) => l.trim()) ?? '');
}

function mountainTime(ms) {
  return new Date(ms).toLocaleString('en-US', { timeZone: 'America/Denver', hour12: true }) + ' MT';
}

function defaultSetTimer(fn, ms) {
  const handle = setTimeout(fn, ms);
  handle.unref?.();
  return handle;
}

/** How long a failed text waits before it is tried again: one minute, doubling, at most half an hour. */
export const TEXT_RETRY_MS = 60_000;
export const TEXT_RETRY_MAX_MS = 30 * 60_000;

/**
 * The notifier the server calls after every write it has already answered.
 * `send` is the mail service (null: email off), `to` is the default address
 * (a project's alert email goes first; null: only projects with one get an
 * email), and only a project whose Hand-Over Email switch is on gets one at
 * all. `pageUrl` the tracker's address for
 * the email's link. `sendText({ to, text })` is the text service (null:
 * texts off), and `textPageUrl` (default `pageUrl`) the address for its
 * link, which must open on his phone; a text goes to the ticket's project's
 * alert phone, and a project with no alert phone gets none, said once in the
 * log until it has one. A failed text waits `textRetryMs`, doubling up to
 * `textRetryMaxMs`, before it is tried again (a stuck Messages costs up to
 * its time limit per try), or is tried at once on its own ticket's next change.
 */
export function createNotifier({
  store, send = null, to = null, pageUrl, sendText = null, textPageUrl = pageUrl, log = () => {},
  textRetryMs = TEXT_RETRY_MS, textRetryMaxMs = TEXT_RETRY_MAX_MS, now = Date.now,
  setTimer = defaultSetTimer, clearTimer = clearTimeout,
}) {
  const toldNoAddress = new Set();
  const channels = [];

  // The email channel, made now when there is a mail service, or later by
  // setMail when the keys arrive after the server started (SP-491: a
  // server started at boot may meet Doppler before the network is up).
  const emailChannel = (send, to, pageUrl) => createChannel({
    kind: 'email', store, log,
    wants: (ticket) => Boolean(store.getProject(ticket.project)?.handOverEmail),
    async deliver(ticket, project) {
      // Switched off while it waited: dropped, never sent.
      if (!project?.handOverEmail) return null;
      const slug = project.slug;
      if (!project.alertEmail && !to) {
        if (!toldNoAddress.has(slug)) {
          toldNoAddress.add(slug);
          log(`hand-over email: none for project "${slug}", which has no alert email, and ${MAIL_TO} is not in Doppler (its Edit project page sets an alert email).`);
        }
        return null;
      }
      toldNoAddress.delete(slug);
      const message = handOverEmail({
        ticket,
        projectName: project?.name ?? ticket.project,
        ask: newestAsk(store.listComments(ticket.id)),
        pageUrl,
      });
      const where = project?.alertEmail ? "to the project's alert email" : `to ${MAIL_TO}`;
      try {
        await send({ to: project?.alertEmail || to, ...message });
      } catch (err) {
        throw failedTo(where, err);
      }
      return where;
    },
  });
  let email = send && emailChannel(send, to, pageUrl);
  if (email) channels.push(email);

  const text = sendText && createDigestChannel({
    store, sendText, pageUrl: textPageUrl, log, retryMs: textRetryMs, maxRetryMs: Math.max(textRetryMs, textRetryMaxMs), now,
    setTimer, clearTimer,
  });
  if (text) channels.push(text);

  const alarms = sendText && createAlarmChannel({
    store, sendText, pageUrl: textPageUrl, log, retryMs: textRetryMs, maxRetryMs: Math.max(textRetryMs, textRetryMaxMs), now,
    setTimer, clearTimer,
  });

  const all = () => Promise.all([...channels, ...(alarms ? [alarms] : [])].map((c) => c.settled())).then(() => {});

  return {
    get enabled() { return channels.length > 0; },

    /**
     * Turn the hand-over email on after the start, with the mail service
     * read late. Nothing when it is already on. True when it turned it on.
     */
    setMail({ send: lateSend = null, to: lateTo = null, pageUrl: latePageUrl = pageUrl } = {}) {
      if (email || !lateSend) return false;
      email = emailChannel(lateSend, lateTo, latePageUrl);
      channels.push(email);
      return true;
    },

    /**
     * After a write: `ticket` as it now stands (null for a write that changed
     * no ticket's fields, such as a comment) and the fields it changed. Never
     * throws. Each channel tries this write's hand-over, and its kept ones
     * that are due, in its own queue, so a hanging text never holds up an
     * email. Resolves once both channels have.
     *
     * A new comment comes as `{ comment, on }` (the comment as stored, and
     * the ticket it is on): the bus alarm text hears it (Dane's choice D on the bus ticket).
     */
    afterWrite(ticket, changed = [], { comment = null, on = null } = {}) {
      if (!channels.length) return Promise.resolve();
      for (const channel of channels) channel.note(ticket, changed);
      if (alarms) alarms.note(comment, on);
      return Promise.all([...channels, ...(alarms ? [alarms] : [])].map((c) => c.kick())).then(() => {});
    },

    /** Resolves once every write heard so far has been dealt with, on both channels. */
    settled() {
      return all();
    },

    /** Resolves once every write heard so far has been dealt with by the email alone. */
    emailSettled() {
      return email ? email.settled() : Promise.resolve();
    },

    /** The hand-over emails not yet sent, by ticket id. For the tests and the log. */
    pending() {
      return email ? email.pending() : [];
    },

    /** The hand-over texts not yet sent. */
    pendingTexts() {
      return text ? text.pending() : [];
    },

    /** The bus alarm texts not yet sent, by comment id. */
    pendingAlarms() {
      return alarms ? alarms.pending() : [];
    },

    /** Drop any waiting retry timer (the server is closing). */
    stop() {
      if (alarms) alarms.stop();
      if (text) text.stop();
    },
  };
}

/** The Doppler names the email reads: the service's key and Dane's address. */
export const MAIL_KEY = 'RESEND_API_KEY';
export const MAIL_TO = 'TRACKER_NOTIFY_TO';
/** Optional: a sender of our own once a domain is set up in Resend. */
export const MAIL_FROM = 'TRACKER_NOTIFY_FROM';
/**
 * Resend's shared sender. It needs no domain of our own, and Resend lets it
 * deliver only to the account's own address, which is exactly who this
 * email is for.
 */
export const DEFAULT_FROM = 'Tracker <onboarding@resend.dev>';
const RESEND_URL = 'https://api.resend.com/emails';

/**
 * A `send` that hands one email to Resend's API. Resolves once Resend has
 * accepted it; throws with Resend's own answer when it has not, or when it
 * could not be reached within `timeoutMs`. The key is cut out of every
 * error message, so a log line can never carry it.
 */
export function resendSender({ apiKey, from = DEFAULT_FROM, fetch: doFetch = globalThis.fetch, timeoutMs = 15_000 }) {
  const scrub = (text) => String(text ?? '').split(apiKey).join('[key]');
  return async function send({ to, subject, text }) {
    let res;
    try {
      res = await doFetch(RESEND_URL, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: [to], subject, text }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Error(`Resend could not be reached: ${scrub(err?.message ?? err)}`);
    }
    if (res.ok) return;
    let detail = '';
    try { detail = (await res.json())?.message ?? ''; } catch { /* no JSON body: the status says enough */ }
    throw new Error(`Resend answered ${res.status}${detail ? `: ${scrub(detail)}` : ''}`);
  };
}

/**
 * The mail settings from the environment: `{ send, to, pageUrl }`, or
 * `{ send: null, why }` naming what is missing. `pageUrl` is the tracker's
 * address as Dane opens it, for the link in the email. Only the key is
 * needed: `to` (TRACKER_NOTIFY_TO, the default address) is null when Doppler
 * has none, and then only a project with its own alert email gets one.
 */
export function mailSettingsFromEnv(env = process.env, { pageUrl = null, fetch } = {}) {
  if (!env[MAIL_KEY]) return { send: null, why: `${MAIL_KEY} is not in Doppler, so the hand-over email is off.` };
  if (!pageUrl) return { send: null, why: 'the tracker\'s own address is unknown, so the hand-over email is off.' };
  const send = resendSender({ apiKey: env[MAIL_KEY], from: env[MAIL_FROM] || DEFAULT_FROM, ...(fetch ? { fetch } : {}) });
  return { send, to: env[MAIL_TO] || null, pageUrl };
}

/**
 * The one startup line about the hand-over email: whether it is on, and for
 * which projects (their ticket prefixes), from the mail settings and the
 * store's projects. Never an address and never the key.
 */
export function handOverEmailLine(mail, projects) {
  if (!mail?.send) return `hand-over email: off. ${mail?.why ?? 'there is no mail service.'}`;
  const on = projects.filter((p) => p.handOverEmail).map((p) => p.prefix);
  if (!on.length) return "hand-over email: off for every project (each project's Edit Project page turns it on).";
  const noDefault = mail.to ? '' : ` ${MAIL_TO} is not in Doppler, so a project with no alert email gets none.`;
  return `hand-over email: on for ${on.join(', ')}, through Resend, linking to ${mail.pageUrl}.${noDefault}`;
}

/**
 * The mail names from Doppler, for the server on the Mini, which launchd
 * starts without them. Answers `{ env }` holding only the mail names found
 * (never any other key), or `{ error }` when Doppler could not be read; the
 * server then runs with the email off. `run` is execFile, promised.
 */
export async function mailEnvFromDoppler({ project, config, run }) {
  let out;
  try {
    ({ stdout: out } = await run('doppler', [
      'secrets', 'download', '--no-file', '--format', 'json',
      '--project', project, '--config', config, '--no-check-version',
    ], { timeout: 20_000, maxBuffer: 1024 * 1024 }));
  } catch (err) {
    return { error: `could not read Doppler ${project}/${config} (${err?.code ?? 'failed'})` };
  }
  let all;
  try { all = JSON.parse(out); } catch { return { error: `Doppler ${project}/${config} did not answer JSON` }; }
  const env = {};
  for (const name of [MAIL_KEY, MAIL_TO, MAIL_FROM]) if (all[name]) env[name] = all[name];
  return { env };
}

/**
 * The hand-over text (SP-114; Dane chose iMessage sent from the Mini, over
 * an SMS service or a push app): Messages on this Mac sends it, driven by
 * `osascript`.
 *
 * The AppleScript is fixed. The number and the text reach it only as
 * arguments (`on run argv`), never pasted into its source, so nothing in a
 * ticket name can become AppleScript. A send that errors or runs past
 * `timeoutMs` is a failed send, thrown like the email's, and the number is
 * cut out of the reason so a log line can never carry it.
 */
export const SEND_SCRIPT = Object.freeze([
  'on run argv',
  'set theNumber to item 1 of argv',
  'set theText to item 2 of argv',
  'tell application "Messages"',
  'set theService to 1st account whose service type = iMessage',
  'send theText to participant theNumber of theService',
  'end tell',
  'end run',
]);

/** The osascript arguments that send `text` to `to`: the fixed script, then the two values. */
export function osascriptArgs({ to, text }, script = SEND_SCRIPT) {
  return [...script.flatMap((line) => ['-e', line]), String(to), String(text)];
}

/**
 * A `sendText({ to, text })` that has Messages send one iMessage. Resolves
 * once Messages accepted it; throws with the reason when it did not, or when
 * it took longer than `timeoutMs` (the first send can sit on macOS's "allow
 * … to control Messages?" box). `run` is execFile, promised.
 */
export function imessageSender({ run, osascript = 'osascript', timeoutMs = 30_000 }) {
  return async function sendText({ to, text }) {
    const scrub = (line) => String(line ?? '').split(String(to)).join('[phone]').replace(/\s+/g, ' ').trim();
    try {
      await run(osascript, osascriptArgs({ to, text }), { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 });
    } catch (err) {
      if (err?.killed || err?.signal) throw new Error(`Messages did not answer within ${Math.round(timeoutMs / 1000)} seconds (is macOS asking to allow control of Messages on the Mini's screen?)`);
      if (err?.code === 'ENOENT') throw new Error(`${osascript} is not on this machine`);
      // Only osascript's own complaint is logged: execFile's message repeats the command line, text and number included.
      const why = scrub(err?.stderr);
      throw new Error(`Messages refused it: ${why || `osascript exited ${err?.code ?? 'with an error'}`}`);
    }
  };
}

/**
 * An address in a text: from http(s):// or a bare www. to the next space or
 * closing mark; or, with no scheme, a whole `.local` host name (the home
 * network's names) with a port or a path, a dotted host name followed by a
 * path (not one ending like a file), a host followed by a port and a path, or
 * localhost or an IPv4 address with a port of three to five digits. A bare name
 * must not start straight after a word character, dot, slash, @ or hyphen,
 * so file names (settings.local.json, .env.local, tracker/notify.mjs) and
 * times (10:30) are left alone.
 */
const PATH = '(?:\\/[^\\s<>"\'`)\\]]*)';
const BARE_START = '(?<![\\w./@-])';
const FILE_ENDINGS = 'js|mjs|cjs|ts|json|md|sh|sql|css|html|yml|txt|log';
const TEXT_LINK = new RegExp([
  '(?:https?:\\/\\/|www\\.)[^\\s<>"\'`)\\]]+',
  // A `.local` name counts only with a port or a path: a bare "from mac-mini.local" in an alarm stays.
  `${BARE_START}[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.local(?![\\w-]|\\.\\w)(?::\\d+${PATH}?|${PATH})`,
  // Any host with a port needs a path after it ("relay exit:127" and "notify.mjs:857" are not addresses).
  `${BARE_START}[a-z0-9-]+(?:\\.[a-z0-9-]+)*:\\d{3,5}(?![\\w-])${PATH}`,
  // localhost and IPv4 addresses count with a port alone.
  `${BARE_START}(?:localhost|\\d{1,3}(?:\\.\\d{1,3}){3}):\\d{3,5}(?![\\w-])${PATH}?`,
  // A dotted name then a path, unless the name ends like a file (CLAUDE.md/DOCTRINE.md, Node.js/Bash).
  `${BARE_START}(?:[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?!(?:${FILE_ENDINGS})(?![a-z0-9]))[a-z]{2,}|\\d{1,3}(?:\\.\\d{1,3}){3})${PATH}`,
].join('|'), 'gi');

/** The `host[:port]` of a page address, or null. */
function hostOf(pageUrl) {
  try { return new URL(String(pageUrl)).host.toLowerCase(); } catch { return null; }
}

/**
 * True when `link` is the phone page: the path is exactly `/mlist` (no extra
 * slash), whatever the query, and, when `pageUrl` is known, on that origin.
 */
function isPhonePageLink(link, pageUrl) {
  try {
    const url = new URL(link);
    if (url.pathname !== '/mlist') return false;
    return !pageUrl || url.origin === new URL(String(pageUrl)).origin;
  } catch { return false; }
}

/**
 * The text with every address that is not the phone page taken out of the
 * words, and a phone page link added when none is left (`pageUrl`, the
 * tracker's public address). Returns `{ text, changed }`; `changed` is true
 * only when a link was taken out or one was added, and a text with nothing
 * to take out keeps its spacing. Only a path of exactly `/mlist` on the
 * public address passes; `/mlist/`, `/list/mlist`, the front page and other
 * hosts do not. A bare `www.` address, a `.local` name and the public
 * address's own host name without `https://` are taken out too. No address
 * is written here: the added link is built from `pageUrl`.
 */
export function phonePageLinksOnly(text, pageUrl) {
  const original = String(text ?? '');
  const ownHost = hostOf(pageUrl);
  const bareOwn = ownHost ? new RegExp(`(?<![\\w./@-])${ownHost.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])(?:\\/[^\\s<>"'\`)\\]]*)?`, 'gi') : null;
  let kept = 0;
  let removed = 0;
  const strip = (found) => {
    const trail = found.match(/[.,;:!?]+$/)?.[0] ?? '';
    const link = trail ? found.slice(0, -trail.length) : found;
    if (/^https?:\/\//i.test(link) && isPhonePageLink(link, pageUrl)) { kept += 1; return found; }
    removed += 1;
    return trail;
  };
  let stripped = original.replace(TEXT_LINK, strip);
  if (bareOwn) stripped = stripped.replace(bareOwn, (found) => (/^https?:\/\//i.test(found) ? found : strip(found)));
  let out = stripped;
  if (removed) {
    const lines = original.split('\n');
    out = stripped.split('\n').map((line) => line.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+$/, '')).filter((line, i, all) => line.trim() || (i > 0 && i < all.length - 1 && all[i - 1].trim() && lines[i]?.trim() === '')).join('\n').trim();
  }
  let added = false;
  if (!kept && pageUrl) { out = `${out}\n${String(pageUrl).replace(/\/+$/, '')}/mlist`.trim(); added = true; }
  return { text: out, changed: removed > 0 || added };
}

/**
 * `sendText` wrapped so the finished text only ever links to the phone page
 * (SP-835): the one place every tracker text passes through. A text it had
 * to change is still sent, with one log line that holds neither the number
 * nor the text. A fault in the check is logged and the text is not sent,
 * thrown like a failed send so the caller's retry rules apply.
 */
export function phoneLinksSender(sendText, { pageUrl, log = () => {} } = {}) {
  return async function sendPhoneLinksOnly({ to, text }) {
    let checked;
    try {
      checked = phonePageLinksOnly(text, pageUrl);
    } catch (err) {
      log(`text link check: NOT sent, the check failed (${err.message}).`);
      throw new Error(`the link check on the text failed: ${err.message}`);
    }
    if (checked.changed) log('text link check: a text was changed so it links only to the phone page before it was sent.');
    return sendText({ to, text: checked.text });
  };
}

/**
 * The text settings: `{ sendText }`, or `{ sendText: null, why }` when this
 * machine cannot send one (not a Mac, or no osascript). Whether a project
 * gets texts is its own alert phone's business, decided per hand-over. Every
 * text goes through `phoneLinksSender`; `pageUrl` is the address a missing
 * phone page link is added from.
 */
export function textSettings({ platform = process.platform, exists = existsSync, run, osascript = '/usr/bin/osascript', pageUrl = null, log = () => {} } = {}) {
  if (platform !== 'darwin') return { sendText: null, why: `this machine is not a Mac (${platform}), so there is no Messages to send from.` };
  if (!exists(osascript)) return { sendText: null, why: `${osascript} is not on this machine.` };
  return { sendText: phoneLinksSender(imessageSender({ run, osascript }), { pageUrl, log }) };
}
