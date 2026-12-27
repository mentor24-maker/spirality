/**
 * How much of its plan a Claude account has used (SP-798): one tiny Haiku
 * run signed in as that account, reading the usage report Claude Code prints
 * with every run. The lanes ask the same question the same way before a pass
 * (scripts/lib/usageProbe.mjs); the arguments and the reading are shared
 * (lib/usageCutoff.js). It spends a few tokens of that account's quota.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeEnv, hideToken } from './titleSuggest.mjs';

const require = createRequire(import.meta.url);
const { PROBE_ARGS, parseUsage } = require('../lib/usageCutoff.js');

const LIMIT_MS = 60_000;

/** Claude's own words for a run that failed, from its result line; '' when it gave none. */
function failureSaid(text) {
  for (const line of String(text).split('\n').reverse()) {
    if (!line.includes('"result"')) continue;
    try {
      const ev = JSON.parse(line);
      if (ev.type === 'result') return ev.is_error ? String(ev.result ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    } catch { /* not a whole line */ }
  }
  return '';
}

/**
 * `{ windows: [{ window, utilization, resetsAt }] }`, or `{ problem }` in
 * plain words. Never rejects, and never answers the token.
 */
export function readAccountUsage({ command = 'claude', token, run = spawn, limitMs = LIMIT_MS }) {
  const dir = mkdtempSync(join(tmpdir(), 'account-usage-'));
  const env = { ...claudeEnv(token) };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return new Promise((resolve) => {
    let out = '';
    let late = false;
    let settled = false;
    const finish = (answer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rmSync(dir, { recursive: true, force: true });
      resolve(answer);
    };
    const child = run(command, [...PROBE_ARGS], { cwd: dir, env, stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => { late = true; child.kill('SIGKILL'); }, limitMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => { out += c; });
    child.on('error', (err) => finish({ problem: `Claude could not be run (${err.code ?? 'failed'})` }));
    child.on('close', () => {
      const windows = parseUsage(out).map((w) => ({ window: w.window, utilization: w.utilization, resetsAt: w.resetsAtMs ? new Date(w.resetsAtMs).toISOString() : null }));
      if (windows.length) return finish({ windows });
      const said = hideToken(failureSaid(out), token);
      finish({ problem: late ? `Claude did not answer within ${Math.round(limitMs / 1000)} seconds` : said ? `Claude said: ${said}` : 'Claude reported no usage for this account' });
    });
  });
}
