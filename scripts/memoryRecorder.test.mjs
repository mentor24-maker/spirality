// The memory recorder (scripts/memory_recorder.sh, SP-523): one block a run,
// the oldest dropped past the limits, the needed readings in each block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, statSync, mkdirSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'memory_recorder.sh');

// A folder of stand-in readings tools first on PATH, so the test is the same on any machine.
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'memrec-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const tool = (name, body) => { writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 }); };
  tool('memory_pressure', 'echo "System-wide memory free percentage: 71%"');
  tool('vm_stat', 'echo "Pages free: 5775."');
  tool('sysctl', 'if [ "$1" = "-n" ]; then echo 71; else echo "vm.swapusage: total = 3072.00M  used = 2212.38M  free = 859.62M"; fi');
  return { dir, bin, out: join(dir, 'logs', 'readings.txt') };
}

function record(s, env = {}) {
  return spawnSync('/bin/bash', [SCRIPT, s.out], {
    encoding: 'utf8',
    env: { PATH: `${s.bin}:/usr/bin:/bin:/usr/sbin`, HOME: s.dir, ...env },
  });
}

const blocks = (file) => readFileSync(file, 'utf8').split('\n').filter((l) => l.startsWith('=== '));

test('one run appends one block headed by Mountain time, with every reading, and exits 0', () => {
  const s = scratch();
  try {
    const r = record(s);
    assert.equal(r.status, 0, r.stderr);
    const text = readFileSync(s.out, 'utf8');
    assert.equal(blocks(s.out).length, 1);
    assert.match(text, /^=== \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} M[SD]T \| /);
    for (const want of [
      '--- memory_pressure', 'System-wide memory free percentage: 71%',
      '--- vm_stat', 'Pages free: 5775.',
      '--- sysctl vm.swapusage', 'vm.swapusage: total = 3072.00M',
      '--- sysctl kern.memorystatus_level',
      '--- the 10 biggest processes by memory',
      '--- processes in disk wait (state U)',
    ]) assert.ok(text.includes(want), `missing: ${want}`);
    record(s);
    assert.equal(blocks(s.out).length, 2, 'a second run appends, never rewrites');
    assert.ok(!existsSync(`${s.out}.lock`), 'the lock is released');
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('a missing tool is said in the block, never fatal', () => {
  const s = scratch();
  try {
    // A PATH of only the tools the script itself needs, so the real vm_stat is not found.
    rmSync(join(s.bin, 'vm_stat'));
    for (const t of ['bash', 'uptime', 'sed', 'date', 'ps', 'awk', 'grep', 'wc', 'tr', 'tail', 'head', 'find', 'mkdir', 'rmdir', 'mv', 'sync', 'dirname', 'cat']) {
      for (const d of ['/usr/bin', '/bin', '/usr/sbin']) {
        if (existsSync(join(d, t))) { symlinkSync(join(d, t), join(s.bin, t)); break; }
      }
    }
    const r = record(s, { PATH: s.bin });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(readFileSync(s.out, 'utf8').includes('--- vm_stat\n(no such command: vm_stat)'));
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('past the block limit plus its slack, the oldest blocks go and the newest stay', () => {
  const s = scratch();
  try {
    mkdirSync(dirname(s.out), { recursive: true });
    const old = Array.from({ length: 70 }, (_, i) => `=== old ${i}\nline\n`).join('');
    writeFileSync(s.out, old);
    const r = record(s, { MEMORY_RECORDER_MAX_BLOCKS: '5' });
    assert.equal(r.status, 0, r.stderr);
    const kept = blocks(s.out);
    assert.equal(kept.length, 5);
    assert.equal(kept[0], '=== old 66');
    assert.match(kept[4], /^=== \d{4}-/, 'the new block is the newest');
    assert.ok(!readdirSync(dirname(s.out)).some((f) => f.endsWith('.tmp')));
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('past the size cap, the oldest blocks go until it fits, cut at a whole block', () => {
  const s = scratch();
  try {
    mkdirSync(dirname(s.out), { recursive: true });
    const pad = 'x'.repeat(1000);
    writeFileSync(s.out, Array.from({ length: 50 }, (_, i) => `=== old ${i}\n${pad}\n`).join(''));
    const r = record(s, { MEMORY_RECORDER_MAX_BYTES: '10000' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(statSync(s.out).size <= 10000);
    assert.match(readFileSync(s.out, 'utf8'), /^=== /, 'starts at a block heading');
    assert.match(blocks(s.out).at(-1), /^=== \d{4}-/);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('a fresh lock makes the run exit 0 doing nothing; an old one is taken over', () => {
  const s = scratch();
  try {
    mkdirSync(`${s.out}.lock`, { recursive: true });
    assert.equal(record(s).status, 0);
    assert.ok(!existsSync(s.out), 'nothing written while another run holds the lock');
    const old = new Date(Date.now() - 10 * 60 * 1000);
    spawnSync('touch', ['-t', `${old.getFullYear()}${String(old.getMonth() + 1).padStart(2, '0')}${String(old.getDate()).padStart(2, '0')}${String(old.getHours()).padStart(2, '0')}${String(old.getMinutes()).padStart(2, '0')}`, `${s.out}.lock`]);
    assert.equal(record(s).status, 0);
    assert.equal(blocks(s.out).length, 1);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('no argument is a usage error', () => {
  const r = spawnSync('/bin/bash', [SCRIPT], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});
