/**
 * plistDrift.mjs — does each launchd job on this machine run the command the
 * installer would write today? (SP-499)
 *
 * A change to a plist in scripts/install_loop_runner.sh reaches the Mini only
 * when the installer is run there. On 12/1 the nightly backup's plist still
 * ran `node tracker/backup.mjs` after SP-453 and SP-458 made it run
 * scripts/run_backup.sh, so the log trim and the backup-failure ALARM never
 * ran, and the change passed as Live. This compares what is installed with
 * what the installer prints, and says so.
 *
 * Only `ProgramArguments` is compared, item by item: the command and its
 * arguments, which for a lane include its interval. An environment value, a
 * start time or a working folder that differs is not reported (it would warn
 * every day and be ignored).
 *
 * The expected side is the installer's `--print-expected-plists` output: one
 * `=== <path>` line per plist, then the plist. Every path in it is where that
 * plist would be written, so this never needs to know a project's name.
 * Nothing here reads a folder it was not given: the tests hand it scratch
 * folders, never ~/Library/LaunchAgents or /Library/LaunchDaemons.
 *
 * Pure but for the files it is asked to read (`readFile`, `exists`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

const UNESCAPES = [['&lt;', '<'], ['&gt;', '>'], ['&quot;', '"'], ['&apos;', "'"], ['&amp;', '&']];
const unescape = (s) => UNESCAPES.reduce((acc, [from, to]) => acc.split(from).join(to), s);

/**
 * The strings of a plist's `ProgramArguments`, in order, or null when the text
 * has none (not a plist, or not the text form the installer writes).
 */
export function programArguments(text) {
  const lines = String(text ?? '').split('\n');
  const at = lines.findIndex((l) => l.includes('<key>ProgramArguments</key>'));
  if (at === -1) return null;
  const args = [];
  let inArray = false;
  for (const l of lines.slice(at + 1)) {
    if (!inArray) {
      if (l.includes('<array>')) inArray = true;
      else if (l.trim()) return null; // something other than the array follows the key
      continue;
    }
    if (l.includes('</array>')) return args.length ? args : null;
    const m = /<string>(.*)<\/string>/.exec(l);
    if (m) args.push(unescape(m[1]));
  }
  return null; // the array never closed
}

/** `=== <path>` blocks of `--print-expected-plists` output: [{ path, text }]. */
export function parseExpected(output) {
  const blocks = [];
  for (const line of String(output ?? '').split('\n')) {
    const m = /^=== (.+)$/.exec(line);
    if (m) blocks.push({ path: m[1], lines: [] });
    else if (blocks.length) blocks[blocks.length - 1].lines.push(line);
  }
  return blocks.map((b) => ({ path: b.path, text: b.lines.join('\n') }));
}

/** The job's short name from its plist path: com.spirality.tracker-backup.plist -> tracker-backup. */
export function jobName(path) {
  const label = basename(path).replace(/\.plist$/, '');
  return label.slice(label.lastIndexOf('.') + 1);
}

const words = (args) => args.join(' ');
const sameArgs = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Compare every job the installer would write with what is installed.
 *
 * `expected` is parseExpected's list; `daemonsDir` is the folder of system
 * services (a path in `expected` under it is a system service's, any other is
 * a desktop-session job's). A job is checked against its system copy when one
 * is installed, else its desktop-session copy; one installed nowhere has no
 * result (nothing runs, so nothing is out of date).
 *
 * Each result: { job, label, kind: 'system'|'agent', path, status, installed,
 * expected, why } where status is 'ok', 'drift' or 'unreadable'.
 */
export function compareJobs({ expected, daemonsDir, readFile = (p) => readFileSync(p, 'utf8'), exists = existsSync }) {
  const daemons = resolve(daemonsDir);
  const byLabel = new Map();
  for (const e of expected) {
    const label = basename(e.path).replace(/\.plist$/, '');
    const entry = byLabel.get(label) || {};
    entry[resolve(dirname(e.path)) === daemons ? 'system' : 'agent'] = e;
    byLabel.set(label, entry);
  }
  const results = [];
  for (const [label, copies] of byLabel) {
    const kind = copies.system && exists(copies.system.path) ? 'system' : copies.agent && exists(copies.agent.path) ? 'agent' : null;
    if (!kind) continue;
    const want = copies[kind];
    const result = { job: jobName(want.path), label, kind, path: want.path, status: 'ok', installed: null, expected: null, why: '' };
    const wantArgs = programArguments(want.text);
    let text;
    try {
      text = readFile(want.path);
    } catch (err) {
      results.push({ ...result, status: 'unreadable', why: `${want.path} could not be read (${String(err?.code || err?.message || err)})` });
      continue;
    }
    const haveArgs = programArguments(text);
    if (!haveArgs) {
      results.push({ ...result, status: 'unreadable', why: `${want.path} has no ProgramArguments this check can read` });
      continue;
    }
    if (!wantArgs) {
      results.push({ ...result, status: 'unreadable', why: `the installer's own plist for ${label} has no ProgramArguments this check can read` });
      continue;
    }
    result.installed = haveArgs;
    result.expected = wantArgs;
    if (!sameArgs(haveArgs, wantArgs)) result.status = 'drift';
    results.push(result);
  }
  return results;
}

/**
 * The command that updates one out-of-date job: a system service needs sudo
 * and the system install; a desktop-session job, a plain install. A job whose
 * program was swapped (a project's wizard copy, first argument differs) is
 * only replaced with the take-over command when one is given.
 */
export function updateCommand(result, { agentCommand, systemCommand, takeOverCommand = '' }) {
  if (result.kind === 'system') return systemCommand;
  if (takeOverCommand && result.installed?.[0] !== result.expected?.[0]) return takeOverCommand;
  return agentCommand;
}

/** The `command:` line of --status for one result. */
export function statusLine(result, commands) {
  if (result.status === 'unreadable') return `command:  could not be checked: ${result.why}`;
  if (result.status === 'ok') return 'command:  up to date';
  return `command:  OUT OF DATE: installed runs ${words(result.installed)}, the installer now writes ${words(result.expected)}. Run ${updateCommand(result, commands)} to update it.`;
}

/** What the daily check remembers having said: the out-of-date list, as one comparable text. */
export function signature(results, commands) {
  return results
    .filter((r) => r.status === 'drift')
    .map((r) => `${r.label}\t${words(r.installed)}\t${words(r.expected)}\t${updateCommand(r, commands)}`)
    .sort()
    .join('\n');
}

/** The one warning for the bus, or '' when nothing is out of date. */
export function renderPost(results, commands, { node = 'this machine', when = '' } = {}) {
  const drift = results.filter((r) => r.status === 'drift');
  if (!drift.length) return '';
  const lines = [`Warning: ${drift.length === 1 ? 'a job' : `${drift.length} jobs`} on ${node} run${drift.length === 1 ? 's' : ''} an older command than the installer now writes${when ? ` (checked ${when})` : ''}. A change to a plist only reaches the machine when the installer is run there, so until then the old command keeps running.`];
  for (const r of drift) {
    lines.push('');
    lines.push(`${r.label}: installed runs ${words(r.installed)}`);
    lines.push(`  the installer now writes ${words(r.expected)}`);
    lines.push(`  to update it, run: ${updateCommand(r, commands)}`);
  }
  return lines.join('\n');
}

/**
 * The daily check: compare, and post one warning when the out-of-date list is
 * new. `state` is { read(): string, write(text): string|null (an error text),
 * clear(): void }. Returns { code, lines }:
 *   0  nothing out of date, or the same list was already said, or posted
 *   1  the post did not land (not remembered, so the next day tries again)
 * A list that became empty clears the memory, so a job that drifts again is
 * said at once. A plist that could not be read is a line, never a post.
 */
export async function checkAndPost({ expected, daemonsDir, commands, state, post, node, when, dry = false, readFile, exists }) {
  const results = compareJobs({ expected, daemonsDir, readFile, exists });
  const lines = [];
  for (const r of results.filter((x) => x.status === 'unreadable')) lines.push(`plist drift: ${r.job}: could not be checked: ${r.why}`);
  const drift = results.filter((r) => r.status === 'drift');
  if (!drift.length) {
    if (!dry) state.clear();
    lines.push(`plist drift: ${results.length} job(s) checked, every command is up to date`);
    return { code: 0, lines, results };
  }
  const sig = signature(results, commands);
  const text = renderPost(results, commands, { node, when });
  if (dry) {
    lines.push('plist drift: --dry-run — this is what would go to the bus, and nothing was sent:', '', text);
    return { code: 0, lines, results };
  }
  if (state.read().trim() === sig) {
    lines.push(`plist drift: ${drift.length} job(s) out of date (${drift.map((r) => r.job).join(', ')}), already said; not posting again`);
    return { code: 0, lines, results };
  }
  const sent = await post(text);
  if (!sent.ok) {
    lines.push(`plist drift: could NOT post ${drift.length} out-of-date job(s) to the bus (${String(sent.why).slice(0, 300)}). Not remembered, so the next check tries again.`);
    return { code: 1, lines, results };
  }
  const err = state.write(sig);
  if (err) lines.push(`plist drift: posted, but what was said could not be remembered (${err}), so the next check may say it again.`);
  lines.push(`plist drift: ${drift.length} out-of-date job(s) (${drift.map((r) => r.job).join(', ')}) posted to the bus`);
  return { code: 0, lines, results };
}
