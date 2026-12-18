'use strict';

/**
 * Live means "you can see it now" (SP-617). A merge that changes a file the
 * tracker server loads goes Live only once the running tracker reports a
 * commit that contains the merge (GET /api/running, SP-618). Pure decisions
 * and the words the relay writes; the relay does the reading and writing.
 */

/** How long after the merge the relay raises the alarm that no restart came. */
const ALARM_AFTER_MS = 15 * 60 * 1000;

/** Whether a file path is on the watch list (a folder ends in "/"). */
function onWatchList(path, watch) {
  const p = String(path || '');
  return (watch || []).some((w) => (w.endsWith('/') ? p.startsWith(w) : p === w));
}

/** Whether any file of the pull request (GitHub's list, renames included) is on the watch list. */
function touchesTracker(files, watch) {
  return (files || []).some((f) => onWatchList(f.filename, watch) || (f.previous_filename && onWatchList(f.previous_filename, watch)));
}

/**
 * Is the tracker running the merge? `running` is the answer of /api/running
 * (or null when the read failed), `contains` whether the running commit has the
 * merge commit in its history (true, false, or null when git could not say).
 * Anything but a clear yes is "not yet": a failed read is never a confirmation.
 */
function trackerRunsMerge({ running, contains }) {
  const commit = running && typeof running.commit === 'string' ? running.commit.trim() : '';
  if (!commit) return false;
  return contains === true;
}

const heldMark = (n) => `Live gate: PR #${n} held`;
const alarmMark = (n) => `Live gate: PR #${n} late`;
const liveMark = (n) => `Live gate: PR #${n} released`;

/** What the ticket's notes already say about the gate for this PR. */
function gateTrail(comments, n) {
  const texts = (comments || []).map((c) => String(c.comment_text || ''));
  return {
    held: texts.some((t) => t.includes(heldMark(n))),
    alarmed: texts.some((t) => t.includes(alarmMark(n))),
    released: texts.some((t) => t.includes(liveMark(n))),
  };
}

function holdNote(n) {
  return [
    'Merged. This goes Live once the tracker on the Mini is running it (it restarts within a few minutes).',
    '',
    `(Automatic — relay. ${heldMark(n)} until the running tracker reports this merge.)`,
  ].join('\n');
}

function liveNote(n) {
  return `The tracker is now running this; Live.\n\n(Automatic — relay. ${liveMark(n)}.)`;
}

function alarmNote(n, mergedAt) {
  return [
    `The tracker on the Mini has not restarted on PR #${n}${mergedAt ? ` (merged ${mergedAt})` : ''}, more than 15 minutes later, so this ticket is not Live yet.`,
    'The relay keeps checking and moves it to Live when the tracker catches up. To restart it by hand, follow "Running it" in docs/TRACKER_MVP.md.',
    '',
    `(Automatic — relay. ${alarmMark(n)}.)`,
  ].join('\n');
}

/** Whether the late alarm is due: past the limit, and not already raised. */
function alarmDue({ mergedAtMs, nowMs, alarmed }) {
  if (alarmed || !Number.isFinite(mergedAtMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - mergedAtMs >= ALARM_AFTER_MS;
}

module.exports = {
  ALARM_AFTER_MS, onWatchList, touchesTracker, trackerRunsMerge, gateTrail,
  heldMark, alarmMark, liveMark, holdNote, liveNote, alarmNote, alarmDue,
};
