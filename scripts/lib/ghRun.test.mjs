/**
 * SP-449: the door's `gh` reads a big answer in full, and names an answer
 * bigger than its limit as too big, never "not a list" or "gh failed". A
 * stand-in `gh` prints a JSON list of the size each test asks for.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGh, ghFailure, GH_MAX_BUFFER, limitWords } from './ghRun.mjs';

/** Prints a JSON list of about argv[2] bytes: pull requests with long bodies. */
const FAKE_GH = `#!/usr/bin/env node
const want = Number(process.argv[2]);
const body = 'x'.repeat(3000);
const prs = [];
let size = 2;
for (let n = 1; size < want; n += 1) {
  const pr = { number: n, state: 'MERGED', headRefName: 'b' + n, headRefOid: 'a'.repeat(40), body };
  size += JSON.stringify(pr).length + 1;
  prs.push(pr);
}
process.stdout.write(JSON.stringify(prs));
`;

function fakeGh() {
  const dir = mkdtempSync(join(tmpdir(), 'gh-run-'));
  const bin = join(dir, 'gh');
  writeFileSync(bin, FAKE_GH);
  chmodSync(bin, 0o755);
  return bin;
}

test('the limit is at least 64 MB', () => {
  assert.ok(GH_MAX_BUFFER >= 64 * 1024 * 1024);
  assert.equal(limitWords(GH_MAX_BUFFER), '64 MB');
});

test('a 1.2 MB list of pull requests reads in full', () => {
  const out = runGh(['1200000'], { command: fakeGh() });
  assert.equal(out.ok, true);
  assert.equal(out.tooBig, false);
  assert.ok(out.stdout.length >= 1200000, `read ${out.stdout.length} bytes`);
  const prs = JSON.parse(out.stdout);
  assert.ok(Array.isArray(prs) && prs.length > 300);
});

test('an answer over the limit is named as too big, with the limit, never "not a list"', () => {
  const out = runGh(['300000'], { command: fakeGh(), maxBuffer: 100000 });
  assert.equal(out.ok, false);
  assert.equal(out.tooBig, true);
  const why = ghFailure(out);
  assert.match(why, /larger than the 100000 bytes limit/);
  assert.doesNotMatch(why, /not a list|gh failed/);
  const big = ghFailure({ ...out, maxBuffer: GH_MAX_BUFFER });
  assert.match(big, /larger than the 64 MB limit/);
});

test('other failures read as before', () => {
  assert.equal(ghFailure({ ok: false, tooBig: false, stdout: '', stderr: 'HTTP 502\nmore' }), 'HTTP 502');
  assert.equal(ghFailure({ ok: false, tooBig: false, stdout: '', stderr: '' }), 'gh failed');
  assert.equal(ghFailure({ ok: true, tooBig: false, stdout: '{}', stderr: '' }), 'GitHub answered with something that is not a list');
});

test("the door runs gh only through runGh, and stale-worktrees reports through ghFailure", () => {
  const door = readFileSync(fileURLToPath(new URL('../clickup.mjs', import.meta.url)), 'utf8');
  assert.match(door, /function gh\(args\) \{\n {2}return runGh\(args\);\n\}/);
  assert.doesNotMatch(door, /spawnSync\('gh'/);
  const start = door.indexOf("} else if (cmd === 'stale-worktrees') {");
  const branch = door.slice(start, door.indexOf('} else if (cmd ===', start + 10));
  assert.match(branch, /could not be listed: \$\{ghFailure\(prsOut\)\}/);
});
