/**
 * The ONE list of secret names a project expects in Doppler. A ticket that
 * adds a key adds a line here, so `npm run doctor` starts reporting it the
 * moment the code depends on it. Names only: no value ever appears in this
 * repository (it is public). Which Doppler project and config to look in is
 * the project config's `dopplerProject` and `dopplerConfig` (doctorTarget).
 *
 * The substrate holds no database and no deploy. The ClickUp token is a
 * reference to StarCaster's (one token to rotate for every project). The
 * tracker tokens are one sign-in per actor (docs/TRACKER_MVP.md, "Running
 * it"), made by `tracker/admin.mjs create-actor` and piped straight into
 * Doppler. The tracker's hand-over email needs the Resend key and the
 * address it goes to (tracker/notify.mjs).
 *
 * A key marked `trackerHome` is needed only by the project that runs the
 * tracker service (its config sets `trackerPort`): the operator's own
 * sign-in and the hand-over email. Any other project never needs them.
 *
 * A key marked `lanesHome` is needed only by the project whose folder every
 * lane on the machine runs from (scripts/loop_runner.sh): Spirality's. That is
 * the same project that runs the tracker, so it is told the same way, by
 * `trackerPort`. The lanes' long-lived Claude sign-in (SP-385) is one: one
 * token, read by the runner in that folder, serves every project's lanes.
 *
 * A key marked `clickup` is needed only by a project that still talks to
 * ClickUp (usesClickUp): its `tracker` is `"clickup"`, or its
 * `loopQueueListId` names a real ClickUp list (not `"0"`). A project never
 * on ClickUp, or one whose list is now an archive (Spirality since SP-22),
 * has `tracker` `"api"` and ClickUp ids `"0"`, and is never asked for it.
 */
import { ProjectConfigError } from '../../lib/projectConfig.mjs';
import { CLAUDE_ACCOUNT_SWITCH_KEY, CLAUDE_PAID_API_KEY_NAME, CLAUDE_PAID_API_SWITCH_KEY, CLAUDE_PLAIN_TOKEN_KEY, CLAUDE_TOKEN_KEY_PREFIX, claudeSignIn } from './claudeAccount.mjs';

export { claudeSignIn };

/**
 * Who signs in to the tracker, and the Doppler secret holding each one's
 * token. A loop's actor is named after its skill (the relay after itself);
 * the operator's actor takes the project config's `operatorName`. The
 * `handRun` seat is the one a session started by hand signs in as, when no
 * runner names a seat (scripts/tracker/apiTracker.mjs, trackerTokenEnv).
 * `tracker/signins.mjs create` makes exactly these for the project that
 * runs the tracker. Any other project signs in with the machine seats only,
 * under the same secret names in its own Doppler project, its actors named
 * for it (`normie loop-build`): seatsForConfig in tracker/signins.mjs.
 *
 * The `app` seat is the project's live website (StarCaster's on Vercel):
 * it files the site's bug reports as tickets and posts its alarms to the
 * project's bus (SP-279). It is a seat of its own so those read as the
 * website's, never as `hand-run`. Its token is made here like any other;
 * putting it into the website's host is the operator's paste.
 *
 * These are the built-in seats every project has. A project that runs a lane
 * of its own adds a machine seat for it by naming it in its project config's
 * `projectLanes` (laneSeats below); no project's lane names live here.
 */
export const TRACKER_SEATS = [
  { secret: 'TRACKER_TOKEN_OPERATOR', kind: 'human', name: null, what: "the operator's own tracker sign-in, for the page" },
  { secret: 'TRACKER_TOKEN_LOOP_BUILD', kind: 'machine', name: 'loop-build', what: "the build loop's tracker sign-in" },
  { secret: 'TRACKER_TOKEN_LOOP_REVIEW', kind: 'machine', name: 'loop-review', what: "the review loop's tracker sign-in" },
  { secret: 'TRACKER_TOKEN_LOOP_INTAKE', kind: 'machine', name: 'loop-intake', what: "the intake loop's tracker sign-in" },
  { secret: 'TRACKER_TOKEN_RELAY', kind: 'machine', name: 'relay', what: "the relay's tracker sign-in" },
  { secret: 'TRACKER_TOKEN_HAND_RUN', kind: 'machine', name: 'hand-run', handRun: true, what: "a hand-run session's tracker sign-in" },
  { secret: 'TRACKER_TOKEN_APP', kind: 'machine', name: 'app', app: true, what: "the project's live website's tracker sign-in, for its bug reports and alarms" },
];

/** The secret a lane's runner names (scripts/loop_runner.sh): loop-handoff -> TRACKER_TOKEN_LOOP_HANDOFF. */
export const laneSecret = (lane) => `TRACKER_TOKEN_${String(lane).toUpperCase().replaceAll('-', '_')}`;

/**
 * The machine seats a project's own lanes sign in with, one per name in its
 * config's `projectLanes` (lib/projectConfig.mjs checks each name's form).
 * A lane whose name or secret is already a built-in seat's is refused: it
 * would share that seat's token, so two lanes' writes would read as one.
 */
export function laneSeats(config, seats = TRACKER_SEATS) {
  return (config?.projectLanes ?? []).map((lane) => {
    const secret = laneSecret(lane);
    // lib/projectConfig.mjs already refuses these when the config loads
    // (RESERVED_LANE_NAMES); this is the backstop for a config built by hand.
    const taken = seats.find((s) => s.secret === secret || s.name === lane);
    if (taken || secret === 'TRACKER_TOKEN_NAME') {
      throw new ProjectConfigError(`"projectLanes" names "${lane}", whose secret ${secret} is already ${taken ? 'a built-in tracker seat\'s' : 'the variable every runner sets to say which secret to read'}; a project's own lane needs a name of its own`);
    }
    return { secret, kind: 'machine', name: lane, projectLane: true, what: `the ${lane} lane's tracker sign-in (named in projectLanes)` };
  });
}

/** Every seat one project signs in with: the built-in ones, then its own lanes' (laneSeats). */
export function projectSeats(config, seats = TRACKER_SEATS) {
  return [...seats, ...laneSeats(config, seats)];
}

export const EXPECTED_SECRETS = [
  { name: 'CLICKUP_API_TOKEN', clickup: true, what: 'the ClickUp token, for scripts only' },
  ...TRACKER_SEATS.map(({ secret, kind, what }) => ({ name: secret, what, ...(kind === 'human' ? { trackerHome: true } : {}) })),
  { name: 'RESEND_API_KEY', trackerHome: true, what: 'the Resend key the tracker sends the hand-over email with' },
  { name: 'TRACKER_NOTIFY_TO', trackerHome: true, what: "the operator's address for the hand-over email" },
  // The plain key keeps working until it is retired (SP-581); an account's own
  // token, picked by the switch, stands in for it (claudeSignIn, doctorReport).
  { name: CLAUDE_PLAIN_TOKEN_KEY, lanesHome: true, plainClaudeToken: true, what: "the lanes' long-lived Claude sign-in (claude setup-token), stored by scripts/claude_token_to_doppler.sh" },
  { name: CLAUDE_ACCOUNT_SWITCH_KEY, lanesHome: true, optional: true, what: `the account the lanes sign in as; its token is ${CLAUDE_TOKEN_KEY_PREFIX}<ACCOUNT> (scripts/claude_account_switch.sh)` },
  { name: CLAUDE_PAID_API_KEY_NAME, lanesHome: true, optional: true, what: 'the paid Anthropic API key the lanes use when every plan account is out and the switch below is on (SP-891); never stored as ANTHROPIC_API_KEY' },
  { name: CLAUDE_PAID_API_SWITCH_KEY, lanesHome: true, optional: true, what: 'set to on to let the lanes use the paid API key; absent means never' },
];

/**
 * Whether a project still talks to ClickUp, from its project config alone:
 * its tracker is ClickUp (`tracker` left out means `"clickup"`), or its
 * `loopQueueListId` is a real list rather than the `"0"` of a project that
 * was never there.
 */
export function usesClickUp(config) {
  return (config.tracker ?? 'clickup') === 'clickup' || !/^0+$/.test(String(config.loopQueueListId));
}

/**
 * What doctor checks for one project, from its project config: the Doppler
 * project and config to look in, and the keys that project needs there
 * (the `trackerHome` and `lanesHome` ones only when it runs the tracker,
 * `trackerPort` set; the `clickup` ones only when usesClickUp), and one
 * sign-in per lane its
 * `projectLanes` names (laneSeats).
 * Returns `{ project, configs, expected }` for doctorReport and formatReport.
 */
export function doctorTarget(config, secrets = EXPECTED_SECRETS) {
  const home = config.trackerPort != null;
  const clickup = usesClickUp(config);
  const lanesConfig = config.dopplerConfig;
  // The operator's own sign-in lives in a config of its own when the project
  // config names one (SP-465, scripts/lib/operatorToken.mjs): it is expected
  // there, and only there, so a copy left behind in the lanes' config is not
  // what doctor counts.
  const operatorConfig = home && config.dopplerOperatorConfig && config.dopplerOperatorConfig !== lanesConfig
    ? config.dopplerOperatorConfig : null;
  const operatorSecrets = new Set(TRACKER_SEATS.filter((s) => s.kind === 'human').map((s) => s.secret));
  const configs = operatorConfig ? [lanesConfig, operatorConfig] : [lanesConfig];
  const lanes = laneSeats(config).map(({ secret, what }) => ({ name: secret, what }));
  const expected = [...secrets, ...lanes]
    .filter((s) => (home || (!s.trackerHome && !s.lanesHome)) && (clickup || !s.clickup))
    .map(({ name, what, optional, plainClaudeToken }) => (operatorConfig && operatorSecrets.has(name)
      // A copy still in the lanes' config is one a lane can read: flagged,
      // never "not needed". While it is there, the operator's config's copy
      // may only be inherited from it (a branch config), so both show.
      ? { name, what, configs: [operatorConfig], notIn: [lanesConfig] }
      : { name, what, configs: [lanesConfig], ...(optional ? { optional } : {}), ...(plainClaudeToken ? { plainClaudeToken } : {}) }));
  return { project: config.dopplerProject, configs, expected };
}

/**
 * Compare what Doppler holds against the list. `present` maps a config name
 * to the set of names it holds, or to null when the config could not be read.
 * Returns one row per expected name and whether everything required is there.
 */
export function doctorReport(present, expected, configs, { switchValue = null } = {}) {
  // The plain Claude token is not needed while the switch names an account
  // whose token is stored (SP-583); an optional key (the switch) may be unset.
  const lanesNames = present[configs[0]];
  const viaAccount = lanesNames ? claudeSignIn(lanesNames, switchValue).via === 'account' : false;
  const rows = expected.map(({ name, configs: needed, notIn = [], optional, plainClaudeToken }) => ({
    name,
    cells: Object.fromEntries(configs.map((config) => {
      const names = present[config];
      if (notIn.includes(config)) {
        if (!names) return [config, 'unreadable'];
        return [config, names.has(name) ? 'MUST GO' : 'not needed'];
      }
      if (!needed.includes(config)) return [config, 'not needed'];
      if (!names) return [config, 'unreadable'];
      if (names.has(name)) return [config, 'present'];
      if (optional) return [config, 'not set'];
      if (plainClaudeToken && viaAccount) return [config, 'via account'];
      return [config, 'MISSING'];
    })),
  }));
  const ok = rows.every((row) => Object.values(row.cells).every((c) => c === 'present' || c === 'not needed' || c === 'not set' || c === 'via account'));
  return { rows, ok };
}

/** The report as a plain-text table, one line per name. */
export function formatReport({ rows }, configs) {
  const width = Math.max(4, ...rows.map((r) => r.name.length));
  const col = 12;
  const lines = [['NAME'.padEnd(width), ...configs.map((c) => c.padEnd(col))].join('  ').trimEnd()];
  for (const row of rows) {
    lines.push([row.name.padEnd(width), ...configs.map((c) => row.cells[c].padEnd(col))].join('  ').trimEnd());
  }
  return lines.join('\n');
}
