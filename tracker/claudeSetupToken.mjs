/**
 * A Claude account's long-lived sign-in, made from the Settings page
 * (SP-798) instead of a Terminal on the Mini: this runs the official
 * `claude setup-token` in a terminal of its own (setup_token.exp), hands back
 * the sign-in link it prints, types in the one-time code the person copied
 * from that page, and answers the token.
 *
 * The token exists only in this process's memory on its way to Doppler. It is
 * never logged, never in an error's words and never sent to the page. The
 * code is worth nothing elsewhere: only the run that made the link can use it.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./setup_token.exp', import.meta.url));

/** How long the link may take to appear, and the token after the code. */
export const LINK_LIMIT_MS = 45_000;
export const TOKEN_LIMIT_MS = 90_000;

/** A sign-in that did not work, in plain words that never hold the token or the code. */
export class SetupTokenError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** What a terminal drew, as plain text: a cursor move along the line reads as a space, every other control is dropped. */
export function plainText(drawn) {
  return String(drawn)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[\d*[CG]/g, ' ')
    .replace(/\x1b\[[0-9;?<=>]*[A-Za-z]/g, '')
    .replace(/\x1b[^[\]]/g, '')
    .replace(/\r/g, '\n');
}

/** The sign-in link, once the whole of it has arrived, on Claude's own addresses only; else null. */
export function linkIn(drawn) {
  const m = /(https:\/\/(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)\/[^\s\x07\x1b]*oauth\/authorize\?[^\s\x07\x1b]+)[\s\x07\x1b]/.exec(String(drawn));
  return m ? m[1] : null;
}

/** The token, once the whole of it has arrived; else null. */
export function tokenIn(drawn) {
  return /(sk-ant-oat\d+-[A-Za-z0-9_-]{20,})\s/.exec(plainText(drawn))?.[1] ?? null;
}

/** Is this what the sign-in page gives to copy? One word of the characters such a code uses, so nothing typed can be a control key. */
export const codeValid = (code) => typeof code === 'string' && /^[A-Za-z0-9_\-#.~%=&+/:?]{8,4000}$/.test(code);

/** The run's environment: no sign-in of the tracker's own, and no browser opened on this machine. */
export function setupEnv(env = process.env) {
  const out = { ...env, BROWSER: '/usr/bin/true', TERM: 'xterm-256color' };
  for (const key of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'DOPPLER_TOKEN']) delete out[key];
  return out;
}

/**
 * Start one sign-in. Answers `{ link, submit, cancel }`: `link` resolves to
 * the address to open; `submit(code)` resolves to the token; `cancel()` ends
 * it. Every failure is a SetupTokenError, and ends the run: a new link is
 * needed after one.
 */
export function startSetupToken({ command = 'claude', run = spawn, linkLimitMs = LINK_LIMIT_MS, tokenLimitMs = TOKEN_LIMIT_MS } = {}) {
  const child = run('/usr/bin/expect', ['-f', SCRIPT, command], { env: setupEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
  let drawn = '';
  let ended = null;
  let look = () => {};
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { drawn += chunk; look(); });
  child.on('error', (err) => { ended ??= `it could not start (${err.code ?? 'failed'})`; look(); });
  child.on('close', () => { ended ??= 'it ended early'; drawn += '\n'; look(); });

  const cancel = () => {
    ended ??= 'it was cancelled';
    child.stdin.end();
    child.kill('SIGTERM');
    look();
  };
  /** Wait until `find()` answers something (a value, or an Error to refuse with), the run ends, or time is up. */
  const until = (find, ms, what) => new Promise((resolve, reject) => {
    const done = (settle, value) => { clearTimeout(timer); look = () => {}; settle(value); };
    const fail = (code, message) => { done(reject, new SetupTokenError(code, message)); cancel(); };
    const timer = setTimeout(() => fail('too-slow', `Claude did not give ${what} within ${Math.round(ms / 1000)} seconds. Get a new sign-in link and try again.`), ms);
    look = () => {
      const found = find();
      if (found instanceof SetupTokenError) return fail(found.code, found.message);
      if (found) return done(resolve, found);
      if (ended) fail('ended', `The sign-in stopped before Claude gave ${what}: ${ended}. Get a new sign-in link and try again.`);
    };
    look();
  });

  const link = until(() => linkIn(drawn), linkLimitMs, 'a sign-in link');
  link.catch(() => {});
  return {
    link,
    async submit(code) {
      if (!codeValid(code)) throw new SetupTokenError('bad-code', 'That is not a sign-in code: copy the whole code the Claude page shows, with nothing before or after it.');
      drawn = '';
      const token = until(() => {
        const got = tokenIn(drawn);
        if (got) return got;
        const refused = /OAuth error: ([^\n]+)\n/.exec(plainText(drawn));
        return refused ? new SetupTokenError('refused', `Claude did not accept that code (${refused[1].trim().split(code).join('[code]').slice(0, 200)}) Get a new sign-in link and try again.`) : null;
      }, tokenLimitMs, 'the sign-in token');
      child.stdin.write(`${code}\n`);
      const value = await token;
      drawn = '';
      cancel();
      return value;
    },
    cancel,
  };
}
