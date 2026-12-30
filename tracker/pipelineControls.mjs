/**
 * The pipeline's controls (SP-224): the settings Dane changes on the
 * Settings page to experiment with the loop, one set per project, in the
 * tracker's own data (tracker/store.mjs keeps them; never a committed file).
 *
 * This file is the one list of them: each control's name, what kind of value
 * it takes, the range it must sit in and its default. The defaults are
 * today's behaviour, read from where that behaviour lives now, so a control
 * nobody has changed changes nothing:
 *
 *   wake.<lane>    seconds between one pass of the lane and the next,
 *                  60 to 86,400; default scripts/lib/loopSchedule.mjs
 *   paused         the whole pipeline, on or off; default off
 *   paused.<lane>  one lane, on or off; default off. Besides the built-in
 *                  lanes, each lane a project names in its config's
 *                  `projectLanes` (a hand-off lane, say) has one, on
 *                  that project only, once the door has sent the tracker
 *                  those names (`npm run clickup -- project-lanes`): see
 *                  controlsFor below
 *   wip-cap        the most tickets in flight at once, 1 to 50;
 *                  default lib/wipCap.js (DEFAULT_WIP_CAP)
 *   model.<lane>   the model a lane's passes run on: `default` (Claude's
 *                  default, what the runner does today) or one of MODELS
 *   release.quiet-days
 *                  days the newest release runs quietly on the tracker's
 *                  home project's lanes before a project moves to it by
 *                  itself, 0 to 30; default 0, "only when named by hand"
 *                  (lib/releaseFollow.mjs, SP-277). The home project has
 *                  none to set: it always runs main (`notOnOwnProject`).
 *   disk.warn-gb, disk.alarm-gb
 *                  free space, in whole GB (1 to 1,000), below which the
 *                  heartbeat warns on the bus, and below which it posts an
 *                  ALARM; defaults 20 and 5 (lib/diskSpace.js, SP-447). The
 *                  alarm limit must sit below the warning limit (checkPair).
 *                  One machine, one warning: only the tracker's home
 *                  project's relay watches the disk, so only the home
 *                  project has them to set (`onlyOnOwnProject`).
 *   memory.warn-pct, memory.alarm-pct
 *                  available memory, in whole percent (1 to 99), below which
 *                  the heartbeat warns on the bus, and below which it posts
 *                  an ALARM; defaults 20 and 10 (lib/memoryPressure.js,
 *                  SP-525). The alarm limit must sit below the warning limit
 *                  (checkPair). Home project only, as for the disk.
 *   usage.stop-at  the Claude usage, in whole percent (50 to 100), at which
 *                  a lane stops starting passes on an account: it moves to
 *                  another account or stands down until the reset; default
 *                  95, and 100 turns it off (lib/usageCutoff.js, SP-647)
 *   paid-api.daily-limit
 *                  the most the paid Claude API key may spend in a day, over
 *                  every project, in whole dollars (0 to 1,000); default 50,
 *                  and 0 means no paid use (lib/paidApiSpend.js, SP-890).
 *                  The projects share one key, so only the home project has
 *                  it to set.
 *   quiet.hours    whole hours (1 to 48) a ticket in Building, In review or
 *                  Rework may go without a comment or a status change before
 *                  the quiet-ticket alarm speaks; default 2, Building's line
 *                  in lib/pulse.js (lib/quietTicket.js, SP-631, SP-632).
 *                  Every project has its own; the relay's quiet-ticket check
 *                  reads it through `settings` on every run.
 *
 * The lanes on the Mini read the wake times (SP-236: a lane before every
 * sleep, the relay after every ticked pass), the pause switches (SP-237:
 * a lane's runner asks them before every pass, scripts/pause_check.sh) and
 * the cap (SP-238: loop-build runs `npm run clickup -- wip-check` before it
 * claims, lib/wipCheck.js) and the models (SP-239: a lane's runner before
 * every pass, scripts/lib/modelSetting.mjs) and the quiet days (SP-277:
 * the home project's relay pass, lib/releaseFollow.mjs). A group they do not use yet names the ticket that wires it in (`wiredBy`);
 * the Settings page says so under it, and that ticket sets its own to null.
 */
import { intervalOf, WAKE_RANGE } from '../scripts/lib/loopSchedule.mjs';
import { BY_TICKET, BY_TICKET_LANES, DEFAULT_MODEL, MODEL_LANES, MODELS } from '../scripts/lib/laneModels.mjs';
import wipCap from '../lib/wipCap.js';
import { RELEASE_GROUP_TITLE } from '../lib/releases.mjs';
import diskSpace from '../lib/diskSpace.js';
import diskHold from '../lib/diskHold.js';
import memoryPressure from '../lib/memoryPressure.js';
import quietTicket from '../lib/quietTicket.js';
import usageCutoff from '../lib/usageCutoff.js';
import paidApiSpend from '../lib/paidApiSpend.js';

/** The lanes that wake on a timer and can be paused. */
export const LANES = Object.freeze(['loop-intake', 'loop-build', 'loop-review', 'relay']);

/**
 * The lanes that run a model, "Claude's default" and the models a lane may
 * be set to, listed once beside the other lane constants, where the runner's
 * own check (scripts/lib/modelSetting.mjs) reads them too.
 */
export { MODEL_LANES, DEFAULT_MODEL, MODELS, BY_TICKET, BY_TICKET_LANES };

/** The shortest and longest wake time, in seconds (kept with the defaults), and the cap's range. */
export { WAKE_RANGE };
export const CAP_RANGE = Object.freeze({ min: 1, max: 50 });
export const QUIET_DAYS_RANGE = Object.freeze({ min: 0, max: 30 });
export const DISK_GB_RANGE = diskSpace.GB_RANGE;
export const MEMORY_PCT_RANGE = memoryPressure.PCT_RANGE;
export const QUIET_HOURS_RANGE = quietTicket.HOURS_RANGE;
export const USAGE_PCT_RANGE = usageCutoff.PCT_RANGE;

/** The groups the page shows, in order, each with the ticket that makes the lanes use it (null once they do). */
export const GROUPS = Object.freeze([
  Object.freeze({ key: 'wake', title: 'Wake Times', wiredBy: null }),
  Object.freeze({ key: 'pause', title: 'Pause and Resume', wiredBy: null }),
  Object.freeze({ key: 'cap', title: 'Work-in-Progress Cap', wiredBy: null }),
  Object.freeze({ key: 'model', title: 'Model per Lane', wiredBy: null }),
  Object.freeze({ key: 'disk', title: 'Disk Space', wiredBy: null, onlyOnOwnProject: true }),
  Object.freeze({ key: 'memory', title: 'Memory', wiredBy: null, onlyOnOwnProject: true }),
  Object.freeze({ key: 'quiet', title: 'Quiet Ticket Alarm', wiredBy: null }),
  Object.freeze({ key: 'usage', title: 'Claude Usage', wiredBy: null }),
  Object.freeze({ key: 'paid-api', title: 'Paid API Key', wiredBy: null, onlyOnOwnProject: true, ownOnlyWhy: 'every project shares one key and one limit' }),
  Object.freeze({ key: 'release-move', title: 'Quiet Days Before Moving', wiredBy: null, notOnOwnProject: true }),
]);

/**
 * The release group (SP-275): which release of the loop the project runs,
 * from the record SP-265 keeps (lib/releases.mjs, which also names the
 * heading), with Move to Newest and Roll Back. It is not a control: it has
 * its own record and its own writes. Nothing runs from it until SP-276.
 */
export const RELEASE_GROUP = Object.freeze({ key: 'release', title: RELEASE_GROUP_TITLE, wiredBy: 'SP-276' });

const control = (fields) => Object.freeze(fields);

/**
 * Every control, in the order the page and `settings` list them. `label` is
 * the control's name inside a sentence ("the work-in-progress cap must be
 * …"); `title` is its field label on the Settings page, in Title Case
 * (docs/UI_DOCTRINE.md 1.1, SP-325). A lane's name stays as it is written.
 */
export const CONTROLS = Object.freeze([
  ...LANES.map((lane) => control({
    key: `wake.${lane}`, group: 'wake', kind: 'seconds', label: `${lane} wake time`, title: `${lane} Wake Time`,
    default: String(intervalOf(lane)), ...WAKE_RANGE,
  })),
  control({ key: 'paused', group: 'pause', kind: 'switch', label: 'whole pipeline paused', title: 'Whole Pipeline Paused', default: 'off' }),
  ...LANES.map((lane) => control({ key: `paused.${lane}`, group: 'pause', kind: 'switch', label: `${lane} paused`, title: `${lane} Paused`, default: 'off' })),
  control({ key: 'wip-cap', group: 'cap', kind: 'count', label: 'work-in-progress cap', title: 'Work-in-Progress Cap', default: String(wipCap.DEFAULT_WIP_CAP), ...CAP_RANGE }),
  ...MODEL_LANES.map((lane) => control({
    key: `model.${lane}`, group: 'model', kind: 'model', label: `${lane} model`, title: `${lane} Model`, default: DEFAULT_MODEL,
  })),
  control({
    key: diskSpace.WARN_KEY, group: 'disk', kind: 'gigabytes', label: 'disk warning limit', title: 'Warning Below (GB)',
    default: String(diskSpace.DEFAULT_WARN_GB), ...DISK_GB_RANGE,
  }),
  control({
    key: diskSpace.ALARM_KEY, group: 'disk', kind: 'gigabytes', label: 'disk alarm limit', title: 'Alarm Below (GB)',
    default: String(diskSpace.DEFAULT_ALARM_GB), ...DISK_GB_RANGE,
  }),
  control({
    key: diskHold.CLEAN_KEY, group: 'disk', kind: 'gigabytes', label: 'disk clean-up limit', title: 'Clean Up Below (GB)',
    default: String(diskHold.DEFAULTS.cleanGb), ...DISK_GB_RANGE,
  }),
  control({
    key: diskHold.HOLD_BUILD_KEY, group: 'disk', kind: 'gigabytes', label: 'disk stop-builds limit', title: 'Stop Builds Below (GB)',
    default: String(diskHold.DEFAULTS.holdBuildGb), ...DISK_GB_RANGE,
  }),
  control({
    key: diskHold.HOLD_ALL_KEY, group: 'disk', kind: 'gigabytes', label: 'disk stop-everything limit', title: 'Stop All Passes Below (GB)',
    default: String(diskHold.DEFAULTS.holdAllGb), ...DISK_GB_RANGE,
  }),
  control({
    key: diskHold.RESUME_KEY, group: 'disk', kind: 'gigabytes', label: 'disk start-again limit', title: 'Start Again Above (GB)',
    default: String(diskHold.DEFAULTS.resumeGb), ...DISK_GB_RANGE,
  }),
  control({
    key: memoryPressure.WARN_KEY, group: 'memory', kind: 'percent', label: 'memory warning limit', title: 'Warning Below (%)',
    default: String(memoryPressure.DEFAULT_WARN_PCT), ...MEMORY_PCT_RANGE,
  }),
  control({
    key: memoryPressure.ALARM_KEY, group: 'memory', kind: 'percent', label: 'memory alarm limit', title: 'Alarm Below (%)',
    default: String(memoryPressure.DEFAULT_ALARM_PCT), ...MEMORY_PCT_RANGE,
  }),
  control({
    key: quietTicket.HOURS_KEY, group: 'quiet', kind: 'hours', label: 'quiet ticket line', title: 'Quiet After (Hours)',
    default: String(quietTicket.QUIET_AFTER_HOURS), ...QUIET_HOURS_RANGE,
  }),
  control({
    key: usageCutoff.STOP_KEY, group: 'usage', kind: 'percent', label: 'usage cutoff', title: 'Stop at Usage (%)',
    default: String(usageCutoff.DEFAULT_STOP_PCT), ...USAGE_PCT_RANGE,
  }),
  control({
    key: paidApiSpend.LIMIT_KEY, group: 'paid-api', kind: 'dollars', label: 'daily API limit', title: 'Daily API Limit ($)',
    default: String(paidApiSpend.DEFAULT_LIMIT), ...paidApiSpend.LIMIT_RANGE,
  }),
  control({
    key: 'release.quiet-days', group: 'release-move', kind: 'days',
    label: 'quiet days before moving to the newest release', title: 'Quiet Days Before Moving to the Newest Release', default: '0', ...QUIET_DAYS_RANGE,
  }),
]);

const BY_KEY = new Map(CONTROLS.map((c) => [c.key, c]));

/** A project's own lane's pause switch: the same switch the built-in lanes have. */
const ownLaneSwitch = (lane) => control({ key: `paused.${lane}`, group: 'pause', kind: 'switch', label: `${lane} paused`, title: `${lane} Paused`, default: 'off', ownLane: true });

/**
 * One project's controls: CONTROLS, with a pause switch for each of the
 * project's own lanes (`projectLanes`, the names the tracker keeps for it)
 * right after the built-in lanes' switches. A name that is a built-in lane
 * adds nothing (it has its switch already), so no built-in control is ever
 * hidden or changed by a project's list. With no lanes, CONTROLS itself.
 */
export function controlsFor(projectLanes = []) {
  const extra = (Array.isArray(projectLanes) ? projectLanes : [])
    .filter((lane, i, all) => typeof lane === 'string' && lane !== '' && !LANES.includes(lane) && all.indexOf(lane) === i)
    .filter((lane) => !BY_KEY.has(`paused.${lane}`));
  if (!extra.length) return CONTROLS;
  const at = CONTROLS.findLastIndex((c) => c.group === 'pause') + 1;
  return Object.freeze([...CONTROLS.slice(0, at), ...extra.map(ownLaneSwitch), ...CONTROLS.slice(at)]);
}

/** The control named `key` (among a project's, given its own lanes), or null. */
export function controlOf(key, projectLanes = []) {
  const k = String(key ?? '');
  const builtIn = BY_KEY.get(k);
  if (builtIn) return builtIn;
  return controlsFor(projectLanes).find((c) => c.key === k) ?? null;
}

/** A refusal with a plain message, which the store and server pass on as it is. */
export class ControlError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** A whole number written as one, or null. */
function wholeNumber(value) {
  const text = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  return /^-?[0-9]+$/.test(text) ? Number(text) : null;
}

/**
 * `value` as `key` stores it (always text), or a ControlError saying what is
 * wrong in words Dane can act on. Seconds, days and the cap are whole
 * numbers in range; a switch is `on` or `off` (true and false are read as those); a
 * model is `default` or one of MODELS (`by-ticket` too, for loop-build only). `projectLanes` is the project's own
 * lanes: their switches are its settings too, and no other project's.
 */
export function checkControl(key, value, projectLanes = []) {
  const c = controlOf(key, projectLanes);
  if (!c) throw new ControlError('unknown-setting', `there is no pipeline setting "${key}"; the settings are ${controlsFor(projectLanes).map((x) => x.key).join(', ')}.`);
  if (c.kind === 'seconds' || c.kind === 'count' || c.kind === 'days' || c.kind === 'gigabytes' || c.kind === 'percent' || c.kind === 'hours' || c.kind === 'dollars') {
    const n = wholeNumber(value);
    const unit = { seconds: ' seconds', days: ' days', gigabytes: ' GB', percent: '%', hours: ' hours', dollars: ' dollars' }[c.kind] ?? '';
    if (n == null || n < c.min || n > c.max) {
      throw new ControlError('bad-setting', `the ${c.label} must be a whole number from ${c.min.toLocaleString('en-US')} to ${c.max.toLocaleString('en-US')}${unit}; "${value}" is not.`);
    }
    return String(n);
  }
  if (c.kind === 'switch') {
    if (value === true || value === 'on') return 'on';
    if (value === false || value === 'off') return 'off';
    throw new ControlError('bad-setting', `"${c.label}" is on or off; "${value}" is neither.`);
  }
  if (value === DEFAULT_MODEL || MODELS.some((m) => m.id === value)) return value;
  if (value === BY_TICKET) {
    const lane = key.slice('model.'.length);
    if (BY_TICKET_LANES.includes(lane)) return value;
    throw new ControlError('bad-setting', `"By Ticket" is only for ${BY_TICKET_LANES.join(', ')}; the ${c.label} must be "${DEFAULT_MODEL}" (Claude's default) or one of ${MODELS.map((m) => m.id).join(', ')}.`);
  }
  throw new ControlError('bad-setting', `the ${c.label} must be "${DEFAULT_MODEL}" (Claude's default) or one of ${MODELS.map((m) => m.id).join(', ')}; "${value}" is not on the list.`);
}

/**
 * The checks that need a second control's value, after checkControl has
 * passed `value` (as it stores it): the disk alarm limit must sit below the
 * disk warning limit, whichever of the two is being changed. `values` is
 * `{ key: value }` for the project now (defaults included). Throws a
 * ControlError saying what is wrong; answers nothing when all is well.
 */
export function checkPair(key, value, values = {}) {
  const pairs = [
    { warnKey: diskSpace.WARN_KEY, alarmKey: diskSpace.ALARM_KEY, warnDefault: diskSpace.DEFAULT_WARN_GB, alarmDefault: diskSpace.DEFAULT_ALARM_GB, noun: 'disk', unit: ' GB' },
    { warnKey: memoryPressure.WARN_KEY, alarmKey: memoryPressure.ALARM_KEY, warnDefault: memoryPressure.DEFAULT_WARN_PCT, alarmDefault: memoryPressure.DEFAULT_ALARM_PCT, noun: 'memory', unit: '%' },
  ];
  if (Object.values(diskHold.KEYS).includes(key)) {
    // The hold limits sit in one order: stop-everything below stop-builds
    // below start-again (lib/diskHold.js), whichever one is being changed.
    const now = {};
    for (const [field, k] of Object.entries(diskHold.KEYS)) now[field] = Number(k === key ? value : values[k] ?? diskHold.DEFAULTS[field]);
    const bad = diskHold.orderProblem(now);
    if (bad) throw new ControlError('bad-setting', `the disk limits must stay in order; with "${value}" ${bad}.`);
    return;
  }
  const p = pairs.find((x) => key === x.warnKey || key === x.alarmKey);
  if (!p) return;
  const warn = Number(key === p.warnKey ? value : values[p.warnKey] ?? p.warnDefault);
  const alarm = Number(key === p.alarmKey ? value : values[p.alarmKey] ?? p.alarmDefault);
  if (alarm < warn) return;
  throw new ControlError('bad-setting', key === p.alarmKey
    ? `the ${p.noun} alarm limit must be below the ${p.noun} warning limit (${warn}${p.unit}); "${value}" is not.`
    : `the ${p.noun} warning limit must be above the ${p.noun} alarm limit (${alarm}${p.unit}); "${value}" is not.`);
}

/**
 * Every control with its value: the stored one, or its default when none is
 * stored. `stored` is `{ key: value }`. Answers `[{ ...control, value,
 * isDefault }]` in controlsFor(projectLanes) order.
 */
export function withValues(stored = {}, projectLanes = []) {
  return controlsFor(projectLanes).map((c) => {
    const value = Object.hasOwn(stored, c.key) ? stored[c.key] : c.default;
    return { ...c, value, isDefault: value === c.default };
  });
}

/** The `settings` command's lines: `name=value`, one per control, defaults included. */
export function settingLines(controls) {
  return controls.map((c) => `${c.key}=${c.value}`);
}
