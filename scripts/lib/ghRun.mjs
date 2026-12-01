/**
 * The door's one way to run `gh` (SP-449). Node's spawnSync keeps at most
 * 1 MB of a child's output unless told otherwise, and Spirality's list of
 * every pull request with its body passed that on 2026-11-30 (1.11 MB), so
 * `stale-worktrees` read half a list and called it "not a list". The limit
 * here is 64 MB, and an answer bigger than it is named as exactly that.
 */
import { spawnSync } from 'node:child_process';

export const GH_MAX_BUFFER = 64 * 1024 * 1024;

/** "64 MB" for a whole number of megabytes, else the bytes. */
export function limitWords(bytes) {
  const mb = bytes / (1024 * 1024);
  return Number.isInteger(mb) ? `${mb} MB` : `${bytes} bytes`;
}

/**
 * Run `gh` with `args`. `{ ok, stdout, stderr, tooBig }`: `tooBig` is true
 * when the answer was larger than `maxBuffer` (spawnSync's ENOBUFS), and
 * then `ok` is false whatever the exit status, because the output is cut.
 * `command` and `maxBuffer` are for tests.
 */
export function runGh(args, { command = 'gh', maxBuffer = GH_MAX_BUFFER } = {}) {
  const out = spawnSync(command, args, { encoding: 'utf8', maxBuffer });
  const tooBig = out.error?.code === 'ENOBUFS';
  return {
    ok: !tooBig && out.status === 0,
    stdout: String(out.stdout || ''),
    stderr: String(out.stderr || ''),
    tooBig,
    maxBuffer,
  };
}

/**
 * Why a `runGh` answer could not be used, in plain words: too much output
 * (naming the limit), gh's own first line of complaint, or "gh failed".
 * `notList` is what to say when gh succeeded but its answer was not what
 * the caller expected.
 */
export function ghFailure(out, notList = 'GitHub answered with something that is not a list') {
  if (out.tooBig) return `GitHub's answer was larger than the ${limitWords(out.maxBuffer)} limit the door reads, so it was cut off and not used`;
  if (out.ok) return notList;
  return out.stderr.trim().split('\n')[0] || 'gh failed';
}
