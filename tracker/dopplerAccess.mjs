/**
 * How the tracker server reaches Doppler for its own keys (the mail names
 * and the long-lived Claude sign-in).
 *
 * The machine's own Doppler login lives in the desktop session's login
 * keychain, which stays locked until someone logs in. Run as a system
 * service that macOS starts at boot (scripts/install_loop_runner.sh
 * --system-tracker), the server would find it locked after a restart with
 * nobody logged in, and email and suggestions would stay off. So the server
 * reads Doppler with the lanes' own service token, the file the project
 * config's `dopplerLaneTokenFile` names: it reads the project's
 * `dopplerConfig` and nothing else, which is the only config the server
 * reads, and it needs no keychain.
 *
 * The token is handed to each `doppler` command as DOPPLER_TOKEN in that
 * command's own environment, never on a command line and never in a log.
 * A file that is not named, missing, unreadable, empty or not a single word
 * leaves the server on the machine's own login, as before, and the one log
 * line says why: the server never stops for it.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { loadProjectConfig } from '../lib/projectConfig.mjs';

/** `~/x` -> `<home>/x`; anything else unchanged. */
export function expandHome(path, home = homedir()) {
  return typeof path === 'string' && /^~(\/|$)/.test(path) ? path.replace(/^~/, home) : path;
}

/**
 * `{ run, line }`: `run` is execFile, promised, that hands DOPPLER_TOKEN to
 * every command it starts when a token was found; `line` is the one log line
 * saying how the server reaches Doppler (never the value).
 */
export function dopplerAccess({
  env = process.env,
  loadConfig = loadProjectConfig,
  read = (file) => readFileSync(file, 'utf8'),
  home = homedir(),
  exec = promisify(execFile),
} = {}) {
  const own = (why) => ({
    run: exec,
    line: `Doppler: through this machine's own login, because ${why}. That login is locked after a restart with nobody logged in, so email and suggestions stay off until someone logs in.`,
  });
  if (env.DOPPLER_TOKEN) return { run: exec, line: "Doppler: through the DOPPLER_TOKEN in the server's own environment (the value is not shown)." };
  let config;
  try { config = loadConfig(); } catch (err) { return own(`the project config is not usable (${err.message})`); }
  const named = config.dopplerLaneTokenFile;
  if (!named) return own('the project config names no dopplerLaneTokenFile');
  const file = expandHome(named, home);
  let text;
  try { text = read(file); } catch (err) {
    return own(err?.code === 'ENOENT' ? `there is no file at ${file} (dopplerLaneTokenFile)` : `${file} (dopplerLaneTokenFile) could not be read (${err?.code ?? 'failed'})`);
  }
  const token = String(text).replace(/\r?\n$/, '');
  if (!token) return own(`${file} (dopplerLaneTokenFile) is empty`);
  if (/\s/.test(token)) return own(`${file} (dopplerLaneTokenFile) does not hold a single word, so it is not used`);
  const run = (cmd, args, opts = {}) => exec(cmd, args, { ...opts, env: { ...(opts.env ?? env), DOPPLER_TOKEN: token } });
  return {
    run,
    line: `Doppler: through the lanes' service token from ${file}, which reads ${config.dopplerProject}/${config.dopplerConfig} only and needs no login (the value is not shown).`,
  };
}

/**
 * How the server writes to Doppler: only the Settings page's AI Account
 * section does (SP-642, SP-798), and only through its own token, the file the project
 * config's `dopplerWriteTokenFile` names. That token can write the project's
 * `dopplerConfig`; the lanes' token (above) stays read-only. There is no
 * fallback to the machine's own login (locked at boot, and wider than this
 * needs): a file that is not named, missing, unreadable, empty or not a
 * single word answers `{ run: null, why }` and the control stays off.
 * Answers `{ run, line }` or `{ run: null, why, line }`; never the value.
 */
export function dopplerWriteAccess({
  env = process.env,
  loadConfig = loadProjectConfig,
  read = (file) => readFileSync(file, 'utf8'),
  home = homedir(),
  exec = promisify(execFile),
} = {}) {
  const off = (why) => ({ run: null, why, line: `account switch: off, because ${why}.` });
  let config;
  try { config = loadConfig(); } catch (err) { return off(`the project config is not usable (${err.message})`); }
  const named = config.dopplerWriteTokenFile;
  if (!named) return off('the project config names no dopplerWriteTokenFile');
  const file = expandHome(named, home);
  let text;
  try { text = read(file); } catch (err) {
    return off(err?.code === 'ENOENT' ? `there is no file at ${file} (dopplerWriteTokenFile)` : `${file} (dopplerWriteTokenFile) could not be read (${err?.code ?? 'failed'})`);
  }
  const token = String(text).replace(/\r?\n$/, '');
  if (!token) return off(`${file} (dopplerWriteTokenFile) is empty`);
  if (/\s/.test(token)) return off(`${file} (dopplerWriteTokenFile) does not hold a single word`);
  const run = (cmd, args, opts = {}) => exec(cmd, args, { ...opts, env: { ...(opts.env ?? env), DOPPLER_TOKEN: token } });
  return { run, line: `account switch: on, writing ${config.dopplerProject}/${config.dopplerConfig} through the token in ${file} (the value is not shown).` };
}
