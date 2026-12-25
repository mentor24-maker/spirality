import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CopyError, render, applyEdits, templateVars, needs, verifyWorkflow, hasVerifyJob, verifyScriptFor,
  mergeNpmScripts, npmConflictMessage, replacedScriptLines, withClaudeSections, withIgnoreLines, planCopies, compareWithProject, ciVerdict, answersAsHandRun, oldCopyLists,
  mergeClaudeSettings, settingsMissing,
} from './onboardCopy.mjs';

const ANSWERS = {
  projectName: 'PressPlay', projectSlug: 'pressplay', trackerPrefix: 'PP', dopplerProject: 'pressplay',
  launchdPrefix: 'com.pressplay', checkoutDir: '/Users/x/WebApps/pressplay', checkCommand: 'npm run build',
  nodeVersion: '22', mergePhrases: ['merge', 'ship it'], hosting: null,
};
const HOME = { logDir: '~/loop-logs', trackerUrl: 'http://t.example:4180', githubRepo: 'o/spirality' };

test('render fills every placeholder and refuses an unknown one', () => {
  assert.equal(render('{{a}} and {{b}}', { a: 1, b: 'two' }), '1 and two');
  assert.throws(() => render('{{nope}}', {}, 'x.md'), (e) => e instanceof CopyError && /x\.md: no value for \{\{nope\}\}/.test(e.message));
  assert.throws(() => render('{{a}}', { a: null }), CopyError);
});

test('an edit must match exactly once; zero or two stops the copy, naming the file', () => {
  assert.equal(applyEdits('one Spirality two', [{ find: 'Spirality', replace: '{{n}}' }], { n: 'PressPlay' }, 'f'), 'one PressPlay two');
  assert.throws(() => applyEdits('nothing here', [{ find: 'Spirality', replace: 'x' }], {}, 'skills/a.md'), /skills\/a\.md: .*found it 0 times.*manifest\.json/);
  assert.throws(() => applyEdits('Spirality Spirality', [{ find: 'Spirality', replace: 'x' }], {}, 'f'), /found it 2 times/);
  // A "$&" in a value is text, not a replacement pattern.
  assert.equal(applyEdits('a X b', [{ find: 'X', replace: '{{v}}' }], { v: 'cost $&1' }, 'f'), 'a cost $&1 b');
});

test('the template values follow the answers: merge phrases, surface, visibility', () => {
  const v = templateVars(ANSWERS, HOME, { spiralityCommit: 'abc1234', visibility: 'PRIVATE' });
  assert.equal(v.firstMergePhrase, 'merge');
  assert.equal(v.otherMergePhrases, 'or `ship it`');
  assert.match(v.visibilityLine, /private, but Spirality's pages are public/);
  assert.match(v.reviewSurface, /^PressPlay's surface is usually a command/);
  assert.equal(v.logDir, '~/loop-logs');
  assert.equal(v.mergePhrasesText, '`merge` or `ship it`');
  assert.equal(v.spiralityRepo, 'o/spirality');
  const site = templateVars({ ...ANSWERS, hosting: 'Vercel', mergePhrases: ['merge'] }, HOME, { spiralityCommit: 'a', visibility: 'PUBLIC' });
  assert.equal(site.visibilityLine, 'This repository is public.');
  assert.match(site.reviewSurface, /^PressPlay is a website.*\n.*Vercel/);
  assert.equal(site.otherMergePhrases, 'the whole comment');
});

test('needs follows imports, extensionless requires and the runners\' source lines', () => {
  const files = {
    'scripts/clickup.mjs': "import { a } from '../lib/a.js';\nimport b from './lib/b.mjs';",
    'lib/a.js': "const c = require('./c');",
    'lib/c.js': '',
    'scripts/lib/b.mjs': '',
    'scripts/loop_runner.sh': 'source "$REPO/scripts/lib/helper.sh"\n"$REPO/scripts/run_with_time_limit.sh" 10 -- x',
    'scripts/lib/helper.sh': '',
    'scripts/run_with_time_limit.sh': '',
  };
  const read = (p) => (p in files ? files[p] : null);
  assert.deepEqual(needs(['scripts/clickup.mjs', 'scripts/loop_runner.sh'], read), {
    files: ['lib/a.js', 'lib/c.js', 'scripts/clickup.mjs', 'scripts/lib/b.mjs', 'scripts/lib/helper.sh', 'scripts/loop_runner.sh', 'scripts/run_with_time_limit.sh'],
    missing: [],
  });
  assert.deepEqual(needs(['lib/x.js'], (p) => (p === 'lib/x.js' ? "require('./gone')" : null)).missing, ['lib/gone.js']);
});

test('the workflow is one job named verify, running the check and no loop tests (SP-273)', () => {
  const yml = verifyWorkflow(ANSWERS);
  assert.match(yml, /^jobs:\n {2}verify:\n/m);
  assert.match(yml, /run: npm run build\n/);
  assert.doesNotMatch(yml, /test:loop/, 'the loop\'s tests live in Spirality, not the project');
  assert.match(yml, /node-version: "22"/);
  assert.ok(hasVerifyJob([yml]));
  assert.ok(hasVerifyJob(['name: CI\njobs:\n  lint:\n    x: 1\n  verify:\n    runs-on: u\n']));
  assert.ok(!hasVerifyJob(['name: CI\njobs:\n  build:\n    steps:\n      - name: verify\n']));
});

test('a project with no verify gets one: its check, and CI runs it (SP-121, SP-273)', () => {
  const manifest = JSON.parse(readFileSync(new URL('../scripts/onboard/manifest.json', import.meta.url), 'utf8'));
  const pkg = '{\n  "name": "pressplay",\n  "scripts": {\n    "build": "vite build"\n  }\n}\n';
  const v = verifyScriptFor(pkg, manifest.verifyIfAbsent, ANSWERS);
  assert.deepEqual(v, { add: 'npm run build', own: null });
  const merged = mergeNpmScripts(pkg, { ...manifest.npmScripts, verify: v.add });
  assert.equal(JSON.parse(merged.text).scripts.verify, 'npm run build');
  assert.deepEqual(merged.added, ['verify'], 'verify is the only npm command the setup adds');
  assert.equal(JSON.parse(merged.text).scripts.build, 'vite build');
  const yml = verifyWorkflow(ANSWERS, { verifyAdded: true });
  assert.match(yml, /^ {8}run: npm run verify\n/m);
  assert.doesNotMatch(yml, /run: npm run build|test:loop/, 'one command, the same one a pass runs');
  assert.equal(templateVars(ANSWERS, HOME, { spiralityCommit: 'a', visibility: 'PUBLIC' }).verifyMeaning, 'It runs `npm run build`, the same thing CI\'s `verify` check runs');
  // A verify that is already exactly this one (an earlier setup run) is the setup's, and kept as it is.
  const again = '{"scripts":{"build":"vite build","verify":"npm run build"}}';
  assert.deepEqual(verifyScriptFor(again, manifest.verifyIfAbsent, ANSWERS), { add: 'npm run build', own: null });
  assert.deepEqual(mergeNpmScripts(again, { verify: 'npm run build' }).kept, ['verify']);
  // A check that is itself npm run verify, with no verify script, has nothing to run.
  assert.throws(() => verifyScriptFor(pkg, manifest.verifyIfAbsent, { ...ANSWERS, checkCommand: 'npm run verify' }), /no verify script/);
});

test('a project with its own verify keeps it untouched, and CI runs the check as before', () => {
  const manifest = JSON.parse(readFileSync(new URL('../scripts/onboard/manifest.json', import.meta.url), 'utf8'));
  const pkg = '{"scripts":{"build":"vite build","verify":"npm run lint && npm run build"}}';
  const v = verifyScriptFor(pkg, manifest.verifyIfAbsent, ANSWERS);
  assert.deepEqual(v, { add: null, own: 'npm run lint && npm run build' });
  const merged = mergeNpmScripts(pkg, manifest.npmScripts);
  assert.equal(JSON.parse(merged.text).scripts.verify, 'npm run lint && npm run build');
  assert.ok(!merged.added.includes('verify'));
  assert.equal(verifyWorkflow(ANSWERS), verifyWorkflow(ANSWERS, { verifyAdded: false }));
  assert.match(templateVars(ANSWERS, HOME, { spiralityCommit: 'a', visibility: 'PUBLIC', ownVerify: v.own }).verifyMeaning, /^It is PressPlay's own `verify` script \(`npm run lint && npm run build`\)/);
  assert.throws(() => verifyScriptFor('{', '', ANSWERS), /does not parse/);
});

test('npm scripts are added, never changed or removed', () => {
  const pkg = '{\n  "name": "p",\n  "scripts": {\n    "build": "next build",\n    "doctor": "node loop/scripts/doctor.mjs"\n  }\n}\n';
  const r = mergeNpmScripts(pkg, { doctor: 'node loop/scripts/doctor.mjs', clickup: 'node c.mjs' });
  assert.deepEqual(r.added, ['clickup']);
  assert.deepEqual(r.kept, ['doctor']);
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(JSON.parse(r.text).scripts, { build: 'next build', doctor: 'node loop/scripts/doctor.mjs', clickup: 'node c.mjs' });
  assert.ok(r.text.endsWith('}\n'));
  const clash = mergeNpmScripts('{"scripts":{"doctor":"something else"}}', { doctor: 'node d.mjs' });
  assert.deepEqual(clash.conflicts, [{ name: 'doctor', theirs: 'something else', ours: 'node d.mjs' }]);
  assert.throws(() => mergeNpmScripts('{', {}), /does not parse/);
});

test('with replace, the loop\'s npm commands replace the project\'s own, never its verify (SP-172)', () => {
  const pkg = '{\n  "name": "w",\n  "scripts": {\n    "build": "next build",\n    "doctor": "node scripts/doctor.mjs",\n    "clickup": "doppler run -- node scripts/clickup.mjs",\n    "verify": "npm run build"\n  }\n}\n';
  const ours = { doctor: 'node loop/scripts/doctor.mjs', clickup: 'node loop/scripts/with_doppler.mjs node loop/scripts/clickup.mjs' };
  const r = mergeNpmScripts(pkg, ours, { replace: true });
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.replaced, [
    { name: 'doctor', theirs: 'node scripts/doctor.mjs', ours: 'node loop/scripts/doctor.mjs' },
    { name: 'clickup', theirs: 'doppler run -- node scripts/clickup.mjs', ours: ours.clickup },
  ]);
  assert.deepEqual(JSON.parse(r.text).scripts, { build: 'next build', ...ours, verify: 'npm run build' });
  assert.deepEqual(replacedScriptLines(r.replaced), [
    '`doctor` was `node scripts/doctor.mjs`, now `node loop/scripts/doctor.mjs`',
    '`clickup` was `doppler run -- node scripts/clickup.mjs`, now `node loop/scripts/with_doppler.mjs node loop/scripts/clickup.mjs`',
  ]);
  // Without the option nothing changes: the conflict, and the project's command left as it was.
  const plain = mergeNpmScripts(pkg, ours);
  assert.deepEqual(plain.replaced, []);
  assert.deepEqual(plain.conflicts.map((c) => c.name), ['doctor', 'clickup']);
  assert.equal(JSON.parse(plain.text).scripts.doctor, 'node scripts/doctor.mjs');
  assert.match(npmConflictMessage(plain.conflicts), /^package\.json already has "doctor" as "node scripts\/doctor\.mjs" \(the loop needs "node loop\/scripts\/doctor\.mjs"\); "clickup" as .*rerun with --allow-replace to replace them with the loop's commands$/);
  // The project's own verify is never replaced, and the message does not offer a flag that cannot clear it.
  const v = mergeNpmScripts(pkg, { verify: 'npm run build && npm run test:loop' }, { replace: true });
  assert.deepEqual(v.replaced, []);
  assert.deepEqual(v.conflicts, [{ name: 'verify', theirs: 'npm run build', ours: 'npm run build && npm run test:loop' }]);
  assert.equal(JSON.parse(v.text).scripts.verify, 'npm run build');
  assert.doesNotMatch(npmConflictMessage(v.conflicts), /rerun with --allow-replace/);
  assert.match(npmConflictMessage(v.conflicts), /--allow-replace cannot clear "verify"/);
});

test('the CLAUDE.md sections are appended once, keeping the project\'s own guide', () => {
  const sections = '## How to work with Dane\n\nx\n\n## Where the work is tracked\n\ny\n';
  const first = withClaudeSections('# PressPlay\n\nIts own guide.\n', sections);
  assert.equal(first.added, true);
  assert.equal(first.text, `# PressPlay\n\nIts own guide.\n\n${sections}`);
  assert.deepEqual(withClaudeSections(first.text, sections), { text: first.text, added: false });
  assert.equal(withClaudeSections(null, sections).text, sections);
});

test('the plan marks copies, adaptations and templates, and how each meets the project', () => {
  const manifest = {
    files: [
      { from: 'lib/a.js', to: 'loop/lib/a.js' },
      { from: 'skill.md', to: 'skill.md', why: 'name', edits: [{ find: 'Spirality queue', replace: '{{projectName}} queue' }] },
    ],
    made: [{ to: 'loop/README.md', template: 't.md' }, { to: 'CLAUDE.md', template: 'c.md' }],
  };
  const spirality = { 'lib/a.js': 'a\n', 'skill.md': 'the Spirality queue', 't.md': '# {{projectName}}\n', 'c.md': 'x' };
  const planned = planCopies(manifest, { readSpirality: (p) => spirality[p] ?? null, vars: { projectName: 'PressPlay' } });
  assert.deepEqual(planned.map((f) => [f.to, f.kind, f.content]), [
    ['loop/lib/a.js', 'copy', 'a\n'],
    ['skill.md', 'adapted', 'the PressPlay queue'],
    ['loop/README.md', 'made', '# PressPlay\n'],
  ]);
  const project = { 'loop/lib/a.js': 'a\n', 'skill.md': 'their own skill' };
  assert.deepEqual(compareWithProject(planned, (p) => project[p] ?? null).map((f) => f.status), ['identical', 'replaces', 'new']);
  assert.throws(() => planCopies({ files: [{ from: 'gone.js', to: 'x' }], made: [] }, { readSpirality: () => null, vars: {} }), /gone\.js is in scripts\/onboard\/manifest\.json but not in Spirality/);
  assert.throws(() => planCopies({ files: [{ from: 'a', to: 'x' }, { from: 'b', to: 'x' }], made: [] }, { readSpirality: () => '', vars: {} }), /x is written twice/);
});

test('CI is read once as JSON: pending, pass, fail, or no check yet', () => {
  assert.equal(ciVerdict([]).verdict, 'none');
  assert.match(ciVerdict([{ name: 'Vercel', bucket: 'pass', state: 'SUCCESS' }]).why, /no check named verify yet \(there are: Vercel\)/);
  assert.equal(ciVerdict([{ name: 'verify', bucket: 'pending', state: 'IN_PROGRESS' }]).verdict, 'pending');
  assert.equal(ciVerdict([{ name: 'verify', bucket: 'pass', state: 'SUCCESS' }, { name: 'Vercel', bucket: 'fail', state: 'FAILURE' }]).verdict, 'pass', 'only verify is judged');
  assert.equal(ciVerdict([{ name: 'verify', bucket: 'fail', state: 'FAILURE' }]).verdict, 'fail');
  assert.equal(ciVerdict([{ name: 'verify', bucket: 'cancel', state: 'CANCELLED' }]).verdict, 'fail');
  // Two runs of verify (a push and a pull_request): one still going is pending, one failed is a fail.
  assert.equal(ciVerdict([{ name: 'verify', bucket: 'pass', state: 'SUCCESS' }, { name: 'verify', bucket: 'pending', state: 'QUEUED' }]).verdict, 'pending');
  assert.equal(ciVerdict([{ name: 'verify', bucket: 'pass', state: 'SUCCESS' }, { name: 'verify', bucket: 'fail', state: 'FAILURE' }]).verdict, 'fail');
  assert.equal(ciVerdict([{ name: 'verify', bucket: 'skipping', state: 'SKIPPED' }]).verdict, 'fail', 'a skipped verify is not a pass');
});

test('whoami must answer as this project\'s own hand-run seat', () => {
  const normie = 'Token valid. Acting as: normie hand-run <machine actor in the tracker> (id 12)';
  assert.equal(answersAsHandRun(normie, 'normie'), true);
  assert.equal(answersAsHandRun(normie, 'pressplay'), false, 'another project\'s seat');
  assert.equal(answersAsHandRun('Token valid. Acting as: hand-run <machine actor> (id 6)', 'pressplay'), false, 'Spirality\'s own seat');
  assert.equal(answersAsHandRun('Token valid. Acting as: pressplay loop-build (id 20)', 'pressplay'), false);
});

test('withIgnoreLines makes a .gitignore with the lanes\' lines when the project has none', () => {
  assert.deepEqual(withIgnoreLines(null, ['.claude/worktrees/']), { text: '.claude/worktrees/\n', added: ['.claude/worktrees/'] });
  assert.deepEqual(withIgnoreLines('', ['.claude/worktrees/']), { text: '.claude/worktrees/\n', added: ['.claude/worktrees/'] });
});

test('withIgnoreLines appends a missing line after the project\'s own, in order', () => {
  const theirs = 'node_modules/\n# build\ndist\n.env';
  const r = withIgnoreLines(theirs, ['.claude/worktrees/']);
  assert.equal(r.text, 'node_modules/\n# build\ndist\n.env\n.claude/worktrees/\n');
  assert.deepEqual(r.added, ['.claude/worktrees/']);
  assert.ok(r.text.startsWith(theirs), 'the project\'s lines are kept as they were');
});

test('withIgnoreLines leaves a .gitignore that already has the line identical', () => {
  for (const have of ['.claude/worktrees/', '/.claude/worktrees/', '.claude/worktrees', '  .claude/worktrees/  ']) {
    const text = `node_modules/\n${have}\n.env\n`;
    assert.deepEqual(withIgnoreLines(text, ['.claude/worktrees/']), { text, added: [] }, have);
  }
  assert.deepEqual(withIgnoreLines('a\n', []), { text: 'a\n', added: [] });
  assert.deepEqual(withIgnoreLines(null, ['x/', 'x']).added, ['x/'], 'a line is added once');
});

test('oldCopyLists: the old copy\'s files it replaces, and the old files beside them it leaves in place (SP-159)', () => {
  const all = [
    { to: 'scripts/loop_runner.sh', status: 'replaces' },
    { to: 'scripts/install_loop_runner.sh', status: 'replaces' },
    { to: '.claude/skills/loop-build/SKILL.md', status: 'replaces' },
    { to: 'loop/scripts/clickup.mjs', status: 'new' },
    { to: 'loop/lib/a.js', status: 'new' },
    { to: 'CLAUDE.md', status: 'replaces' },
    { to: 'scripts/hooks/block_edits_on_main.cjs', status: 'identical' },
  ];
  const projectFiles = [
    'scripts/loop_runner.sh', 'scripts/install_loop_runner.sh', 'scripts/clickup.mjs', 'scripts/merge_lane.sh',
    'scripts/hooks/old_hook.cjs', 'scripts/lib/handoff.mjs', '.claude/skills/loop-build/SKILL.md',
    '.claude/skills/loop-handoff/SKILL.md', 'loop/old.js', 'app/page.tsx', 'README.md', 'CLAUDE.md', '',
  ];
  const { replaced, leftInPlace } = oldCopyLists(all, projectFiles);
  assert.deepEqual(replaced, ['.claude/skills/loop-build/SKILL.md', 'CLAUDE.md', 'scripts/install_loop_runner.sh', 'scripts/loop_runner.sh']);
  // scripts/lib is not a folder the setup writes into here; the top folder, app/ and loop/ never count.
  assert.deepEqual(leftInPlace, ['.claude/skills/loop-handoff/SKILL.md', 'scripts/clickup.mjs', 'scripts/hooks/old_hook.cjs', 'scripts/merge_lane.sh']);
  assert.deepEqual(oldCopyLists([], []), { replaced: [], leftInPlace: [] });
});

// SP-254: a made-up project with hooks and permissions of its own.
const LOOP_SETTINGS = readFileSync(new URL('../.claude/settings.json', import.meta.url), 'utf8');
const hook = (file, extra = {}) => ({ type: 'command', command: `node "$CLAUDE_PROJECT_DIR/scripts/hooks/${file}"`, ...extra });
const ACME = {
  permissions: { allow: ['Bash(acme-cli --version)', 'Bash(acme-cli logs *)'], deny: ['Bash(rm -rf *)'] },
  hooks: {
    PreToolUse: [
      { matcher: 'Edit|Write|NotebookEdit', hooks: [hook('guard_generated.cjs')] },
      { matcher: 'Bash', hooks: [hook('guard_bash.cjs'), hook('explain_denials.cjs')] },
    ],
    Stop: [{ hooks: [hook('check_handoff.cjs', { timeout: 30 })] }],
  },
  model: 'acme-default',
};

test('the project\'s settings keep every hook and permission of their own and gain the loop\'s, none twice (SP-254)', () => {
  const theirs = `${JSON.stringify(ACME, null, 4)}\n`;
  const got = mergeClaudeSettings(theirs, LOOP_SETTINGS);
  const out = JSON.parse(got.text);
  assert.deepEqual(out.permissions, ACME.permissions);
  assert.equal(out.model, 'acme-default');
  // The loop's Stop hook (the operator hand-off tripwire, SP-418) joins the
  // project's own Stop group, after the project's hook.
  assert.deepEqual(out.hooks.Stop[0].hooks.map((h) => h.command.split('/').pop()), ['check_handoff.cjs"', 'check_operator_handoff.cjs"']);
  assert.deepEqual(out.hooks.Stop[0].hooks[0], ACME.hooks.Stop[0].hooks[0]);
  // The loop's Bash hook (no merging or secrets in a lane, SP-446) joins the
  // project's own Bash group, after the project's hooks.
  assert.deepEqual(out.hooks.PreToolUse[1].hooks.slice(0, 2), ACME.hooks.PreToolUse[1].hooks);
  assert.deepEqual(out.hooks.PreToolUse[1].hooks.map((h) => h.command.split('/').pop()), ['guard_bash.cjs"', 'explain_denials.cjs"', 'block_lane_merge_and_secrets.cjs"', 'block_plutil_in_place.cjs"']);
  const edits = out.hooks.PreToolUse.filter((g) => g.matcher === 'Edit|Write|NotebookEdit');
  assert.equal(edits.length, 1, 'the loop\'s hook joins the project\'s group with the same matcher');
  assert.deepEqual(edits[0].hooks.map((h) => h.command.split('/').pop()), ['guard_generated.cjs"', 'block_edits_on_main.cjs"']);
  assert.equal(got.added.length, 4);
  assert.match(got.added[0], /^hook PreToolUse Edit\|Write\|NotebookEdit: .*block_edits_on_main\.cjs/);
  assert.match(got.added[1], /^hook PreToolUse Bash: .*block_lane_merge_and_secrets\.cjs/);
  assert.match(got.added[2], /^hook PreToolUse Bash: .*block_plutil_in_place\.cjs/);
  assert.match(got.added[3], /^hook Stop.*: .*check_operator_handoff\.cjs/);
  assert.match(got.text, /^ {4}"permissions"/m, 'the project\'s indent is kept');
  assert.deepEqual(settingsMissing(got.text, theirs, { ownValues: true }), []);
  assert.deepEqual(settingsMissing(got.text, LOOP_SETTINGS), []);
  // Merged again (a rerun), nothing changes and nothing is added twice.
  const again = mergeClaudeSettings(got.text, LOOP_SETTINGS);
  assert.equal(again.text, got.text);
  assert.deepEqual(again.added, []);
});

test('a project that already has the loop\'s hook, in its own words, keeps its own entry once', () => {
  const loop = JSON.parse(LOOP_SETTINGS);
  const own = loop.hooks.PreToolUse[0].hooks[0];
  const theirs = JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Edit|Write|NotebookEdit', hooks: [{ ...own, statusMessage: 'Acme: not on main', timeout: 5 }] }] } });
  const out = JSON.parse(mergeClaudeSettings(theirs, LOOP_SETTINGS).text);
  const edits = out.hooks.PreToolUse.filter((g) => g.matcher === 'Edit|Write|NotebookEdit');
  assert.equal(edits.length, 1);
  assert.deepEqual(edits[0].hooks, [{ ...own, statusMessage: 'Acme: not on main', timeout: 5 }]);
});

test('a project with no settings gets the loop\'s as they are; one that does not parse stops the copy', () => {
  assert.equal(mergeClaudeSettings(null, LOOP_SETTINGS).text, LOOP_SETTINGS);
  assert.throws(() => mergeClaudeSettings('{ not json', LOOP_SETTINGS), (e) => e instanceof CopyError && /project's \.claude\/settings\.json does not parse/.test(e.message));
  assert.throws(() => mergeClaudeSettings('[]', LOOP_SETTINGS), /is not a JSON object/);
  assert.throws(() => mergeClaudeSettings('{"hooks":{"Stop":{}}}', LOOP_SETTINGS), /hooks\.Stop is not a list/);
});

test('settingsMissing names each hook, permission and setting a written file lost', () => {
  const theirs = JSON.stringify(ACME);
  const lost = JSON.parse(theirs);
  lost.hooks.PreToolUse[1].hooks.pop();
  lost.permissions.allow = ['Bash(acme-cli --version)'];
  lost.model = 'other';
  assert.deepEqual(settingsMissing(JSON.stringify(lost), theirs, { ownValues: true }), [
    'hook PreToolUse Bash: node "$CLAUDE_PROJECT_DIR/scripts/hooks/explain_denials.cjs"',
    'permissions.allow: Bash(acme-cli logs *)',
    'model',
  ]);
  assert.deepEqual(settingsMissing(JSON.stringify(lost), theirs).slice(-1), ['permissions.allow: Bash(acme-cli logs *)'], 'without ownValues a changed value is not missing');
});

test('the verify workflow reads .nvmrc when the project has one, else pins the answers\' version, and can only read the repository', () => {
  const answers = { nodeVersion: '20', checkCommand: 'npm test' };
  const withRc = verifyWorkflow(answers, { hasNvmrc: true });
  assert.match(withRc, /node-version-file: \.nvmrc/);
  assert.doesNotMatch(withRc, /node-version:/);
  const without = verifyWorkflow(answers);
  assert.match(without, /node-version: "20"/);
  assert.doesNotMatch(without, /node-version-file/);
  for (const text of [withRc, without]) assert.match(text, /^permissions:\n {2}contents: read$/m);
});

test('the CLAUDE.md sections carry no checkout folder path', () => {
  const sections = readFileSync(new URL('../scripts/onboard/templates/CLAUDE-sections.md', import.meta.url), 'utf8');
  assert.doesNotMatch(sections, /checkoutDir/);
  const vars = templateVars({ projectName: 'Spiral', projectSlug: 'spiral', trackerPrefix: 'PIC', dopplerProject: 'spiral', launchdPrefix: 'com.spiral', checkoutDir: '/Users/dane/WebApps/spiral', checkCommand: 'npm test', mergePhrases: ['go'], hosting: null }, { logDir: '/l', trackerUrl: 'http://t', githubRepo: 'o/spirality' }, { spiralityCommit: 'abc1234', visibility: 'PRIVATE' });
  assert.doesNotMatch(render(sections, vars), /\/Users\/dane\/WebApps\/spiral/);
});
