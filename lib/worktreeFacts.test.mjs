// SP-662: what stale-worktrees reads before a folder may go, run against a
// real scratch repository (lib/worktreeFacts.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readFiles, offList, baseUnderCleanMerges, missingFromGitHub, parseLsof, readPrograms, programUsing, programBlocking, isVirtualMachine, onlyNextBlocks, sameButGeneratedLines, splitToolFiles, setAside, readDockerMounts, folderKb } from './worktreeFacts.mjs';

/** A repository with an `origin/main`, and a `work` branch one commit off it. */
function scratch(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-facts-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (file, text) => { writeFileSync(join(dir, file), text); git('add', '-A'); git('commit', '-q', '-m', file); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  commit('.gitignore', 'node_modules/\n*.local\ndata/\n');
  git('checkout', '-q', '-b', 'work');
  const prHead = commit('mine.txt', 'mine\n');
  git('checkout', '-q', 'main');
  const main = commit('theirs.txt', 'theirs\n');
  git('update-ref', 'refs/remotes/origin/main', main);
  git('checkout', '-q', '--detach', prHead);
  return { dir, git, commit, prHead, main };
}

test('readFiles names untracked and edited files, and the ignored ones apart', (t) => {
  const s = scratch(t);
  assert.deepEqual(readFiles(s.dir), { changed: [], codes: [], ignored: [] });
  writeFileSync(join(s.dir, 'AGENTS.md'), 'x');
  writeFileSync(join(s.dir, 'mine.txt'), 'edited');
  writeFileSync(join(s.dir, 'env.local'), 'x');
  for (const d of ['node_modules', 'data']) { mkdirSync(join(s.dir, d)); writeFileSync(join(s.dir, d, 'f'), 'x'); }
  const files = readFiles(s.dir);
  assert.deepEqual([...files.changed].sort(), ['AGENTS.md', 'mine.txt']);
  assert.deepEqual([...files.ignored].sort(), ['data/', 'env.local', 'node_modules/']);
  assert.deepEqual(files.codes, [' M', '??']);
  assert.equal(readFiles(join(s.dir, 'nothing-here')), null);
});

test('offList keeps only what neither the built-in names nor the list cover', () => {
  const paths = ['node_modules/', 'web/node_modules/', '.DS_Store', 'run.log', 'site/.vercel/', 'other/.vercel/', '.env.local', 'data/'];
  assert.deepEqual(offList(paths, []), ['run.log', 'site/.vercel/', 'other/.vercel/', '.env.local', 'data/']);
  assert.deepEqual(offList(paths, ['*.log', 'site/.vercel']), ['other/.vercel/', '.env.local', 'data/']);
});

test('a clean merge of main onto a commit is stepped under; the same merge with a hand edit is not', (t) => {
  const s = scratch(t);
  s.git('merge', '-q', '--no-ff', '--no-edit', 'origin/main');
  const clean = s.git('rev-parse', 'HEAD');
  assert.equal(baseUnderCleanMerges(s.dir, clean), s.prHead);
  // The merge commit is made again, not missing from GitHub.
  assert.equal(missingFromGitHub(s.dir, baseUnderCleanMerges(s.dir, clean), { number: 1, headRefOid: s.prHead }), 0);
  writeFileSync(join(s.dir, 'mine.txt'), 'fixed by hand\n');
  s.git('commit', '-q', '-a', '--amend', '--no-edit');
  const edited = s.git('rev-parse', 'HEAD');
  assert.equal(baseUnderCleanMerges(s.dir, edited), edited);
  assert.equal(missingFromGitHub(s.dir, edited, { number: 1, headRefOid: s.prHead }), 1);
});

test('the walk stops at a pull request head that is itself a clean merge of main', (t) => {
  const s = scratch(t);
  s.git('merge', '-q', '--no-ff', '--no-edit', 'origin/main');
  const m1 = s.git('rev-parse', 'HEAD');
  const main2 = s.git('rev-parse', 'origin/main');
  s.git('checkout', '-q', 'main');
  const newer = s.commit('newer.txt', 'newer\n');
  s.git('update-ref', 'refs/remotes/origin/main', newer);
  s.git('checkout', '-q', '--detach', m1);
  s.git('merge', '-q', '--no-ff', '--no-edit', 'origin/main');
  const m2 = s.git('rev-parse', 'HEAD');
  assert.notEqual(main2, newer);
  assert.equal(baseUnderCleanMerges(s.dir, m2, (c) => c === m1), m1);
  assert.equal(baseUnderCleanMerges(s.dir, m2), s.prHead);
});

test('commits that are not in the pull request or on an origin branch are counted; an unknown head is not guessed', (t) => {
  const s = scratch(t);
  assert.equal(missingFromGitHub(s.dir, s.prHead, { number: 1, headRefOid: s.prHead }), 0);
  const local = s.commit('local.txt', 'never pushed\n');
  assert.equal(missingFromGitHub(s.dir, local, { number: 1, headRefOid: s.prHead }), 1);
  // A leftover origin branch is not trusted: GitHub may have deleted it.
  s.git('update-ref', 'refs/remotes/origin/work', local);
  assert.equal(missingFromGitHub(s.dir, local, { number: 1, headRefOid: s.prHead }), 1);
  assert.equal(missingFromGitHub(s.dir, local, { number: 1, headRefOid: '0'.repeat(40) }), null);
  assert.equal(missingFromGitHub(s.dir, local, null), null);
});

test('a program standing in the folder, holding a file in it or naming it is found; a neighbour is not', () => {
  const programs = {
    files: parseLsof('p10\ncnode\nfcwd\nn/w/one\np11\ncvim\nf4\nn/w/two/a.txt\np12\ncbash\nfcwd\nn/w/three-review\n'),
    commands: [{ pid: 13, command: '/usr/bin/python3 /w/four/serve.py' }],
  };
  assert.equal(programUsing(programs, '/w/one', 1), 'node (process 10)');
  assert.equal(programUsing(programs, '/w/two', 1), 'vim (process 11)');
  assert.equal(programUsing(programs, '/w/four', 1), 'python3 (process 13)');
  assert.equal(programUsing(programs, '/w/three', 1), '');
  assert.equal(programUsing(null, '/w/one', 1), null);
});

test('readPrograms sees a real program standing in a folder', { skip: spawnSync('lsof', ['-v']).error ? 'no lsof on this machine' : false }, (t) => {
  const s = scratch(t);
  const here = process.cwd();
  t.after(() => process.chdir(here));
  process.chdir(s.dir);
  const programs = readPrograms();
  assert.ok(programs, 'the list was read');
  // This process stands in the folder; ask as if it were somebody else.
  assert.match(programUsing(programs, s.dir, -1), /\(process \d+\)/);
});

test('folderKb measures a folder, and says null for one that is not there', (t) => {
  const s = scratch(t);
  assert.ok(folderKb(s.dir) > 0);
  assert.equal(folderKb(join(s.dir, 'nothing-here')), null);
});

const BLOCK = '<!-- BEGIN:nextjs-agent-rules -->\n\n## This is NOT the Next.js you know\n\n<!-- END:nextjs-agent-rules -->';

test('AGENTS.md is generated only when nothing is outside Next.js\'s own marked blocks', () => {
  assert.equal(onlyNextBlocks(`${BLOCK}\n`), true);
  assert.equal(onlyNextBlocks(`${BLOCK}\n\n${BLOCK.replaceAll('rules', 'feedback')}\n`), true);
  assert.equal(onlyNextBlocks(`${BLOCK}\nOne line added by hand.\n`), false);
  assert.equal(onlyNextBlocks(`Mine first.\n${BLOCK}\n`), false);
  assert.equal(onlyNextBlocks('<!-- BEGIN:nextjs-agent-rules -->\nno end'), false);
  assert.equal(onlyNextBlocks(''), false);
  assert.equal(onlyNextBlocks('Hand written, no blocks'), false);
});

test('next-env.d.ts matches when only its generated import and reference lines differ', () => {
  const a = '/// <reference types="next" />\nimport "./.next/types/routes.d.ts";\n\n// NOTE: do not edit\n';
  const b = '/// <reference types="next" />\nimport "./.next/dev/types/routes.d.ts";\n\n// NOTE: do not edit\n';
  assert.equal(sameButGeneratedLines(a, b), true);
  assert.equal(sameButGeneratedLines(a, `${b}const x = 1;\n`), false);
  assert.equal(sameButGeneratedLines(a, b.replace('do not edit', 'edited by hand')), false);
  assert.equal(sameButGeneratedLines(a, a.replace('import "./.next', 'import "./src')), false);
});

test('splitToolFiles proves tool files by content and setAside deletes or restores only those', (t) => {
  const s = scratch(t);
  s.commit('next-env.d.ts', '/// <reference types="next" />\nimport "./.next/types/routes.d.ts";\n// NOTE\n');
  writeFileSync(join(s.dir, 'next-env.d.ts'), '/// <reference types="next" />\nimport "./.next/dev/types/routes.d.ts";\n// NOTE\n');
  writeFileSync(join(s.dir, 'AGENTS.md'), `${BLOCK}\n`);
  let split = splitToolFiles(s.dir, readFiles(s.dir));
  assert.deepEqual(split.tool.map((f) => `${f.path}:${f.how}`).sort(), ['AGENTS.md:delete', 'next-env.d.ts:restore']);
  assert.deepEqual(split.rest, []);
  assert.equal(setAside(s.dir, split.tool), '');
  assert.deepEqual(readFiles(s.dir).changed, []);
  // A hand edit in either keeps it in `rest`.
  writeFileSync(join(s.dir, 'AGENTS.md'), `${BLOCK}\nmine\n`);
  writeFileSync(join(s.dir, 'next-env.d.ts'), '// hand written\n');
  split = splitToolFiles(s.dir, readFiles(s.dir));
  assert.deepEqual(split.tool, []);
  assert.deepEqual(split.rest.sort(), ['AGENTS.md', 'next-env.d.ts']);
  // A tracked AGENTS.md is never deleted, whatever it holds.
  s.commit('AGENTS.md', `${BLOCK}\n`);
  writeFileSync(join(s.dir, 'AGENTS.md'), `${BLOCK}\n\n`);
  assert.deepEqual(splitToolFiles(s.dir, readFiles(s.dir)).tool.filter((f) => f.path === 'AGENTS.md'), []);
});

test('the virtual machine holds a folder only when a container mounts it or Docker cannot be read', () => {
  const vm = { files: [{ pid: 20, name: 'com.apple.Virtualization.Virtua', path: '/w/one/src' }], commands: [] };
  const both = { files: [...vm.files, { pid: 21, name: 'node', path: '/w/one' }], commands: [] };
  assert.equal(isVirtualMachine('com.apple.Virtualization.Virtua'), true);
  assert.equal(isVirtualMachine('node'), false);
  assert.equal(programBlocking(vm, '/w/one', () => ['/elsewhere'], 1), '');
  assert.equal(programBlocking(vm, '/w/one', () => [], 1), '');
  assert.match(programBlocking(vm, '/w/one', () => ['/w/one/src'], 1), /and a container mounts it$/);
  assert.match(programBlocking(vm, '/w/one', () => ['/w/one'], 1), /container mounts/);
  assert.match(programBlocking(vm, '/w/one', () => null, 1), /Docker could not be read/);
  assert.equal(programBlocking(vm, '/w/one-more', () => [], 1), '');
  assert.equal(programBlocking(both, '/w/one', () => [], 1), 'node (process 21)');
  assert.equal(programBlocking(null, '/w/one', () => [], 1), null);
});

test('next-env.d.ts: a hand-added reference to another package is not generated (SP-808 review 1)', () => {
  const a = '/// <reference types="next" />\nimport "./.next/types/routes.d.ts";\n';
  assert.equal(sameButGeneratedLines(a, `/// <reference types="next-auth" />\n${a}`), false);
  assert.equal(sameButGeneratedLines(a, `/// <reference types="next/image-types/global" />\n${a}`), true);
  assert.equal(sameButGeneratedLines(a, `${a}import "./src/secret.ts";\n`), false);
  assert.equal(sameButGeneratedLines(a, `${a}import "./mine/.next/x.ts";\n`), false);
});

test('a staged next-env.d.ts is restored from HEAD so the removal is not refused (SP-808 review 3)', (t) => {
  const s = scratch(t);
  s.commit('next-env.d.ts', '/// <reference types="next" />\nimport "./.next/types/routes.d.ts";\n');
  writeFileSync(join(s.dir, 'next-env.d.ts'), '/// <reference types="next" />\nimport "./.next/dev/types/routes.d.ts";\n');
  spawnSync('git', ['-C', s.dir, 'add', 'next-env.d.ts']);
  const split = splitToolFiles(s.dir, readFiles(s.dir));
  assert.deepEqual(split.tool.map((f) => f.path), ['next-env.d.ts']);
  assert.equal(setAside(s.dir, split.tool), '');
  assert.deepEqual(readFiles(s.dir).changed, []);
});

test('a container mounting a folder above the worktree keeps it (SP-808 review 4)', () => {
  const vm = { files: [{ pid: 20, name: 'com.apple.Virtualization.Virtua', path: '/r/.claude/worktrees/foo' }], commands: [] };
  assert.match(programBlocking(vm, '/r/.claude/worktrees/foo', () => ['/r'], 1), /container mounts/);
  assert.equal(programBlocking(vm, '/r/.claude/worktrees/foo', () => ['/rr'], 1), '');
});

test('setAside checks the content again and leaves a file changed in between (SP-808 review)', (t) => {
  const s = scratch(t);
  writeFileSync(join(s.dir, 'AGENTS.md'), `${BLOCK}\n`);
  const split = splitToolFiles(s.dir, readFiles(s.dir));
  writeFileSync(join(s.dir, 'AGENTS.md'), `${BLOCK}\nadded by hand\n`);
  assert.match(setAside(s.dir, split.tool), /changed since it was checked/);
  assert.deepEqual(readFiles(s.dir).changed, ['AGENTS.md']);
});

test('a silent Docker is cut off and read as unreadable (SP-808 review 5)', (t) => {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-facts-')));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nsleep 30\n');
  chmodSync(join(bin, 'docker'), 0o755);
  const was = process.env.PATH;
  process.env.PATH = `${bin}:${was}`;
  t.after(() => { process.env.PATH = was; });
  const start = Date.now();
  assert.equal(readDockerMounts(300), null);
  assert.ok(Date.now() - start < 5000);
});

// SP-812: slimming deletes only ignored, rebuildable folders, and nothing else.
import { slimFolders, newestEditMs } from './worktreeFacts.mjs';
import { symlinkSync, existsSync, readFileSync } from 'node:fs';

test('slimFolders clears ignored folders, and .env.local and tracked files survive', (t) => {
  const s = scratch(t);
  mkdirSync(join(s.dir, 'node_modules/pkg'), { recursive: true });
  writeFileSync(join(s.dir, 'node_modules/pkg/index.js'), 'x'.repeat(5000));
  writeFileSync(join(s.dir, '.env.local'), 'SECRET=1\n');
  const r = slimFolders(s.dir, ['node_modules']);
  assert.equal(r.ok, true, r.error);
  assert.ok(r.kb > 0);
  assert.equal(existsSync(join(s.dir, 'node_modules')), false);
  assert.equal(readFileSync(join(s.dir, '.env.local'), 'utf8'), 'SECRET=1\n');
  assert.equal(existsSync(join(s.dir, 'mine.txt')), true);
  // Already gone is fine.
  assert.equal(slimFolders(s.dir, ['node_modules']).ok, true);
});

test('slimFolders refuses a folder git does not ignore, a tracked one, an .env one, a link and an escape', (t) => {
  const s = scratch(t);
  mkdirSync(join(s.dir, 'work'), { recursive: true });
  writeFileSync(join(s.dir, 'work/a.txt'), 'x');
  assert.match(slimFolders(s.dir, ['work']).error, /not ignored/);
  mkdirSync(join(s.dir, 'data'));
  writeFileSync(join(s.dir, 'data/keep.txt'), 'tracked although data/ is ignored\n');
  s.git('add', '-f', 'data/keep.txt');
  assert.match(slimFolders(s.dir, ['data']).error, /not ignored|tracked file/);
  assert.equal(existsSync(join(s.dir, 'data/keep.txt')), true);
  mkdirSync(join(s.dir, '.env.d'));
  assert.match(slimFolders(s.dir, ['.env.d']).error, /not a folder slimming may clear/);
  mkdirSync(join(s.dir, 'supabase'));
  assert.match(slimFolders(s.dir, ['supabase']).error, /not a folder slimming may clear/);
  assert.match(slimFolders(s.dir, ['../elsewhere']).error, /not a folder slimming may clear/);
  mkdirSync(join(s.dir, 'real'));
  symlinkSync(join(s.dir, 'real'), join(s.dir, 'node_modules'));
  assert.match(slimFolders(s.dir, ['node_modules']).error, /not a folder/);
  assert.equal(existsSync(join(s.dir, 'real')), true);
});

test('newestEditMs is 0 for no files, the newest time otherwise, and NaN for one that is gone', (t) => {
  const s = scratch(t);
  assert.equal(newestEditMs(s.dir, []), 0);
  assert.ok(newestEditMs(s.dir, ['mine.txt']) > 0);
  assert.ok(Number.isNaN(newestEditMs(s.dir, ['mine.txt', 'nope.txt'])));
});

import { onSlimList, SLIMMABLE } from './worktreeFacts.mjs';

test('the slimming list is packages and build output only: .next yes, a hosting link and coverage no (SP-812)', () => {
  assert.ok(SLIMMABLE.includes('.next'));
  assert.equal(onSlimList('node_modules/'), true);
  assert.equal(onSlimList('apps/web/.next/'), true);
  assert.equal(onSlimList('sites/tracker-page/.vercel/'), false);
  assert.equal(onSlimList('coverage/'), false, 'the clean-up list is wider than the slimming list');
  assert.equal(onSlimList('dist/'), false);
  assert.equal(onSlimList('dist/', ['dist']), true, 'a project adds its own with slimmableFolders');
});

import { holdsProtectedName, folderWrittenMs } from './worktreeFacts.mjs';

test('a listed folder that holds an .env file is left (SP-812 review)', (t) => {
  const s = scratch(t);
  mkdirSync(join(s.dir, 'data', 'x'), { recursive: true });
  writeFileSync(join(s.dir, 'data', 'x', '.env.local'), 'KEY=1\n');
  assert.equal(holdsProtectedName(join(s.dir, 'data')), true);
  assert.match(slimFolders(s.dir, ['data']).error, /\.env or supabase/);
  assert.equal(existsSync(join(s.dir, 'data', 'x', '.env.local')), true);
  assert.equal(holdsProtectedName(join(s.dir, 'nowhere')), true, 'unreadable keeps the folder');
  assert.ok(Number.isFinite(folderWrittenMs(s.dir, 'data')));
  assert.ok(Number.isNaN(folderWrittenMs(s.dir, 'nowhere')));
});
