#!/usr/bin/env node
/**
 * usageProbe.mjs — is the Claude account this pass is about to use past the
 * usage cutoff Dane set on the Settings page? (SP-647)
 *
 *   node scripts/lib/usageProbe.mjs
 *     → over <seconds> <sentence>     past the cutoff: treat the account as out for <seconds>
 *     → under 0 <sentence>            run the pass
 *     → unknown 0 <sentence>          could not tell: run the pass as before
 *
 * It reads the cutoff (`usage.stop-at`) with the door's `settings` command,
 * then makes one tiny run, `claude -p ok` on Haiku with no tools, no MCP
 * servers and no saved session, in an empty folder so no project's rules are
 * loaded, and reads the usage report Claude prints with it (lib/usageCutoff.js).
 * The run signs in the way the pass will: the runner puts the pass's token in
 * this process's environment (CLAUDE_CODE_OAUTH_TOKEN) and nowhere else.
 *
 * NOTHING HERE MAY STOP A PASS ON A GUESS. Any failure answers `unknown 0`,
 * and the runner runs the pass as before. Exit is always 0.
 *
 * CLAUDE_BIN names the claude program (the runner passes its own); USAGE_PROBE_OUTPUT
 * names a file to read instead of running Claude, for tests.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultRead, lastSaid } from './wakeSetting.mjs';

const require = createRequire(import.meta.url);
const cutoff = require('../../lib/usageCutoff.js');

/** How long the tiny run may take before it counts as failed, in milliseconds. */
const PROBE_TIMEOUT_MS = 90_000;

function probeOutput() {
  if (process.env.USAGE_PROBE_OUTPUT) return { text: readFileSync(process.env.USAGE_PROBE_OUTPUT, 'utf8') };
  const bin = process.env.CLAUDE_BIN || 'claude';
  const dir = mkdtempSync(join(tmpdir(), 'usage-probe-'));
  try {
    const r = spawnSync(bin, ['-p', 'Reply with the single word ok.', '--model', 'haiku', '--output-format', 'stream-json', '--verbose',
      '--tools', '', '--strict-mcp-config', '--no-session-persistence'], { cwd: dir, encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.error) return { problem: `the usage check could not run Claude (${r.error.code || r.error.message})` };
    return { text: r.stdout ?? '', problem: r.status === 0 ? '' : `the usage check's Claude run exited ${r.status}${lastSaid(r.stderr) ? ` (${lastSaid(r.stderr)})` : ''}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let line;
try {
  const read = process.env.USAGE_PROBE_SETTINGS != null ? { status: 0, stdout: process.env.USAGE_PROBE_SETTINGS } : defaultRead();
  const { pct, note } = read.status === 0
    ? cutoff.stopPctFrom(read.stdout)
    : { pct: cutoff.DEFAULT_STOP_PCT, note: `the tracker's settings could not be read, so the cutoff is ${cutoff.DEFAULT_STOP_PCT}%` };
  if (note) console.error(`[usage-probe] ${note}`);
  if (pct >= 100) {
    line = 'under 0 the usage cutoff is off (100%)';
  } else {
    const out = probeOutput();
    const v = cutoff.usageVerdict({ usage: cutoff.parseUsage(out.text), stopPct: pct, nowMs: Date.now() });
    if (v.kind === 'unknown' && out.problem) line = `unknown 0 ${out.problem}, so the pass runs as before`;
    else line = `${v.kind} ${v.seconds} ${v.sentence}`;
  }
} catch (err) {
  line = `unknown 0 the usage check failed (${err?.message || err}), so the pass runs as before`;
}
console.log(line.replace(/\s+/g, ' ').trim());
process.exit(0);
