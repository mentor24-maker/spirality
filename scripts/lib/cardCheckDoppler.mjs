/**
 * Run a card's `Check: secret ...` line (SP-627): list the NAMES saved in the
 * project's own Doppler project and config, never a value, the way
 * `npm run doctor` does. The project and config come from the settings file;
 * nothing project-specific is written here. `run` is handed in so a test never
 * starts a real process.
 */
import { spawnSync } from 'node:child_process';
import cardCheck from '../../lib/cardCheck.js';

/** @returns {{ names: Set<string> } | { error: string }} */
export function listSecretNames({ dopplerProject, dopplerConfig }, run = spawnSync) {
  if (!dopplerProject || !dopplerConfig) {
    return { error: 'the project config names no dopplerProject and dopplerConfig' };
  }
  const r = run('doppler', [
    'secrets', '--project', dopplerProject, '--config', dopplerConfig, '--only-names', '--json', '--no-check-version',
  ], { encoding: 'utf8', timeout: 30000 });
  if (r.error) return { error: `could not run the doppler command (${r.error.code || r.error.message})` };
  let parsed;
  try { parsed = JSON.parse(r.stdout); } catch { parsed = null; }
  if (r.status !== 0 || !parsed || typeof parsed !== 'object' || parsed.error) {
    return { error: String((parsed && parsed.error) || (r.stderr || '').trim() || `doppler exited ${r.status}`).slice(0, 200) };
  }
  return { names: new Set(Object.keys(parsed)) };
}

/** The check's verdict for a `{ kind: 'secret', names }` check, from a live read. */
export function runSecretCheck(check, config, run = spawnSync) {
  const read = listSecretNames(config, run);
  return cardCheck.evaluateSecretCheck({ names: check.names, listed: read.names || null, why: read.error });
}
