#!/usr/bin/env node
/**
 * ticketModel.mjs — the Claude model the build lane runs a pass on when its
 * model setting is "By Ticket" (SP-493), chosen from the type of the ticket
 * the pass is about to claim.
 *
 *   node scripts/lib/ticketModel.mjs   → claude-haiku-5-5 SP-12 documentation   (exit 0)
 *                                      → one line saying why                      (exit 1)
 *
 * THE RULE, one table (TYPE_MODELS): documentation and operational work on
 * Haiku, fix and untyped work on Sonnet, feature (and any type not in the
 * table) on Opus. Review and intake never use it.
 *
 * THE LOOK-AHEAD. The runner learns the ticket only when the pass claims it,
 * so this reads it first the way the pass will: `pass-reconcile`, then the first line of
 * `queue --claimable` (Rework before Queued), then `get` for its type. The
 * lane builds one ticket at a time, so the two agree except in a rare race.
 * Anything that cannot be read is a failure with one line saying why, and the
 * runner then runs the pass on Claude's default.
 */
import { realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { lastSaid, READ_TIMEOUT_MS } from './wakeSetting.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const OPUS = 'claude-opus-5-5';
export const SONNET = 'claude-sonnet-5-5';
export const HAIKU = 'claude-haiku-5-5';

/** Ticket type → model. A type not here, and a ticket with none, are handled by modelForType. */
export const TYPE_MODELS = Object.freeze({
  documentation: HAIKU,
  operational: HAIKU,
  fix: SONNET,
  feature: OPUS,
});

/** No type at all runs on Sonnet; a type the table does not know runs on Opus, the cautious end. */
export function modelForType(type) {
  const t = String(type ?? '').trim().toLowerCase();
  if (t === '' || t === '(none)') return SONNET;
  return TYPE_MODELS[t] ?? OPUS;
}

/** The ticket id on the first task line of `queue --claimable`'s output, or null. */
export function firstClaimable(text) {
  for (const line of String(text ?? '').split('\n')) {
    const m = /^([A-Z][A-Z0-9]*-[0-9]+)\t/.exec(line);
    if (m) return m[1];
  }
  return null;
}

/** The `type:` line of `get`'s header: its value, `(none)` when blank, or undefined when there is no such line. */
export function typeFromGet(text) {
  for (const line of String(text ?? '').split('\n')) {
    if (line === '---') break;
    const m = /^type:\s*(.*)$/.exec(line);
    if (m) return m[1].trim() || '(none)';
  }
  return undefined;
}

function defaultRun(args) {
  const r = spawnSync('npm', ['run', '--silent', 'clickup', '--', ...args], { cwd: REPO, encoding: 'utf8', timeout: READ_TIMEOUT_MS });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ?? null };
}

function failed(what, r) {
  if (r.error?.code === 'ETIMEDOUT') return `${what} took longer than ${READ_TIMEOUT_MS / 1000}s and was stopped`;
  if (r.error) return `${what} could not run (${r.error.code || r.error.message})`;
  return `${what} failed (exit ${r.status ?? 'without a code'}${lastSaid(r.stderr) ? `: ${lastSaid(r.stderr)}` : ''})`;
}

/**
 * `{ code: 0, line: '<model> <ticket> <type>' }`, or `{ code: 1, line }`
 * saying why no model could be chosen. `run(args)` is a stand-in for tests.
 */
export function chooseModel({ run = defaultRun } = {}) {
  // The pass's own first step: a ticket a dead pass left in Building goes back
  // to Rework, which the queue reads first. Exit 0 and 3 are both normal.
  const rec = run(['pass-reconcile']);
  if (rec.error || (rec.status !== 0 && rec.status !== 3)) return { code: 1, line: failed('pass-reconcile', rec) };
  const q = run(['queue', '--claimable']);
  if (q.error || q.status !== 0) return { code: 1, line: failed('the queue read', q) };
  const id = firstClaimable(q.stdout);
  if (id == null) return { code: 1, line: 'nothing to claim yet, so no ticket to choose a model from' };
  const g = run(['get', '--task', id]);
  if (g.error || g.status !== 0) return { code: 1, line: failed(`reading ${id}`, g) };
  const type = typeFromGet(g.stdout);
  if (type === undefined) return { code: 1, line: `${id} printed no type line` };
  return { code: 0, line: `${modelForType(type)} ${id} ${type === '(none)' ? 'no type' : type}` };
}

function runAsCommand() {
  try {
    return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (runAsCommand()) {
  const { code, line } = chooseModel();
  console.log(line);
  process.exit(code);
}
