import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateProjectConfig } from './projectConfig.mjs';
import {
  ANSWER_FIELDS, AnswersError, answersFile, loadAnswers, nodeMeets, parseNodeNeed,
  resolveAnswers, settingsDraft, slugFromName,
} from './onboardAnswers.mjs';

// The tracker home's settings file, as Spirality's reads today.
const homeConfig = validateProjectConfig({
  manifestVersion: 2, workspaceId: '90141423066', spaceId: '90146476540', loopQueueListId: '901418065068',
  operatorUserId: '1', machineUserId: '2', githubRepo: 'mentor24-maker/spirality',
  dopplerProject: 'spirality', dopplerConfig: 'dev', launchdPrefix: 'com.spirality', logDir: '~/loop-logs',
  mergePhrases: ['merge', 'merge it', 'ship it', 'approve'],
  governancePaths: ['CLAUDE.md', 'docs/LOOP_ENGINEERING.md', '.claude/skills/', '.claude/settings.json', '.github/workflows/'],
  autoMergeLanes: [], operatorName: 'Dane', projectSlug: 'spirality', legacyMachinePrefixes: [], projectScripts: {},
  trackerPrefix: 'SP', trackerPort: 4180, trackerHost: '0.0.0.0', trackerDataDir: '~/spirality-tracker',
  tracker: 'api', trackerUrl: 'http://mac-mini.local:4180', trackerApiUrl: 'http://127.0.0.1:4180',
});
const homeRoot = '/Users/dane/WebApps/spirality';
const opts = { homeConfig, homeRoot, file: 'normie.answers.json' };

// Normie's real values (SETUP_REVIEW.md part 3, "What a person enters").
const normie = {
  projectName: 'Normie',
  githubRepo: 'mentor24-maker/normie',
  projectSlug: 'normie',
  trackerPrefix: 'NO',
  dopplerProject: 'normie',
  dopplerConfig: 'dev',
  launchdPrefix: 'com.normie',
  checkoutDir: '~/WebApps/normie',
  checkCommand: 'npm run verify:full',
  nodeVersion: '22',
  mergePhrases: ['merge', 'merge it', 'ship it', 'approve'],
  autoMergeLanes: [],
  extraGovernancePaths: ['.cursorrules'],
  hosting: 'Vercel (preview check on every pull request)',
  description: 'Normie is a Next.js app on Vercel: public personality polls, a page builder, a player portal and an admin control room.',
};

test("Normie's real answers pass, every field kept as written", () => {
  const a = resolveAnswers(normie, opts);
  for (const key of ANSWER_FIELDS.filter((k) => k !== 'hasBus' && k !== 'repoVisibility' && !/^(needsDatabase|supabase|needsVercel|vercel|domain)/.test(k))) assert.deepEqual(a[key], normie[key], key);
  // Normie's answers say nothing of a bus: it has none (SP-204).
  assert.equal(a.hasBus, false);
  assert.equal(a.busProject, null);
  // Nor of the repository's visibility: a repository the setup makes is private.
  assert.equal(a.repoVisibility, 'private');
  // Nor of a database (SP-711): none is asked for, and every Supabase answer is empty but the name.
  assert.equal(a.needsDatabase, false);
  assert.deepEqual([a.supabaseOrg, a.supabaseRegion, a.supabaseFreeLimit, a.supabaseMonthlyCost], [null, null, null, null]);
  assert.equal(a.supabaseProjectName, a.projectSlug);
  // Nor of a Vercel project the setup makes (SP-712).
  assert.deepEqual([a.needsVercel, a.vercelTeam, a.vercelMonthlyCost, a.vercelSettings, a.vercelProjectName], [false, null, null, null, a.projectSlug]);
  // Nor of a domain (SP-713): none is the default, and it is skipped.
  assert.equal(a.domain, null);
  assert.ok(Object.isFrozen(a));
});

test("the settings file Normie's answers make matches Normie's real one, but for the ids found later", () => {
  const draft = settingsDraft(resolveAnswers(normie, opts), homeConfig);
  assert.deepEqual(draft.governancePaths, ['CLAUDE.md', '.claude/settings.json', '.github/workflows/', '.cursorrules']);
  assert.equal(draft.githubRepo, 'mentor24-maker/normie');
  assert.equal(draft.trackerPrefix, 'NO');
  assert.equal(draft.tracker, 'api');
  assert.equal(draft.trackerUrl, 'http://mac-mini.local:4180');
  assert.equal(draft.trackerApiUrl, 'http://127.0.0.1:4180');
  assert.equal(draft.trackerPort, undefined, 'only the tracker home runs the tracker');
  assert.doesNotThrow(() => validateProjectConfig(draft));
});

test('only the decisions need writing: every other field defaults from the slug or the tracker home', () => {
  const a = resolveAnswers({ projectName: 'PressPlay', githubRepo: 'mentor24-maker/pressplay', description: 'An app.' }, opts);
  assert.equal(a.projectSlug, 'pressplay');
  assert.equal(a.trackerPrefix, 'PR');
  assert.equal(a.dopplerProject, 'pressplay');
  assert.equal(a.dopplerConfig, 'dev');
  assert.equal(a.launchdPrefix, 'com.pressplay');
  assert.equal(a.checkoutDir, '/Users/dane/WebApps/pressplay');
  assert.equal(a.checkCommand, 'npm run verify');
  assert.equal(a.nodeVersion, null);
  assert.deepEqual(a.mergePhrases, homeConfig.mergePhrases);
  assert.deepEqual(a.autoMergeLanes, []);
  assert.deepEqual(a.extraGovernancePaths, []);
  assert.equal(a.hosting, null);
});

test('a name with spaces and marks makes a dashed slug', () => {
  assert.equal(slugFromName('Press Play!'), 'press-play');
  assert.equal(slugFromName('  WaveCenter '), 'wavecenter');
});

test('a missing decision is refused, naming the field', () => {
  for (const key of ['projectName', 'githubRepo', 'description']) {
    const raw = { ...normie };
    delete raw[key];
    assert.throws(() => resolveAnswers(raw, opts), (err) => err instanceof AnswersError && err.message.includes(`"${key}" is missing`), key);
  }
});

test('a malformed field is refused, naming it', () => {
  const bad = {
    projectName: 7,
    githubRepo: 'normie',
    projectSlug: 'Normie',
    trackerPrefix: 'no',
    dopplerConfig: '',
    launchdPrefix: ['com.normie'],
    checkoutDir: '   ',
    checkCommand: false,
    nodeVersion: 'lts/*',
    mergePhrases: ['.'],
    autoMergeLanes: 'loop-build',
    extraGovernancePaths: [''],
    hosting: 3,
    description: '',
  };
  // A range written with a space after its operator, as npm accepts, is not refused.
  assert.equal(resolveAnswers({ ...normie, nodeVersion: '>= 22.12' }, opts).nodeVersion, '>= 22.12');
  for (const [key, value] of Object.entries(bad)) {
    assert.throws(
      () => resolveAnswers({ ...normie, [key]: value }, opts),
      (err) => err instanceof AnswersError && err.message.includes(`"${key}"`) && err.message.includes('normie.answers.json'),
      key,
    );
  }
});

test('an empty merge-phrase list is refused: the operator could never say merge', () => {
  assert.throws(() => resolveAnswers({ ...normie, mergePhrases: [] }, opts), /"mergePhrases" must list at least one entry/);
});

test('an unknown field is refused, naming it, so a typo is never a silent default', () => {
  assert.throws(() => resolveAnswers({ ...normie, githubrepo: 'x/y' }, opts), /unknown field "githubrepo"/);
});

test("a slug that is the tracker home's older bus project is refused (SP-356)", () => {
  const home = { ...homeConfig, busProject: 'home-bus' };
  assert.throws(() => resolveAnswers({ ...normie, projectSlug: 'home-bus', hasBus: true }, { ...opts, homeConfig: home }),
    /"projectSlug" is "home-bus", the tracker home's bus project/);
});

test("the tracker home's own slug is refused", () => {
  assert.throws(() => resolveAnswers({ ...normie, projectSlug: 'spirality' }, opts), /"projectSlug" is "spirality", the tracker home's own slug/);
});

test('a project needs the settings file of the project that runs the tracker', () => {
  const guest = { ...homeConfig, trackerPort: null };
  assert.throws(() => resolveAnswers(normie, { ...opts, homeConfig: guest }), /tracker home's settings file is needed/);
});

test('the answers file is kept in the tracker home\'s log folder, outside the repository', () => {
  assert.equal(answersFile(homeConfig, 'normie', '/Users/dane'), '/Users/dane/loop-logs/onboard/normie.answers.json');
});

test('loadAnswers names the file when it is missing or not JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'answers-'));
  try {
    assert.throws(() => loadAnswers(join(dir, 'none.json'), opts), /none\.json: could not be read \(ENOENT\)/);
    writeFileSync(join(dir, 'bad.json'), '{ nope');
    assert.throws(() => loadAnswers(join(dir, 'bad.json'), opts), /bad\.json: is not valid JSON/);
    writeFileSync(join(dir, 'normie.json'), JSON.stringify(normie));
    assert.equal(loadAnswers(join(dir, 'normie.json'), opts).projectSlug, 'normie');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a Node need is read as .nvmrc or engines.node writes it', () => {
  const ok = (need, version) => nodeMeets(version, parseNodeNeed(need));
  assert.equal(ok('22', 'v22.23.3'), true);
  assert.equal(ok('22', 'v24.1.0'), false);
  assert.equal(ok('v22.12.0', 'v22.11.9'), false);
  assert.equal(ok('>=22.12', 'v22.23.3'), true);
  assert.equal(ok('>=22.12', 'v24.0.0'), true);
  assert.equal(ok('>=22.12', 'v20.18.0'), false);
  assert.equal(ok('>=22 <23', 'v22.0.0'), true);
  assert.equal(ok('>=22 <23', 'v23.0.0'), false);
  assert.equal(ok('^20.9', 'v20.10.0'), true);
  assert.equal(ok('22.x', 'v22.1.0'), true);
  // Partial versions after an operator, read the way npm reads them (SP-108 review).
  assert.equal(ok('>=20 <=22', 'v22.5.0'), true, '<=22 is anything below 23.0.0');
  assert.equal(ok('>=20 <=22', 'v23.0.0'), false);
  assert.equal(ok('<=22.12', 'v22.12.9'), true);
  assert.equal(ok('<=22.12', 'v22.13.0'), false);
  assert.equal(ok('<=22.12.3', 'v22.12.3'), true);
  assert.equal(ok('<=22.12.3', 'v22.12.4'), false);
  assert.equal(ok('>22', 'v22.12.0'), false, '>22 is 23.0.0 or later');
  assert.equal(ok('>22', 'v23.0.0'), true);
  assert.equal(ok('>22.12', 'v22.12.9'), false);
  assert.equal(ok('>22.12', 'v22.13.0'), true);
  assert.equal(ok('>22.12.0', 'v22.12.1'), true);
  assert.equal(ok('~22.12', 'v22.20.0'), false, 'tilde allows patch updates only');
  assert.equal(ok('~22.12', 'v22.12.7'), true);
  assert.equal(ok('~22.12.3', 'v22.12.2'), false);
  assert.equal(ok('~22.12.3', 'v22.13.0'), false);
  assert.equal(ok('~22', 'v22.20.0'), true);
  assert.equal(ok('~22', 'v23.0.0'), false);
  assert.equal(ok('^22.12', 'v22.20.0'), true);
  assert.equal(ok('^22.12', 'v23.0.0'), false);
  // A Node version this cannot read (a prerelease) is "could not tell", never a verdict.
  assert.equal(nodeMeets('v23.0.0-rc.1', parseNodeNeed('>=22')), null);
  assert.equal(parseNodeNeed('>=23.0.0-rc.1'), null);
  assert.equal(parseNodeNeed('20 - 22'), null);
  // npm accepts a space between an operator and its version.
  assert.equal(ok('>= 22.12', 'v22.12.0'), true);
  assert.equal(ok('>= 22.12', 'v22.11.9'), false);
  assert.equal(ok('>= 20  < 23', 'v22.5.0'), true);
  assert.equal(ok('>= 20 < 23', 'v23.0.0'), false);
  assert.equal(ok('~ 22.12', 'v22.20.0'), false);
  assert.equal(parseNodeNeed('lts/*'), null);
  assert.equal(parseNodeNeed('18 || 20'), null);
  assert.equal(parseNodeNeed(''), null);
});

// SP-130: an answers file written before the rename says productName /
// productSlug. It still resolves, to the new names; both names with
// different values are refused, naming both.
test('old names: an answers file with productName and productSlug resolves exactly as the new names do', () => {
  const { projectName, projectSlug, ...rest } = normie;
  const old = resolveAnswers({ ...rest, productName: projectName, productSlug: projectSlug }, opts);
  assert.deepEqual(old, resolveAnswers(normie, opts));
  assert.equal(Object.hasOwn(old, 'productName'), false);
});

test('old names: an answers file giving the slug under both names with different values is refused, naming both', () => {
  assert.throws(() => resolveAnswers({ ...normie, productSlug: 'pressplay' }, opts),
    (err) => err instanceof AnswersError && err.message.includes('"projectSlug"') && err.message.includes('"productSlug"'));
  assert.equal(resolveAnswers({ ...normie, productSlug: 'normie' }, opts).projectSlug, 'normie');
});

test('a new project\'s settings draft uses the new names only', () => {
  const draft = settingsDraft(resolveAnswers(normie, opts), homeConfig);
  assert.equal(draft.projectSlug, 'normie');
  assert.deepEqual(draft.projectScripts, {});
  assert.equal(Object.hasOwn(draft, 'productSlug') || Object.hasOwn(draft, 'productScripts'), false);
});

test('a bus (SP-204, SP-356): hasBus true names the project itself as busProject in the settings draft; false or absent names none', () => {
  const withBus = resolveAnswers({ ...normie, hasBus: true }, opts);
  assert.equal(withBus.busProject, 'normie', 'the bus is its own queue, no "<slug>-bus" project');
  assert.equal(settingsDraft(withBus, homeConfig).busProject, 'normie');
  for (const raw of [normie, { ...normie, hasBus: false }, { ...normie, hasBus: null }]) {
    const a = resolveAnswers(raw, opts);
    assert.equal(a.busProject, null);
    assert.equal(Object.hasOwn(settingsDraft(a, homeConfig), 'busProject'), false, 'a project with no bus reads as before');
  }
  assert.throws(() => resolveAnswers({ ...normie, hasBus: 'maybe' }, opts),
    (err) => err instanceof AnswersError && err.message.includes('"hasBus" must be true or false'));
});

test('repoVisibility: private or public, blank is private, anything else is refused by name', () => {
  assert.equal(resolveAnswers({ ...normie, repoVisibility: 'public' }, opts).repoVisibility, 'public');
  assert.equal(resolveAnswers({ ...normie, repoVisibility: 'private' }, opts).repoVisibility, 'private');
  assert.equal(resolveAnswers({ ...normie, repoVisibility: null }, opts).repoVisibility, 'private');
  assert.throws(() => resolveAnswers({ ...normie, repoVisibility: 'internal' }, opts),
    (err) => err instanceof AnswersError && err.message.includes('"repoVisibility" must be "private" or "public"'));
});

test('the database answers (SP-711): no default for the organization, region or limit; the name defaults to the slug; bad values are refused by name', () => {
  const asked = resolveAnswers({ ...normie, needsDatabase: true, supabaseOrg: 'Alphire', supabaseRegion: 'us-west-1', supabaseFreeLimit: 2, supabaseMonthlyCost: 10, supabaseProjectName: 'normie-db' }, opts);
  assert.equal(asked.needsDatabase, true);
  assert.deepEqual([asked.supabaseOrg, asked.supabaseRegion, asked.supabaseFreeLimit, asked.supabaseMonthlyCost, asked.supabaseProjectName], ['Alphire', 'us-west-1', 2, 10, 'normie-db']);
  assert.equal(resolveAnswers({ ...normie, needsDatabase: true }, opts).supabaseOrg, null);
  assert.equal(resolveAnswers({ ...normie, needsDatabase: null }, opts).needsDatabase, false);
  for (const [key, value, said] of [
    ['needsDatabase', 'maybe', '"needsDatabase" must be true or false'],
    ['supabaseFreeLimit', 1.5, '"supabaseFreeLimit" must be a whole number'],
    ['supabaseFreeLimit', '2', '"supabaseFreeLimit" must be a whole number'],
    ['supabaseMonthlyCost', -1, '"supabaseMonthlyCost" must be a number'],
    ['supabaseMonthlyCost', 0, '"supabaseMonthlyCost" must be a number of more than 0'],
    ['supabaseOrg', '  ', '"supabaseOrg" must be a non-empty string'],
  ]) {
    assert.throws(() => resolveAnswers({ ...normie, [key]: value }, opts), (err) => err instanceof AnswersError && err.message.includes(said), key);
  }
});

test('the Vercel answers (SP-712): no default for the team; a blank hosting is filled in; bad values are refused by name', () => {
  const { hosting: _written, ...noHosting } = normie;
  const asked = resolveAnswers({ ...noHosting, needsVercel: true, vercelTeam: 'crew', vercelProjectName: 'site', vercelMonthlyCost: 5, vercelSettings: ['A_KEY', 'A_KEY', 'B'] }, opts);
  assert.deepEqual([asked.needsVercel, asked.vercelTeam, asked.vercelProjectName, asked.vercelMonthlyCost, asked.vercelSettings], [true, 'crew', 'site', 5, ['A_KEY', 'B']]);
  assert.match(asked.hosting, /^Vercel/);
  assert.equal(resolveAnswers(noHosting, opts).hosting, null);
  assert.equal(resolveAnswers({ ...normie, needsVercel: true }, opts).hosting, normie.hosting, 'his own words stand');
  assert.equal(resolveAnswers({ ...normie, needsVercel: true }, opts).vercelTeam, null);
  assert.deepEqual(resolveAnswers({ ...normie, vercelSettings: [] }, opts).vercelSettings, []);
  for (const [key, value, said] of [
    ['needsVercel', 'maybe', '"needsVercel" must be true or false'],
    ['vercelTeam', ' ', '"vercelTeam" must be a non-empty string'],
    ['vercelMonthlyCost', 0.001, '"vercelMonthlyCost" must be at least 0.01'],
    ['vercelMonthlyCost', '5', '"vercelMonthlyCost" must be a number'],
    ['vercelSettings', 'A_KEY', '"vercelSettings" must be a list'],
    ['vercelSettings', ['--plain'], '"vercelSettings" must be names of settings'],
  ]) {
    assert.throws(() => resolveAnswers({ ...normie, [key]: value }, opts), (err) => err instanceof AnswersError && err.message.includes(said), key);
  }
});

test('the domain answer (SP-713): blank is none, a plain name is kept lowercase, anything else is refused by name', () => {
  assert.equal(resolveAnswers({ ...normie }, opts).domain, null);
  assert.equal(resolveAnswers({ ...normie, domain: null }, opts).domain, null);
  assert.equal(resolveAnswers({ ...normie, domain: ' Photos.Example.com ' }, opts).domain, 'photos.example.com');
  for (const bad of ['https://example.com', 'example.com/a', 'not a domain', 'example', '', 5]) {
    assert.throws(() => resolveAnswers({ ...normie, domain: bad }, opts), (err) => err instanceof AnswersError && /"domain" must be/.test(err.message), String(bad));
  }
});

test("a new project's protected files are only those the setup writes, plus its own extras: none of Spirality's folders", () => {
  const home = { ...homeConfig, governancePaths: [...homeConfig.governancePaths, 'docs/DOCTRINE.md', 'commands/', 'scripts/onboard/templates/', 'docs/LOOP_CONTRACT.md'] };
  const draft = settingsDraft(resolveAnswers(normie, opts), home);
  for (const own of ['docs/DOCTRINE.md', 'commands/', 'scripts/onboard/templates/', 'docs/LOOP_CONTRACT.md', 'docs/LOOP_ENGINEERING.md', '.claude/skills/']) assert.ok(!draft.governancePaths.includes(own), own);
  for (const written of ['CLAUDE.md', '.github/workflows/', '.cursorrules']) assert.ok(draft.governancePaths.includes(written), written);
});
