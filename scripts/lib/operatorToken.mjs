/**
 * Where the operator's own tracker sign-in lives in Doppler, and how the
 * tools run by hand read it (SP-465).
 *
 * The lanes read the project config's `dopplerConfig`. The operator's own
 * sign-in may not sit there: a lane that could read it could post a merge
 * word as the operator. So the project that runs the tracker names a config
 * of its own for it, `dopplerOperatorConfig`, and the lanes' Doppler access
 * is a service token that reads `dopplerConfig` only (`dopplerLaneTokenFile`,
 * scripts/loop_runner.sh). `scripts/move_operator_token.sh` moves it there.
 *
 * The tools that need the operator's sign-in (`npm run tracker:test-text`,
 * `npm run tracker:signins`, `npm run tracker:switch-check`) still run under
 * `doppler run` on `dopplerConfig`, for everything else they need, and read
 * the operator's sign-in on its own from `dopplerOperatorConfig` with this
 * module. With no `dopplerOperatorConfig` set, nothing changes: the sign-in
 * is the one `doppler run` already put in the environment.
 *
 * The value is never printed, never put in an error and never on a command
 * line (ps shows command lines); it comes back on doppler's stdout only.
 */
import { spawnSync } from 'node:child_process';
import { TRACKER_SEATS } from './expectedSecrets.mjs';

/** The operator's seat's secret name: the one human seat. */
export const OPERATOR_SECRET = TRACKER_SEATS.find((s) => s.kind === 'human').secret;

/** The Doppler config holding the operator's sign-in. */
export function operatorConfigName(config) {
  return config.dopplerOperatorConfig ?? config.dopplerConfig;
}

/** The Doppler config one tracker seat's secret is kept in. */
export function secretConfigName(config, secret) {
  return secret === OPERATOR_SECRET ? operatorConfigName(config) : config.dopplerConfig;
}

/** Runs doppler; returns `{ status, stdout, stderr }` and never throws for an exit code. */
export function runDoppler(args) {
  const r = spawnSync('doppler', [...args, '--no-check-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) return { status: null, stdout: '', stderr: `could not run doppler (${r.error.code})` };
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

export class OperatorTokenError extends Error {}

/**
 * The operator's sign-in: `{ token, where }`, `token` null when Doppler holds
 * none there. Throws OperatorTokenError when the config cannot be read (it
 * does not exist yet, or this Doppler login may not read it), naming the
 * config and never the value.
 */
export function readOperatorToken({ config, env = process.env, doppler = runDoppler }) {
  const where = `${config.dopplerProject}/${operatorConfigName(config)}`;
  if (!config.dopplerOperatorConfig) return { token: env[OPERATOR_SECRET] || null, where };
  const r = doppler(['secrets', 'get', OPERATOR_SECRET, '--project', config.dopplerProject, '--config', config.dopplerOperatorConfig, '--plain']);
  if (r.status === 0) {
    const token = String(r.stdout).replace(/\n$/, '');
    return { token: token || null, where };
  }
  if (/could not find requested secret/i.test(r.stderr)) return { token: null, where };
  throw new OperatorTokenError(`Doppler ${where}, where the project config keeps ${OPERATOR_SECRET}, could not be read (doppler ${r.status == null ? 'did not run' : `exited ${r.status}`}). If that config does not exist yet, run scripts/move_operator_token.sh on the tracker's machine; it makes it and moves the sign-in there.`);
}

/**
 * `env` with the operator's sign-in taken from where the config keeps it:
 * the one in `env` is dropped when `dopplerOperatorConfig` is set, so a stale
 * copy left in `dopplerConfig` is never used.
 */
export function withOperatorToken({ config, env = process.env, doppler = runDoppler }) {
  if (!config.dopplerOperatorConfig) return env;
  const { token } = readOperatorToken({ config, env, doppler });
  const out = { ...env };
  delete out[OPERATOR_SECRET];
  if (token) out[OPERATOR_SECRET] = token;
  return out;
}
