/**
 * Run a card's `Check: project NAME` line (SP-629). The card carries a name
 * only: the command is looked up in the project's own settings file
 * (`cardChecks`), so text on a ticket can never make the relay run anything.
 * The command is a list run with no shell, from the project's checkout, with
 * the check's short time limit, and without the tracker's sign-in. Exit 0 is
 * true, 3 is not true yet, anything else is "cannot tell". Only the first
 * line it prints is kept, with secret values hidden (lib/appChecks.js).
 * `run` is handed in so a test never starts a real process.
 */
import { spawnSync } from 'node:child_process';
import cardCheck from '../../lib/cardCheck.js';
import appChecks from '../../lib/appChecks.js';

/** The environment a check gets: the lane's own, less the tracker's sign-in. */
function checkEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('TRACKER_')));
}

/** The verdict for a `{ kind: 'project', name }` check. */
export function runProjectCheck(check, config, { cwd, env = process.env, run = spawnSync } = {}) {
  const entry = (config.cardChecks || []).find((c) => c.name === check.name);
  if (!entry) return cardCheck.evaluateProjectCheck({ name: check.name, run: null });
  const childEnv = checkEnv(env);
  const r = run(entry.command[0], entry.command.slice(1), {
    cwd, env: childEnv, encoding: 'utf8', shell: false, timeout: entry.timeoutSeconds * 1000, maxBuffer: 1024 * 1024,
  });
  const timedOut = Boolean(r.error && r.error.code === 'ETIMEDOUT');
  const said = r.error
    ? appChecks.firstLine(appChecks.redact(r.error.code || r.error.message, childEnv))
    : appChecks.firstLine(appChecks.redact(r.stdout, childEnv)) || appChecks.firstLine(appChecks.redact(r.stderr, childEnv));
  return cardCheck.evaluateProjectCheck({
    name: check.name,
    timeoutSeconds: entry.timeoutSeconds,
    run: { code: r.status, signal: r.signal, timedOut, error: timedOut ? null : r.error, line: said },
  });
}
