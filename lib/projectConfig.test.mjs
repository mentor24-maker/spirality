import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadProjectConfig, validateProjectConfig, findConfigFile, ProjectConfigError, SCHEMA, CONFIG_FILE,
  OLD_NAMES, withProjectNames, oldNamesIn, oldNameWarning, MANIFEST_VERSION, MANIFEST_DOC, PROJECT_ENV, namedProjectFolder, SERVER_FIELDS, ACCEPT_UNVERSIONED_ENV, ownLanesDecision,
} from './projectConfig.mjs';
import { execFileSync } from 'node:child_process';

const good = (overrides = {}) => ({
  manifestVersion: 2,
  workspaceId: '111',
  spaceId: '222',
  loopQueueListId: '333',
  operatorUserId: 444,
  machineUserId: '555',
  githubRepo: 'owner/repo',
  dopplerProject: 'proj',
  dopplerConfig: 'dev',
  launchdPrefix: 'com.example',
  logDir: '~/loop-logs',
  mergePhrases: ['merge'],
  governancePaths: ['CLAUDE.md'],
  autoMergeLanes: [],
  operatorName: 'Dana',
  projectSlug: 'example',
  legacyMachinePrefixes: [],
  projectScripts: {},
  ...overrides,
});

function repoWith(config) {
  const dir = mkdtempSync(join(tmpdir(), 'projcfg-'));
  writeFileSync(join(dir, CONFIG_FILE), typeof config === 'string' ? config : JSON.stringify(config));
  return dir;
}

const failsNaming = (fn, ...parts) => assert.throws(fn, (err) => {
  assert.ok(err instanceof ProjectConfigError, `expected ProjectConfigError, got ${err}`);
  for (const p of parts) assert.ok(err.message.includes(p), `"${err.message}" should name ${p}`);
  return true;
});

test('a complete config loads, ids come back as digit strings, and the result is frozen', () => {
  const dir = repoWith(good());
  const cfg = loadProjectConfig({ cwd: dir, env: {} });
  assert.equal(cfg.operatorUserId, '444');
  assert.equal(cfg.loopQueueListId, '333');
  assert.deepEqual(cfg.mergePhrases, ['merge']);
  assert.ok(Object.isFrozen(cfg) && Object.isFrozen(cfg.mergePhrases));
  assert.deepEqual(Object.keys(cfg), Object.keys(SCHEMA));
});

test('a missing key fails naming the key and the file', () => {
  for (const key of Object.keys(SCHEMA).filter((k) => !SCHEMA[k].optional)) {
    const config = good();
    delete config[key];
    const dir = repoWith(config);
    failsNaming(() => loadProjectConfig({ cwd: dir, env: {} }), `"${key}"`, join(dir, CONFIG_FILE));
  }
});

test('a non-numeric id fails naming the key and the file', () => {
  for (const bad of ['90141x', '', -5, 1.5, null]) {
    const dir = repoWith({ ...good(), loopQueueListId: bad });
    failsNaming(() => loadProjectConfig({ cwd: dir, env: {} }), '"loopQueueListId"', join(dir, CONFIG_FILE), 'numeric');
  }
});

test('an unknown key fails naming the key and the file', () => {
  const dir = repoWith({ ...good(), loopQueueList: '333' });
  failsNaming(() => loadProjectConfig({ cwd: dir, env: {} }), '"loopQueueList"', join(dir, CONFIG_FILE), 'unknown');
});

test('wrong shapes for the non-id keys are refused', () => {
  failsNaming(() => validateProjectConfig({ ...good(), githubRepo: 'just-a-name' }, { file: 'x.json' }), '"githubRepo"', 'x.json');
  failsNaming(() => validateProjectConfig({ ...good(), dopplerProject: '  ' }, { file: 'x.json' }), '"dopplerProject"');
  failsNaming(() => validateProjectConfig({ ...good(), mergePhrases: [] }, { file: 'x.json' }), '"mergePhrases"');
  failsNaming(() => validateProjectConfig({ ...good(), governancePaths: 'CLAUDE.md' }, { file: 'x.json' }), '"governancePaths"');
  failsNaming(() => validateProjectConfig([], { file: 'x.json' }), 'x.json');
});

test('the environment overrides keep StarCaster\'s names, and a bad override names the variable', () => {
  const cfg = validateProjectConfig(good(), { env: { CLICKUP_LOOP_QUEUE_LIST: '999', CLICKUP_OPERATOR_ID: '777' } });
  assert.equal(cfg.loopQueueListId, '999');
  assert.equal(cfg.operatorUserId, '777');
  assert.equal(validateProjectConfig(good(), { env: { CLICKUP_SPACE_ID: '' } }).spaceId, '222');
  failsNaming(() => validateProjectConfig(good(), { env: { CLICKUP_MACHINE_ID: 'pulse' } }), 'CLICKUP_MACHINE_ID', '"machineUserId"');
});

test('the file is found from a subfolder, and its absence is a clear failure', () => {
  const dir = repoWith(good());
  const deep = join(dir, 'a', 'b');
  mkdirSync(deep, { recursive: true });
  assert.equal(findConfigFile(deep), join(dir, CONFIG_FILE));
  assert.equal(loadProjectConfig({ cwd: deep, env: {} }).spaceId, '222');
  const empty = mkdtempSync(join(tmpdir(), 'projcfg-none-'));
  if (findConfigFile(empty) === null) failsNaming(() => loadProjectConfig({ cwd: empty, env: {} }), CONFIG_FILE);
  failsNaming(() => loadProjectConfig({ cwd: repoWith('{ not json'), env: {} }), 'not valid JSON');
});

test('this repository\'s own spirality.project.json passes, and names the tracker and no ClickUp list (SP-22)', () => {
  const file = fileURLToPath(new URL(`../${CONFIG_FILE}`, import.meta.url));
  const cfg = validateProjectConfig(JSON.parse(readFileSync(file, 'utf8')), { file });
  assert.equal(cfg.tracker, 'api');
  // Spirality's old Loop Queue (901418065068) is a read-only archive now:
  // no Spirality code path may read it, so the config names no ClickUp ids.
  assert.equal(cfg.workspaceId, '0');
  assert.equal(cfg.spaceId, '0');
  assert.equal(cfg.loopQueueListId, '0');
});

// ---------------------------------------------------------------------------
// The keys the moved substrate modules read (2026-10-12, task 86bcgmnpy).
// ---------------------------------------------------------------------------

test('operatorName, projectSlug, legacy prefixes and project scripts load', () => {
  const cfg = validateProjectConfig(good({
    operatorName: 'Dana',
    projectSlug: 'star-caster',
    legacyMachinePrefixes: ['[CC-starcaster]'],
    projectScripts: { door: 'scripts/clickup_direct.mjs' },
  }));
  assert.equal(cfg.operatorName, 'Dana');
  assert.equal(cfg.projectSlug, 'star-caster');
  assert.deepEqual(cfg.legacyMachinePrefixes, ['[CC-starcaster]']);
  assert.equal(cfg.projectScripts.door, 'scripts/clickup_direct.mjs');
  assert.ok(Object.isFrozen(cfg.projectScripts), 'a consumer must not edit it in place');
});

test('projectSlug has to be usable inside a sender tag', () => {
  // It is interpolated into "[CC-<slug>]", which is matched by a regex that
  // only accepts lower-case letters, digits and dashes — a slug with a space
  // or a capital would build a tag the matcher does not recognise.
  for (const bad of ['Star Caster', 'StarCaster', '-leading', 'with_underscore', '', 42]) {
    failsNaming(() => validateProjectConfig(good({ projectSlug: bad })), 'projectSlug');
  }
  for (const ok of ['starcaster', 'star-caster', 'wc2']) {
    assert.equal(validateProjectConfig(good({ projectSlug: ok })).projectSlug, ok);
  }
});

test('laneName is an optional slug for the lanes\' files, and is projectSlug when left out', () => {
  assert.equal(validateProjectConfig(good()).laneName, good().projectSlug);
  const set = validateProjectConfig(good({ projectSlug: 'cassidy', laneName: 'phoebe' }));
  assert.equal(set.laneName, 'phoebe');
  assert.equal(set.projectSlug, 'cassidy', 'the tracker project is untouched');
  assert.equal(validateProjectConfig(good({ laneName: null })).laneName, good().projectSlug);
  for (const bad of ['Phoebe', 'with space', '-lead', 'under_score', '', 42]) {
    failsNaming(() => validateProjectConfig(good({ laneName: bad })), 'laneName');
  }
});

test('projectScripts must be an object of name to path, and says which entry is wrong', () => {
  failsNaming(() => validateProjectConfig(good({ projectScripts: [] })), 'projectScripts');
  failsNaming(() => validateProjectConfig(good({ projectScripts: 'scripts/' })), 'projectScripts');
  failsNaming(
    () => validateProjectConfig(good({ projectScripts: { door: '' } })),
    'projectScripts', 'door',
  );
  assert.deepEqual(validateProjectConfig(good({ projectScripts: {} })).projectScripts, {});
});

test('tracker is optional: absent means "clickup", and an unknown value fails naming the key and the file', () => {
  assert.equal(SCHEMA.tracker.optional, true);
  const absent = good();
  delete absent.tracker;
  assert.equal(loadProjectConfig({ cwd: repoWith(absent), env: {} }).tracker, 'clickup');
  assert.equal(validateProjectConfig(good({ tracker: 'clickup' })).tracker, 'clickup');
  for (const bad of ['ClickUp', 'API', 'spirality', '', 7, null]) {
    const dir = repoWith(good({ tracker: bad }));
    failsNaming(() => loadProjectConfig({ cwd: dir, env: {} }), '"tracker"', join(dir, CONFIG_FILE), '"clickup"', '"api"');
  }
});

test('trackerPrefix is optional: absent means null, and a bad prefix fails naming the key and the file', () => {
  assert.equal(SCHEMA.trackerPrefix.optional, true);
  const absent = good();
  delete absent.trackerPrefix;
  assert.equal(loadProjectConfig({ cwd: repoWith(absent), env: {} }).trackerPrefix, null);
  assert.equal(validateProjectConfig(good({ trackerPrefix: 'SP' })).trackerPrefix, 'SP');
  assert.equal(validateProjectConfig(good({ trackerPrefix: 'WC2' })).trackerPrefix, 'WC2');
  for (const bad of ['sp', 'SP-', '2SP', '', 7, null]) {
    const dir = repoWith(good({ trackerPrefix: bad }));
    failsNaming(() => loadProjectConfig({ cwd: dir, env: {} }), '"trackerPrefix"', join(dir, CONFIG_FILE));
  }
});

test('tracker "api" needs a trackerUrl; the address is checked, trimmed of a trailing slash, and overridable', () => {
  const cfg = validateProjectConfig(good({ tracker: 'api', trackerUrl: 'http://mini.local:7420/' }));
  assert.equal(cfg.tracker, 'api');
  assert.equal(cfg.trackerUrl, 'http://mini.local:7420');
  // What is stored is the parsed origin, never the raw string as written.
  for (const loose of ['http://mini.local:7420/?', ' http://mini.local:7420 ', 'HTTP://Mini.Local:7420/#']) {
    assert.equal(validateProjectConfig(good({ tracker: 'api', trackerUrl: loose })).trackerUrl, 'http://mini.local:7420');
  }
  assert.equal(validateProjectConfig(good()).trackerUrl, null);
  const dir = repoWith(good({ tracker: 'api' }));
  failsNaming(() => loadProjectConfig({ cwd: dir, env: {} }), '"trackerUrl"', '"api"', join(dir, CONFIG_FILE));
  assert.equal(loadProjectConfig({ cwd: dir, env: { TRACKER_URL: 'https://t.example' } }).trackerUrl, 'https://t.example');
  for (const bad of ['mini.local:7420', 'ftp://mini.local', 'http://u:p@mini.local', 'http://mini.local/api', 'http://mini.local?x=1', '', 7]) {
    failsNaming(() => validateProjectConfig(good({ tracker: 'api', trackerUrl: bad })), '"trackerUrl"');
  }
});

test('trackerPublicUrl is https on a Funnel port (443, 8443, 10000), absent by default; the Tailscale keys are optional strings (SP-152)', () => {
  assert.equal(validateProjectConfig(good()).trackerPublicUrl, null);
  assert.equal(validateProjectConfig(good()).tailscaleLabel, null);
  assert.equal(validateProjectConfig(good({ trackerPublicUrl: 'https://mini.example.ts.net:8443/' })).trackerPublicUrl, 'https://mini.example.ts.net:8443');
  assert.equal(validateProjectConfig(good({ trackerPublicUrl: 'https://mini.example.ts.net' })).trackerPublicUrl, 'https://mini.example.ts.net');
  assert.equal(validateProjectConfig(good({ trackerPublicUrl: 'https://mini.example.ts.net:10000' })).trackerPublicUrl, 'https://mini.example.ts.net:10000');
  for (const bad of ['http://mini.example.ts.net:8443', 'https://mini.example.ts.net:4180', 'https://mini.example.ts.net:8443/api', 'https://u:p@mini.example.ts.net:8443', '', 8443]) {
    failsNaming(() => validateProjectConfig(good({ trackerPublicUrl: bad })), '"trackerPublicUrl"');
  }
  const ts = validateProjectConfig(good({ tailscaleLabel: 'com.example.tailscaled', tailscaleSocket: '~/.tailscale/tailscaled.sock' }));
  assert.equal(ts.tailscaleLabel, 'com.example.tailscaled');
  assert.equal(ts.tailscaleSocket, '~/.tailscale/tailscaled.sock');
  failsNaming(() => validateProjectConfig(good({ tailscaleSocket: '' })), '"tailscaleSocket"');
  // Written as null, as a checked config holds them, they are the same as left out.
  const nulls = validateProjectConfig(good({ trackerPublicUrl: null, tailscaleLabel: null, tailscaleSocket: null }));
  assert.deepEqual([nulls.trackerPublicUrl, nulls.tailscaleLabel, nulls.tailscaleSocket], [null, null, null]);
});

test("Spirality's own Tailscale job is its own, under its launchd prefix, not another project's (SP-492)", () => {
  const own = loadProjectConfig({ project: fileURLToPath(new URL('..', import.meta.url)) });
  assert.ok(own.tailscaleLabel.startsWith(`${own.launchdPrefix}.`), `${own.tailscaleLabel} is not under ${own.launchdPrefix}`);
  assert.ok(own.tailscaleSocket, 'the socket is named, so the system service and the Funnel script talk to the same tailscaled');
});

test('dopplerOperatorConfig and dopplerLaneTokenFile are optional text, absent (null) by default (SP-465)', () => {
  const plain = validateProjectConfig(good());
  assert.deepEqual([plain.dopplerOperatorConfig, plain.dopplerLaneTokenFile], [null, null]);
  const set = validateProjectConfig(good({ dopplerOperatorConfig: 'dev_operator', dopplerLaneTokenFile: '~/.config/x/lanes.doppler-token' }));
  assert.equal(set.dopplerOperatorConfig, 'dev_operator');
  assert.equal(set.dopplerLaneTokenFile, '~/.config/x/lanes.doppler-token');
  failsNaming(() => validateProjectConfig(good({ dopplerOperatorConfig: '' })), '"dopplerOperatorConfig"');
  failsNaming(() => validateProjectConfig(good({ dopplerLaneTokenFile: 7 })), '"dopplerLaneTokenFile"');
  const nulls = validateProjectConfig(good({ dopplerOperatorConfig: null, dopplerLaneTokenFile: null }));
  assert.deepEqual([nulls.dopplerOperatorConfig, nulls.dopplerLaneTokenFile], [null, null]);
});

test('dopplerWriteTokenFile is optional text, absent (null) by default (SP-642)', () => {
  assert.equal(validateProjectConfig(good()).dopplerWriteTokenFile, null);
  assert.equal(validateProjectConfig(good({ dopplerWriteTokenFile: '~/.config/x/switch.doppler-token' })).dopplerWriteTokenFile, '~/.config/x/switch.doppler-token');
  assert.equal(validateProjectConfig(good({ dopplerWriteTokenFile: null })).dopplerWriteTokenFile, null);
  failsNaming(() => validateProjectConfig(good({ dopplerWriteTokenFile: 7 })), '"dopplerWriteTokenFile"');
});

test('ownLanes is optional text, absent (null) by default, and ownLanesDecision finds it in a sibling manifest (SP-636)', () => {
  assert.equal(validateProjectConfig(good()).ownLanes, null);
  assert.equal(validateProjectConfig(good({ ownLanes: 'WC-278' })).ownLanes, 'WC-278');
  failsNaming(() => validateProjectConfig(good({ ownLanes: '' })), '"ownLanes"');
  const dir = mkdtempSync(join(tmpdir(), 'own-lanes-'));
  try {
    for (const [name, m] of [['a', { projectSlug: 'wc', ownLanes: 'WC-278' }], ['b', { projectSlug: 'other' }]]) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, 'spirality.project.json'), JSON.stringify(m));
    }
    mkdirSync(join(dir, 'broken'));
    writeFileSync(join(dir, 'broken', 'spirality.project.json'), '{not json');
    assert.equal(ownLanesDecision('wc', [dir]), 'WC-278');
    assert.equal(ownLanesDecision('other', [dir]), null);
    assert.equal(ownLanesDecision('wc', [join(dir, 'nowhere')]), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('trackerPageUrl is an https name with no path, absent (null) by default (SP-164)', () => {
  assert.equal(validateProjectConfig(good()).trackerPageUrl, null);
  assert.equal(validateProjectConfig(good({ trackerPageUrl: null })).trackerPageUrl, null);
  assert.equal(validateProjectConfig(good({ trackerPageUrl: 'https://tracker.example.com/' })).trackerPageUrl, 'https://tracker.example.com');
  for (const bad of ['http://tracker.example.com', 'https://tracker.example.com/list', 'https://u:p@tracker.example.com', 'tracker.example.com', '', 443]) {
    failsNaming(() => validateProjectConfig(good({ trackerPageUrl: bad })), '"trackerPageUrl"');
  }
});

test('busProject is an optional tracker project slug, absent (null) by default (SP-24)', () => {
  assert.equal(validateProjectConfig(good()).busProject, null);
  assert.equal(validateProjectConfig(good({ busProject: 'starcaster-bus' })).busProject, 'starcaster-bus');
  // A project is normally its own bus (SP-356): busProject equal to projectSlug loads.
  const own = validateProjectConfig(good({ busProject: good().projectSlug }));
  assert.equal(own.busProject, own.projectSlug);
  assert.equal(validateProjectConfig(good({ busProject: null })).busProject, null);
  for (const bad of ['Starcaster Bus', '', 7, '-bus']) failsNaming(() => validateProjectConfig(good({ busProject: bad })), '"busProject"');
});

test('trackerApiUrl, the address the loops call, defaults to trackerUrl and is checked the same way', () => {
  const plain = validateProjectConfig(good({ tracker: 'api', trackerUrl: 'http://mini.local:7420' }));
  assert.equal(plain.trackerApiUrl, 'http://mini.local:7420');
  const both = validateProjectConfig(good({ tracker: 'api', trackerUrl: 'http://mini.local:7420', trackerApiUrl: 'http://127.0.0.1:7420/' }));
  assert.equal(both.trackerApiUrl, 'http://127.0.0.1:7420');
  assert.equal(both.trackerUrl, 'http://mini.local:7420', 'the browser address is left alone');
  assert.equal(validateProjectConfig(good()).trackerApiUrl, null);
  const dir = repoWith(good({ tracker: 'api', trackerUrl: 'http://mini.local:7420' }));
  assert.equal(loadProjectConfig({ cwd: dir, env: { TRACKER_API_URL: 'http://127.0.0.1:7420' } }).trackerApiUrl, 'http://127.0.0.1:7420');
  for (const bad of ['127.0.0.1:7420', 'http://127.0.0.1:7420/api', '']) {
    failsNaming(() => validateProjectConfig(good({ tracker: 'api', trackerUrl: 'http://mini.local:7420', trackerApiUrl: bad })), '"trackerApiUrl"');
  }
});

test('the tracker service keys are optional: absent means no service; a bad port fails naming the key', () => {
  for (const key of ['trackerPort', 'trackerHost', 'trackerDataDir']) assert.equal(SCHEMA[key].optional, true);
  const absent = validateProjectConfig(good());
  assert.equal(absent.trackerPort, null);
  assert.equal(absent.trackerHost, '127.0.0.1');
  assert.equal(absent.trackerDataDir, null);
  const set = validateProjectConfig(good({ trackerPort: 4180, trackerHost: '0.0.0.0', trackerDataDir: '~/t' }));
  assert.deepEqual([set.trackerPort, set.trackerHost, set.trackerDataDir], [4180, '0.0.0.0', '~/t']);
  assert.equal(validateProjectConfig(good({ trackerPort: '4180' })).trackerPort, 4180);
  for (const bad of [0, 65536, -1, 41.5, 'eighty', '', null]) {
    failsNaming(() => validateProjectConfig(good({ trackerPort: bad })), '"trackerPort"', 'port number');
  }
  failsNaming(() => validateProjectConfig(good({ trackerDataDir: '' })), '"trackerDataDir"');
});

test('every key in the schema is one the config file actually carries', () => {
  // The guard against a key added to SCHEMA and forgotten in the repository's
  // own config: this repo is the package's first consumer, so a miss here is a
  // miss for every project.
  const here = JSON.parse(readFileSync(
    join(fileURLToPath(new URL('..', import.meta.url)), CONFIG_FILE), 'utf8'));
  assert.deepEqual(
    Object.keys(SCHEMA).filter((k) => !SCHEMA[k].optional && !Object.hasOwn(here, k)), [],
    'spirality.project.json is missing a key the schema requires',
  );
});

test('a merge phrase with no letter or digit is refused, naming the entry', () => {
  // `"."` normalizes away to the empty string, and an empty phrase equals an
  // empty comment: every silent comment would read as "merge" (review of
  // 86bcgmnpy, round 3).
  failsNaming(
    () => validateProjectConfig(good({ mergePhrases: ['merge', '.'] }), { file: 'x.json' }),
    '"mergePhrases"', '"."',
  );
  failsNaming(
    () => validateProjectConfig(good({ mergePhrases: ['***'] }), { file: 'x.json' }),
    '"mergePhrases"', '"***"',
  );
});

test('a merge phrase written with capitals or punctuation is ACCEPTED, because the matcher normalizes both sides', async () => {
  const cfg = validateProjectConfig(good({ mergePhrases: ['Ship it', 'Merge!', 'merge  it'] }), { file: 'x.json' });
  assert.deepEqual(cfg.mergePhrases, ['Ship it', 'Merge!', 'merge  it']);
  // And this is the half that makes accepting them honest: every phrase the
  // validator accepts must survive the matcher's normalization as something
  // non-empty, or it could never match. Checked here against the matcher's own
  // function so the two cannot drift apart.
  // A default import, because the module's exports object is partly getters
  // and Node's CommonJS named-export detection does not see through those.
  const { default: mergeOnComment } = await import('./mergeOnComment.js');
  const { normalizeCommand } = mergeOnComment;
  for (const phrase of cfg.mergePhrases) {
    assert.ok(normalizeCommand(phrase), `${JSON.stringify(phrase)} must normalize to something`);
  }
});

// ── The old field names (SP-130) ──────────────────────────────────────────
// Normie's settings file as it stood on its main on 2026-11-05, before any
// project moved over to the new names, plus the "manifestVersion" line every
// manifest has carried since SP-262. These tests are the ones allowed
// to say productSlug / productScripts: they prove the old names still load.
const NORMIE_2026_11_05 = `{
  "manifestVersion": 2,
  "workspaceId": "0",
  "spaceId": "0",
  "loopQueueListId": "0",
  "operatorUserId": "1",
  "machineUserId": "8",
  "githubRepo": "mentor24-maker/normie",
  "dopplerProject": "normie",
  "dopplerConfig": "dev",
  "launchdPrefix": "com.normie",
  "logDir": "~/loop-logs",
  "mergePhrases": [
    "merge",
    "merge it",
    "ship it",
    "approve"
  ],
  "governancePaths": [
    "CLAUDE.md",
    ".cursorrules",
    "docs/LOOP_ENGINEERING.md",
    ".claude/skills/",
    ".claude/settings.json",
    ".github/workflows/"
  ],
  "autoMergeLanes": [],
  "operatorName": "Dane",
  "productSlug": "normie",
  "legacyMachinePrefixes": [],
  "productScripts": {},
  "trackerPrefix": "NO",
  "tracker": "api",
  "trackerUrl": "http://mac-mini.local:4180",
  "trackerApiUrl": "http://127.0.0.1:4180"
}
`;

test('old names: Normie\'s settings file as it is today loads exactly as before, read under the new names', () => {
  const oldFile = loadProjectConfig({ cwd: repoWith(NORMIE_2026_11_05), env: {} });
  const moved = JSON.parse(NORMIE_2026_11_05);
  moved.projectSlug = moved.productSlug; delete moved.productSlug;
  moved.projectScripts = moved.productScripts; delete moved.productScripts;
  const newFile = loadProjectConfig({ cwd: repoWith(moved), env: {} });
  assert.deepEqual(oldFile, newFile);
  assert.equal(oldFile.projectSlug, 'normie');
  assert.deepEqual(oldFile.projectScripts, {});
  assert.equal(Object.hasOwn(oldFile, 'productSlug'), false, 'callers see the new names only');
  assert.equal(Object.hasOwn(oldFile, 'productScripts'), false);
});

test('old names: a file with only the new names loads, and Spirality\'s own settings file uses them', () => {
  assert.equal(validateProjectConfig(good(), { env: {} }).projectSlug, 'example');
  const here = fileURLToPath(new URL('../spirality.project.json', import.meta.url));
  const own = JSON.parse(readFileSync(here, 'utf8'));
  assert.ok(Object.hasOwn(own, 'projectSlug') && Object.hasOwn(own, 'projectScripts'));
  for (const old of Object.keys(OLD_NAMES)) assert.equal(Object.hasOwn(own, old), false, `${old} is gone from spirality.project.json`);
});

test('old names: one field under both names with different values is refused, naming both', () => {
  const { projectSlug, projectScripts, ...rest } = good();
  failsNaming(() => validateProjectConfig({ ...rest, projectScripts, projectSlug: 'normie', productSlug: 'pressplay' }, { env: {} }),
    '"projectSlug"', '"productSlug"');
  failsNaming(() => validateProjectConfig({ ...rest, projectSlug, projectScripts: {}, productScripts: { door: 'x.mjs' } }, { env: {} }),
    '"projectScripts"', '"productScripts"');
});

test('old names: the same value under both names is accepted', () => {
  const c = validateProjectConfig(good({ productSlug: 'example', productScripts: {} }), { env: {} });
  assert.equal(c.projectSlug, 'example');
  assert.equal(Object.hasOwn(c, 'productSlug'), false);
});

test('old names: withProjectNames maps productName too, and leaves a file without old names as it is', () => {
  assert.deepEqual(withProjectNames({ productName: 'Normie', githubRepo: 'o/n' }), { projectName: 'Normie', githubRepo: 'o/n' });
  assert.deepEqual(withProjectNames({ projectSlug: 'x' }), { projectSlug: 'x' });
  assert.deepEqual(OLD_NAMES, { productSlug: 'projectSlug', productName: 'projectName', productScripts: 'projectScripts' });
});

test('old names: the loader reports each old name a file used, with its new name, and loads the same config', () => {
  const dir = repoWith(NORMIE_2026_11_05);
  const seen = [];
  const reported = loadProjectConfig({ cwd: dir, env: {}, onOldName: (oldName, newName, path) => seen.push([oldName, newName, path]) });
  const path = join(dir, CONFIG_FILE);
  assert.deepEqual(seen, [['productSlug', 'projectSlug', path], ['productScripts', 'projectScripts', path]]);
  assert.deepEqual(reported, loadProjectConfig({ cwd: dir, env: {} }), 'the config is the same with or without onOldName');
  assert.deepEqual(oldNamesIn(JSON.parse(NORMIE_2026_11_05)),
    [{ oldName: 'productSlug', newName: 'projectSlug' }, { oldName: 'productScripts', newName: 'projectScripts' }]);
  assert.equal(oldNameWarning({ oldName: 'productSlug', newName: 'projectSlug' }),
    'spirality.project.json uses the old name "productSlug"; rename it to "projectSlug".');
});

test('old names: a file with only the new names reports none, and a refused file reports nothing', () => {
  const seen = [];
  const onOldName = (...a) => seen.push(a);
  loadProjectConfig({ cwd: repoWith(good()), env: {}, onOldName });
  assert.deepEqual(seen, []);
  assert.deepEqual(oldNamesIn(good()), []);
  assert.deepEqual(oldNamesIn(null), []);
  assert.deepEqual(oldNamesIn([]), []);
  const { projectSlug, ...rest } = good();
  failsNaming(() => loadProjectConfig({ cwd: repoWith({ ...rest, projectSlug: 'normie', productSlug: 'pressplay' }), env: {}, onOldName }),
    '"projectSlug"', '"productSlug"');
  assert.deepEqual(seen, [], 'nothing is reported for a file that does not load');
});

test('old names: scripts/project_config.mjs answers projectSlug and productSlug alike, in an old file and a new one', () => {
  const cli = fileURLToPath(new URL('../scripts/project_config.mjs', import.meta.url));
  const moved = JSON.parse(NORMIE_2026_11_05);
  moved.projectSlug = moved.productSlug; delete moved.productSlug;
  moved.projectScripts = moved.productScripts; delete moved.productScripts;
  for (const dir of [repoWith(NORMIE_2026_11_05), repoWith(moved)]) {
    for (const key of ['projectSlug', 'productSlug']) {
      const out = execFileSync(process.execPath, [cli, key], { cwd: dir, encoding: 'utf8' });
      assert.equal(out, 'normie\n', `${key} in ${dir}`);
    }
  }
});

test('projectLanes: none by default; lane names load; a bad name or one listed twice is refused, naming it', () => {
  assert.deepEqual(validateProjectConfig(good()).projectLanes, []);
  const cfg = validateProjectConfig(good({ projectLanes: ['loop-handoff', 'nightly2'] }));
  assert.deepEqual(cfg.projectLanes, ['loop-handoff', 'nightly2']);
  assert.ok(Object.isFrozen(cfg.projectLanes));
  for (const bad of ['Loop-Handoff', 'loop_handoff', 'loop--handoff', '-loop', 'loop-', '9lives', '', 'a b', 7]) {
    failsNaming(() => validateProjectConfig(good({ projectLanes: [bad] })), '"projectLanes"', JSON.stringify(bad));
  }
  failsNaming(() => validateProjectConfig(good({ projectLanes: 'loop-handoff' })), '"projectLanes"', 'list of lane names');
  failsNaming(() => validateProjectConfig(good({ projectLanes: ['loop-handoff', 'loop-handoff'] })), '"projectLanes"', 'twice');
});

test('projectLanes: a built-in seat\'s name, or "name" (TRACKER_TOKEN_NAME), stops the config loading, naming the entry (SP-180)', () => {
  for (const taken of ['operator', 'loop-build', 'loop-review', 'loop-intake', 'relay', 'hand-run', 'app', 'name']) {
    failsNaming(() => validateProjectConfig(good({ projectLanes: ['loop-handoff', taken] })), '"projectLanes"', JSON.stringify(taken), 'taken');
  }
  failsNaming(() => validateProjectConfig(good({ projectLanes: ['name'] })), 'TRACKER_TOKEN_NAME', 'which secret to read');
  assert.deepEqual(validateProjectConfig(good({ projectLanes: ['names', 'relay-two'] })).projectLanes, ['names', 'relay-two']);
});

test('preMergeCommand: absent (null) by default; a list of strings loads frozen; anything else is refused, naming it (SP-185)', () => {
  assert.equal(validateProjectConfig(good()).preMergeCommand, null);
  assert.equal(validateProjectConfig(good({ preMergeCommand: null })).preMergeCommand, null);
  const cfg = validateProjectConfig(good({ preMergeCommand: ['node', 'scripts/apply_migrations.mjs'] }));
  assert.deepEqual(cfg.preMergeCommand, ['node', 'scripts/apply_migrations.mjs']);
  assert.ok(Object.isFrozen(cfg.preMergeCommand));
  for (const bad of ['node scripts/apply.mjs', [], [''], ['node', 3], {}, 7]) {
    failsNaming(() => validateProjectConfig(good({ preMergeCommand: bad })), '"preMergeCommand"');
  }
});

test('lanePauseCommand: absent (null) by default; a list of strings loads frozen; anything else is refused, naming it (SP-395)', () => {
  assert.equal(validateProjectConfig(good()).lanePauseCommand, null);
  assert.equal(validateProjectConfig(good({ lanePauseCommand: null })).lanePauseCommand, null);
  const cfg = validateProjectConfig(good({ lanePauseCommand: ['npm', 'run', 'pipeline', '--', 'check'] }));
  assert.deepEqual(cfg.lanePauseCommand, ['npm', 'run', 'pipeline', '--', 'check']);
  assert.ok(Object.isFrozen(cfg.lanePauseCommand));
  for (const bad of ['npm run pipeline -- check', [], [''], ['npm', 3], {}, 7]) {
    failsNaming(() => validateProjectConfig(good({ lanePauseCommand: bad })), '"lanePauseCommand"');
  }
});

test('laneHeartbeatCommand: absent (null) by default; a list of strings loads frozen; anything else is refused, naming it (SP-397)', () => {
  assert.equal(validateProjectConfig(good()).laneHeartbeatCommand, null);
  assert.equal(validateProjectConfig(good({ laneHeartbeatCommand: null })).laneHeartbeatCommand, null);
  const cfg = validateProjectConfig(good({ laneHeartbeatCommand: ['npm', 'run', '--silent', 'heartbeat', '--', '--beat'] }));
  assert.deepEqual(cfg.laneHeartbeatCommand, ['npm', 'run', '--silent', 'heartbeat', '--', '--beat']);
  assert.ok(Object.isFrozen(cfg.laneHeartbeatCommand));
  for (const bad of ['npm run heartbeat -- --beat', [], [''], ['npm', 3], {}, 7]) {
    failsNaming(() => validateProjectConfig(good({ laneHeartbeatCommand: bad })), '"laneHeartbeatCommand"');
  }
});

test('sqlPaths: empty by default; a list of folders loads; anything else is refused (SP-534)', () => {
  assert.deepEqual(validateProjectConfig(good()).sqlPaths, []);
  assert.deepEqual(validateProjectConfig(good({ sqlPaths: ['db'] })).sqlPaths, ['db']);
  failsNaming(() => validateProjectConfig(good({ sqlPaths: 'db' })), '"sqlPaths"');
});

test('checkInUrlKey: CHECKIN_URL by default; a key name loads; anything else is refused, naming it (SP-450)', () => {
  assert.equal(validateProjectConfig(good()).checkInUrlKey, 'CHECKIN_URL');
  assert.equal(validateProjectConfig(good({ checkInUrlKey: 'HEALTHCHECK_URL' })).checkInUrlKey, 'HEALTHCHECK_URL');
  for (const bad of ['', 'checkin_url', '1URL', 'CHECK-IN', 'https://example.com/ping', 7, null, ['CHECKIN_URL']]) {
    failsNaming(() => validateProjectConfig(good({ checkInUrlKey: bad })), '"checkInUrlKey"');
  }
});

test('audit: changesOnly is off by default; a boolean only; unknown fields refused by name (SP-851)', () => {
  assert.deepEqual({ ...validateProjectConfig(good()).audit }, { changesOnly: false });
  assert.equal(validateProjectConfig(good({ audit: { changesOnly: true } })).audit.changesOnly, true);
  assert.equal(validateProjectConfig(good({ audit: {} })).audit.changesOnly, false);
  failsNaming(() => validateProjectConfig(good({ audit: { changesOnly: 'yes' } })), '"audit"', 'must be true or false');
  failsNaming(() => validateProjectConfig(good({ audit: { deep: true } })), '"audit"', 'unknown field "deep"');
  failsNaming(() => validateProjectConfig(good({ audit: true })), '"audit"', 'must be an object');
});

test('sharedRulebook and rulebookCommit: optional, each field refused by name (SP-870)', () => {
  const rb = { name: 'Made Up UX', repo: 'acme/made-up', files: ['css/a.css', 'docs/B.md'] };
  assert.equal(validateProjectConfig(good()).sharedRulebook, null);
  assert.equal(validateProjectConfig(good()).rulebookCommit, null);
  assert.deepEqual({ ...validateProjectConfig(good({ sharedRulebook: rb })).sharedRulebook, files: [...rb.files] }, rb);
  assert.equal(validateProjectConfig(good({ rulebookCommit: 'none' })).rulebookCommit, 'none');
  assert.equal(validateProjectConfig(good({ rulebookCommit: 'a'.repeat(40) })).rulebookCommit, 'a'.repeat(40));
  failsNaming(() => validateProjectConfig(good({ rulebookCommit: 'abc123' })), '"rulebookCommit"', '40-character');
  failsNaming(() => validateProjectConfig(good({ rulebookCommit: 'A'.repeat(40) })), '"rulebookCommit"', '40-character');
  failsNaming(() => validateProjectConfig(good({ sharedRulebook: { ...rb, extra: 1 } })), '"sharedRulebook"', 'unknown field "extra"');
  failsNaming(() => validateProjectConfig(good({ sharedRulebook: { name: 'x', repo: 'y' } })), '"sharedRulebook"', 'missing its field "files"'.replace('missing', 'missing'));
  failsNaming(() => validateProjectConfig(good({ sharedRulebook: { ...rb, repo: 'no-slash' } })), '"sharedRulebook"', '"owner/name"');
  failsNaming(() => validateProjectConfig(good({ sharedRulebook: { ...rb, files: ['../x'] } })), '"sharedRulebook"', 'repository paths');
  failsNaming(() => validateProjectConfig(good({ sharedRulebook: { ...rb, name: 'Bad\nName' } })), '"sharedRulebook"', 'display name');
});

test('usageLimitSleep: off by default; true or false only, never a word that reads like one (SP-396)', () => {
  assert.equal(validateProjectConfig(good()).usageLimitSleep, false);
  assert.equal(validateProjectConfig(good({ usageLimitSleep: true })).usageLimitSleep, true);
  assert.equal(validateProjectConfig(good({ usageLimitSleep: false })).usageLimitSleep, false);
  for (const bad of ['true', 'yes', 1, 0, null, []]) {
    failsNaming(() => validateProjectConfig(good({ usageLimitSleep: bad })), '"usageLimitSleep"', 'must be true or false');
  }
});

test('laneEnv: empty by default; plain NAME -> text loads frozen (SP-395)', () => {
  assert.deepEqual(validateProjectConfig(good()).laneEnv, {});
  const cfg = validateProjectConfig(good({ laneEnv: { EXAMPLE_CALLER: 'scheduled', MODE2: '' } }));
  assert.deepEqual(cfg.laneEnv, { EXAMPLE_CALLER: 'scheduled', MODE2: '' });
  assert.ok(Object.isFrozen(cfg.laneEnv));
});

test('laneEnv: a name that is not capitals and underscores is refused, naming it', () => {
  for (const name of ['example_caller', 'Example', '1ABC', 'A-B', 'A B', '']) {
    failsNaming(() => validateProjectConfig(good({ laneEnv: { [name]: 'x' } })), '"laneEnv"', JSON.stringify(name), 'capital letters, digits and underscores');
  }
  for (const bad of [['A=1'], 'A=1', null, 3]) failsNaming(() => validateProjectConfig(good({ laneEnv: bad })), '"laneEnv"');
});

test('laneEnv: a name the runner, git or node owns, or one that reads like a secret, is refused; a value must be one plain line', () => {
  for (const name of ['PATH', 'HOME', 'LOOP_RUNNER_PID', 'TRACKER_TOKEN_NAME', 'SPIRALITY_PROJECT', 'CLAUDE_CODE_OAUTH_TOKEN', 'GIT_DIR', 'NODE_OPTIONS']) {
    failsNaming(() => validateProjectConfig(good({ laneEnv: { [name]: 'x' } })), '"laneEnv"', JSON.stringify(name), 'is taken');
  }
  // bash's read-only names (exporting one fails) and the names that change
  // how a shell or program behaves.
  for (const name of ['UID', 'EUID', 'PPID', 'SHELLOPTS', 'BASHOPTS', 'BASH_ENV', 'BASH_XTRACEFD', 'ENV', 'POSIXLY_CORRECT', 'CDPATH', 'PS4', 'TZ', 'LC_ALL', 'LC_CTYPE', 'DYLD_INSERT_LIBRARIES', 'LD_PRELOAD']) {
    failsNaming(() => validateProjectConfig(good({ laneEnv: { [name]: 'x' } })), '"laneEnv"', JSON.stringify(name), 'is taken');
  }
  for (const name of ['API_KEY', 'GITHUB_TOKEN', 'DB_PASSWORD', 'MY_SECRET', 'AUTH']) {
    failsNaming(() => validateProjectConfig(good({ laneEnv: { [name]: 'x' } })), '"laneEnv"', JSON.stringify(name), 'reads like a secret');
  }
  assert.ok(validateProjectConfig(good({ laneEnv: { KEYBOARD_LAYOUT: 'us', MONKEY: 'x' } })), 'a word that only contains KEY is fine');
  for (const v of ['two\nlines', 3, null, ['x']]) {
    failsNaming(() => validateProjectConfig(good({ laneEnv: { EXAMPLE_CALLER: v } })), '"laneEnv"', '"EXAMPLE_CALLER"', 'plain text on one line');
  }
});

// ── The manifest's version and its written format (SP-262) ────────────────

test('manifestVersion: a manifest without it is refused, naming the field and the version expected', () => {
  const config = good();
  delete config.manifestVersion;
  const dir = repoWith(config);
  failsNaming(() => loadProjectConfig({ cwd: dir, env: {} }), '"manifestVersion"', join(dir, CONFIG_FILE), `${MANIFEST_VERSION}`, MANIFEST_DOC);
});

test('manifestVersion: any number but the current one is refused, naming the field, what it found and what it expects', () => {
  assert.equal(MANIFEST_VERSION, 2);
  for (const bad of [1, 3, 0, -1, 1.5, '1', '2', null, true, [2]]) {
    const dir = repoWith({ ...good(), manifestVersion: bad });
    failsNaming(() => loadProjectConfig({ cwd: dir, env: {} }), '"manifestVersion"', `is ${JSON.stringify(bad)}`, 'manifest version 2');
  }
  const cfg = validateProjectConfig(good(), { env: {} });
  assert.equal(cfg.manifestVersion, 2);
});

test('manifestVersion: only the clean-up\'s opt-in lets a manifest with none load, and nothing else is relaxed (SP-507)', () => {
  const config = good();
  delete config.manifestVersion;
  const dir = repoWith(config);
  // Unset, or set to anything but "1": refused exactly as before.
  for (const env of [{}, { [ACCEPT_UNVERSIONED_ENV]: '' }, { [ACCEPT_UNVERSIONED_ENV]: 'yes' }, { [ACCEPT_UNVERSIONED_ENV]: '0' }]) {
    failsNaming(() => loadProjectConfig({ cwd: dir, env }), '"manifestVersion"', join(dir, CONFIG_FILE), MANIFEST_DOC);
  }
  const loaded = loadProjectConfig({ cwd: dir, env: { [ACCEPT_UNVERSIONED_ENV]: '1' } });
  assert.equal(loaded.projectSlug, config.projectSlug);
  // A wrong version is still refused, and so is any other missing key.
  const wrong = repoWith({ ...good(), manifestVersion: 1 });
  failsNaming(() => loadProjectConfig({ cwd: wrong, env: { [ACCEPT_UNVERSIONED_ENV]: '1' } }), '"manifestVersion"', 'is 1');
  const noRepo = good();
  delete noRepo.manifestVersion;
  delete noRepo.githubRepo;
  failsNaming(() => loadProjectConfig({ cwd: repoWith(noRepo), env: { [ACCEPT_UNVERSIONED_ENV]: '1' } }), '"githubRepo"');
});

test('manifestVersion: Spirality\'s own manifest is written to the current version', () => {
  const own = JSON.parse(readFileSync(new URL('../spirality.project.json', import.meta.url), 'utf8'));
  assert.equal(own.manifestVersion, MANIFEST_VERSION);
  assert.equal(Object.keys(own)[0], 'manifestVersion', 'it is the first field, where a reader looks for it');
});

// docs/PROJECT_MANIFEST.md is the one written list of fields. Each is a
// "### `name`" heading under "## The fields", with a "**Required**:" line
// and, when the environment can override it, an "**Overridden by**:" line.
function documentedFields() {
  const text = readFileSync(new URL(`../${MANIFEST_DOC}`, import.meta.url), 'utf8');
  const start = text.indexOf('\n## The fields\n');
  assert.ok(start >= 0, `${MANIFEST_DOC} has a "## The fields" section`);
  const rest = text.slice(start + 1);
  const next = rest.indexOf('\n## ', 1);
  const section = next < 0 ? rest : rest.slice(0, next);
  const fields = new Map();
  for (const block of section.split(/\n(?=### )/).slice(1)) {
    const name = /^### `([A-Za-z]+)`\n/.exec(block)?.[1];
    assert.ok(name, `a field heading in ${MANIFEST_DOC} reads "### \`name\`": ${JSON.stringify(block.split('\n')[0])}`);
    assert.ok(!fields.has(name), `${MANIFEST_DOC} lists "${name}" twice`);
    fields.set(name, {
      required: /^- \*\*Required\*\*: (yes|no)\b/m.exec(block)?.[1] ?? null,
      env: /^- \*\*Overridden by\*\*: `([A-Z_]+)`$/m.exec(block)?.[1] ?? null,
    });
  }
  return { text, fields };
}

test('PROJECT_MANIFEST.md lists every field the loader knows, and nothing else', () => {
  const { fields } = documentedFields();
  const inLoader = Object.keys(SCHEMA);
  const missing = inLoader.filter((k) => !fields.has(k));
  const extra = [...fields.keys()].filter((k) => !Object.hasOwn(SCHEMA, k));
  assert.deepEqual(missing, [], `in the loader's SCHEMA but not in ${MANIFEST_DOC}`);
  assert.deepEqual(extra, [], `in ${MANIFEST_DOC} but not in the loader's SCHEMA`);
  assert.deepEqual([...fields.keys()], inLoader, `${MANIFEST_DOC} lists the fields in SCHEMA's order`);
});

test('PROJECT_MANIFEST.md says, for each field, what the loader does: required or not, and which variable overrides it', () => {
  const { fields } = documentedFields();
  for (const [key, spec] of Object.entries(SCHEMA)) {
    const doc = fields.get(key);
    assert.equal(doc.required, spec.optional ? 'no' : 'yes', `"${key}": its **Required** line`);
    assert.equal(doc.env, spec.env ?? null, `"${key}": its **Overridden by** line`);
  }
});

test('PROJECT_MANIFEST.md states the current version, and the old names are not fields of their own', () => {
  const { text, fields } = documentedFields();
  assert.match(text, new RegExp(`The current version is \\*\\*${MANIFEST_VERSION}\\*\\*\\.`));
  for (const oldName of Object.keys(OLD_NAMES)) assert.ok(!fields.has(oldName), `"${oldName}" is an old name, not a field`);
});

test('the long field list lives only in PROJECT_MANIFEST.md: the loader points there instead', () => {
  const src = readFileSync(new URL('./projectConfig.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes(MANIFEST_DOC), 'projectConfig.mjs names the document');
  assert.doesNotMatch(src, /The keys \(description, then an example value\)/);
});

// ── applicationChecks (SP-264) ──────────────────────────────────────────────

/** A project on the tracker with a bus: what a list of checks needs. */
const BUS = { busProject: 'example-bus', tracker: 'api', trackerUrl: 'http://tracker.example:4180' };

const aCheck = (over = {}) => ({ name: 'site-import-watch', command: 'node scripts/watch.mjs', everyMinutes: 10, ...over });

test('applicationChecks: empty by default; a good list loads frozen with alarm and timeoutSeconds filled in', () => {
  assert.deepEqual(validateProjectConfig(good()).applicationChecks, []);
  const cfg = validateProjectConfig(good({
    ...BUS,
    applicationChecks: [aCheck(), aCheck({ name: 'broken-links', everyMinutes: 60, alarm: false, timeoutSeconds: 300 })],
  }));
  assert.deepEqual(cfg.applicationChecks, [
    { name: 'site-import-watch', command: 'node scripts/watch.mjs', everyMinutes: 10, alarm: true, timeoutSeconds: 60 },
    { name: 'broken-links', command: 'node scripts/watch.mjs', everyMinutes: 60, alarm: false, timeoutSeconds: 300 },
  ]);
  assert.ok(Object.isFrozen(cfg.applicationChecks) && Object.isFrozen(cfg.applicationChecks[0]));
  // Its own output, written back, loads the same.
  assert.deepEqual(validateProjectConfig(good({ ...BUS, applicationChecks: JSON.parse(JSON.stringify(cfg.applicationChecks)) })).applicationChecks, cfg.applicationChecks);
});

test('applicationChecks: each bad entry is refused, naming the entry and the field', () => {
  const withBus = (checks) => good({ ...BUS, applicationChecks: checks });
  const cases = [
    [[{ command: 'x', everyMinutes: 10 }], ['entry 1', '"name"']],
    [[aCheck({ command: undefined })].map(({ command, ...rest }) => rest), ['"site-import-watch"', '"command"']],
    [[(({ everyMinutes, ...rest }) => rest)(aCheck())], ['"site-import-watch"', '"everyMinutes"']],
    [[aCheck({ colour: 'red' })], ['"site-import-watch"', 'unknown field "colour"']],
    [[aCheck(), aCheck({ command: 'other' })], ['entry 2', '"site-import-watch"', '"name"', 'twice']],
    [[aCheck({ everyMinutes: 5 })], ['"site-import-watch"', '"everyMinutes"', '10 or more']],
    [[aCheck({ everyMinutes: 10.5 })], ['"everyMinutes"']],
    [[aCheck({ everyMinutes: '10' })], ['"everyMinutes"']],
    [[aCheck({ name: 'Bad Name' })], ['entry 1', '"name"']],
    [[aCheck({ command: '  ' })], ['"command"']],
    [[aCheck({ command: ['node', 'x'] })], ['"command"']],
    [[aCheck({ alarm: 'yes' })], ['"alarm"']],
    [[aCheck({ timeoutSeconds: 301 })], ['"timeoutSeconds"', '300']],
    [[aCheck({ timeoutSeconds: 0 })], ['"timeoutSeconds"']],
    [['just a string'], ['entry 1']],
    [{ name: 'x' }, ['"applicationChecks"', 'list']],
  ];
  for (const [checks, parts] of cases) {
    failsNaming(() => validateProjectConfig(withBus(checks)), '"applicationChecks"', ...parts);
  }
});

test('applicationChecks: a list with checks but no busProject is refused; an empty list needs none', () => {
  failsNaming(() => validateProjectConfig(good({ tracker: 'api', trackerUrl: BUS.trackerUrl, applicationChecks: [aCheck()] })), '"applicationChecks"', '"busProject"');
  failsNaming(() => validateProjectConfig(good({ tracker: 'api', trackerUrl: BUS.trackerUrl, busProject: null, applicationChecks: [aCheck()] })), '"busProject"');
  assert.deepEqual(validateProjectConfig(good({ applicationChecks: [] })).applicationChecks, []);
});

test('applicationChecks: a list with checks on a project not on the tracker is refused, naming "tracker", since the bus would refuse every post', () => {
  failsNaming(() => validateProjectConfig(good({ busProject: 'example-bus', applicationChecks: [aCheck()] })), '"applicationChecks"', '"tracker"', '"clickup"');
  failsNaming(() => validateProjectConfig(good({ busProject: 'example-bus', tracker: 'clickup', applicationChecks: [aCheck()] })), '"tracker"');
  assert.deepEqual(validateProjectConfig(good({ busProject: 'example-bus', applicationChecks: [] })).applicationChecks, []);
});

test('applicationChecks: Spirality\'s own manifest lists none', () => {
  const own = JSON.parse(readFileSync(new URL('../spirality.project.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateProjectConfig(own, { env: {} }).applicationChecks, []);
});

// ── The named project (SP-270) ───────────────────────────────────────────────

test('SPIRALITY_PROJECT names a checkout folder: absolute, ~ expanded, unset or blank is none', () => {
  assert.equal(PROJECT_ENV, 'SPIRALITY_PROJECT');
  assert.equal(namedProjectFolder({}), null);
  assert.equal(namedProjectFolder({ SPIRALITY_PROJECT: '  ' }), null);
  assert.equal(namedProjectFolder({ SPIRALITY_PROJECT: '/a/b' }), '/a/b');
  assert.equal(namedProjectFolder({ SPIRALITY_PROJECT: '~/WebApps/starcaster' }, { home: '/Users/x' }), '/Users/x/WebApps/starcaster');
  assert.equal(namedProjectFolder({ SPIRALITY_PROJECT: 'sc' }, { cwd: '/w' }), '/w/sc');
});

test('a named project folder reads its own manifest, never one above it, and `file` still wins', () => {
  const above = repoWith(good({ projectSlug: 'above' }));
  const named = join(above, 'checkout');
  mkdirSync(named);
  failsNaming(() => loadProjectConfig({ project: named, cwd: above, env: {} }), join(named, CONFIG_FILE), 'not found', PROJECT_ENV);
  failsNaming(() => loadProjectConfig({ project: join(above, 'gone'), env: {} }), join(above, 'gone'), 'does not exist');
  writeFileSync(join(named, CONFIG_FILE), JSON.stringify(good({ projectSlug: 'named' })));
  const elsewhere = repoWith(good({ projectSlug: 'elsewhere' }));
  assert.equal(loadProjectConfig({ project: named, cwd: elsewhere, env: {} }).projectSlug, 'named');
  assert.equal(loadProjectConfig({ project: named, file: join(elsewhere, CONFIG_FILE), env: {} }).projectSlug, 'elsewhere');
  // No project: today's walk up from the current folder.
  assert.equal(loadProjectConfig({ cwd: elsewhere, env: {} }).projectSlug, 'elsewhere');
  writeFileSync(join(named, CONFIG_FILE), '{ nope');
  failsNaming(() => loadProjectConfig({ project: named, env: {} }), join(named, CONFIG_FILE), 'not valid JSON');
});

// ── server (SP-442) ─────────────────────────────────────────────────────────

const aServer = (over = {}) => ({ job: 'server', port: 4190, watch: ['server/', 'package.json', 'package-lock.json'], ...over });

test('server: none by default, and null is the same as left out', () => {
  assert.equal(validateProjectConfig(good()).server, null);
  assert.equal(validateProjectConfig(good({ server: null })).server, null);
});

test('server: a good one loads frozen, and a checked config checks again', () => {
  const cfg = validateProjectConfig(good({ server: aServer() }));
  assert.deepEqual(cfg.server, { job: 'server', port: 4190, watch: ['server/', 'package.json', 'package-lock.json'] });
  assert.ok(Object.isFrozen(cfg.server) && Object.isFrozen(cfg.server.watch));
  assert.deepEqual(Object.keys(cfg.server), [...SERVER_FIELDS]);
  assert.deepEqual(validateProjectConfig(good({ server: JSON.parse(JSON.stringify(cfg.server)) })).server, cfg.server);
});

test('server: a malformed one is refused, naming "server" and the field', () => {
  const cases = [
    ['just a string', ['object']],
    [[aServer()], ['object']],
    [{ port: 4190, watch: ['a'] }, ['"job"', 'missing']],
    [aServer({ job: '' }), ['"job"']],
    [aServer({ job: 'Server' }), ['"job"']],
    [aServer({ job: 'com.example.server' }), ['"job"']],
    [aServer({ job: 'relay' }), ['"job"', "Spirality's own"]],
    [aServer({ job: 'tracker' }), ['"job"', "Spirality's own"]],
    [aServer({ job: 'loop-build' }), ['"job"', "Spirality's own"]],
    [{ job: 'server', watch: ['a'] }, ['"port"', 'missing']],
    [aServer({ port: 0 }), ['"port"']],
    [aServer({ port: 70000 }), ['"port"']],
    [aServer({ port: '4190' }), ['"port"']],
    [aServer({ port: 41.9 }), ['"port"']],
    [{ job: 'server', port: 4190 }, ['"watch"', 'missing']],
    [aServer({ watch: 'server/' }), ['"watch"', 'list']],
    [aServer({ watch: [] }), ['"watch"', 'at least one']],
    [aServer({ watch: ['server/', 3] }), ['"watch"']],
    [aServer({ watch: ['  '] }), ['"watch"']],
    [aServer({ watch: ['/etc'] }), ['"watch"', '"/etc"', 'inside']],
    [aServer({ watch: ['../other/'] }), ['"watch"', 'inside']],
    [aServer({ watch: [':(exclude)x'] }), ['"watch"', 'inside']],
    [aServer({ label: 'x' }), ['unknown field "label"']],
  ];
  for (const [server, parts] of cases) {
    failsNaming(() => validateProjectConfig(good({ server })), '"server"', ...parts);
  }
});

test('server: Spirality\'s own manifest names none', () => {
  const own = JSON.parse(readFileSync(new URL('../spirality.project.json', import.meta.url), 'utf8'));
  assert.equal(validateProjectConfig(own, { env: {} }).server, null);
});

test('server: project_config.mjs answers each field for the shell runners, and an empty line when there is no server', () => {
  const script = fileURLToPath(new URL('../scripts/project_config.mjs', import.meta.url));
  const ask = (dir, key) => execFileSync('node', [script, key], { env: { ...process.env, SPIRALITY_PROJECT: dir }, encoding: 'utf8' });
  const withServer = repoWith(good({ server: aServer() }));
  assert.equal(ask(withServer, 'server.job'), 'server\n');
  assert.equal(ask(withServer, 'server.port'), '4190\n');
  assert.equal(ask(withServer, 'server.watch'), 'server/\npackage.json\npackage-lock.json\n');
  const without = repoWith(good());
  for (const key of ['server.job', 'server.port', 'server.watch']) assert.equal(ask(without, key), '\n', key);
  assert.throws(() => execFileSync('node', [script, 'server.nope'], { env: { ...process.env, SPIRALITY_PROJECT: withServer }, stdio: 'pipe' }), /has no field "nope"/);
});

// ── cardChecks (SP-629) ─────────────────────────────────────────────────────

const cCheck = (over = {}) => ({ name: 'db-file-run', command: ['node', 'scripts/has_run.mjs'], ...over });

test('cardChecks: empty by default; a good list loads frozen with the time limit filled in', () => {
  assert.deepEqual(validateProjectConfig(good()).cardChecks, []);
  const cfg = validateProjectConfig(good({ cardChecks: [cCheck(), cCheck({ name: 'account-working', timeoutSeconds: 60 })] }));
  assert.deepEqual(cfg.cardChecks, [
    { name: 'db-file-run', command: ['node', 'scripts/has_run.mjs'], timeoutSeconds: 20 },
    { name: 'account-working', command: ['node', 'scripts/has_run.mjs'], timeoutSeconds: 60 },
  ]);
  assert.ok(Object.isFrozen(cfg.cardChecks) && Object.isFrozen(cfg.cardChecks[0]) && Object.isFrozen(cfg.cardChecks[0].command));
});

test('cardChecks: each bad entry is refused, naming the entry and the field', () => {
  const cases = [
    [[(({ name, ...rest }) => rest)(cCheck())], ['entry 1', '"name"']],
    [[(({ command, ...rest }) => rest)(cCheck())], ['"db-file-run"', '"command"']],
    [[cCheck({ command: 'node x.mjs' })], ['"command"', 'list']],
    [[cCheck({ command: [] })], ['"command"']],
    [[cCheck({ command: ['node', ' '] })], ['"command"']],
    [[cCheck({ colour: 'red' })], ['unknown field "colour"']],
    [[cCheck(), cCheck()], ['entry 2', '"name"', 'twice']],
    [[cCheck({ name: 'Bad Name' })], ['"name"']],
    [[cCheck({ timeoutSeconds: 0 })], ['"timeoutSeconds"']],
    [[cCheck({ timeoutSeconds: 61 })], ['"timeoutSeconds"', '60']],
    [[cCheck({ timeoutSeconds: 1.5 })], ['"timeoutSeconds"']],
    [['x'], ['entry 1', 'object']],
  ];
  for (const [checks, words] of cases) {
    assert.throws(() => validateProjectConfig(good({ cardChecks: checks })), (err) => {
      for (const w of words) assert.ok(err.message.includes(w), `${JSON.stringify(checks)}: "${w}" not in: ${err.message}`);
      return true;
    });
  }
  assert.throws(() => validateProjectConfig(good({ cardChecks: 'node x' })), /list of checks/);
});

test('rebuildableIgnored is optional: no list is null, which is not the same as an empty list (SP-662)', () => {
  const raw = JSON.parse(readFileSync(new URL('../spirality.project.json', import.meta.url), 'utf8'));
  delete raw.rebuildableIgnored;
  assert.equal(validateProjectConfig(raw).rebuildableIgnored, null);
  assert.deepEqual(validateProjectConfig({ ...raw, rebuildableIgnored: [] }).rebuildableIgnored, []);
  assert.deepEqual(validateProjectConfig({ ...raw, rebuildableIgnored: ['dist'] }).rebuildableIgnored, ['dist']);
  assert.throws(() => validateProjectConfig({ ...raw, rebuildableIgnored: 'dist' }), /"rebuildableIgnored" must be a list/);
});

// ── productionSql (SP-682) ──────────────────────────────────────────────────

const PSQL = { history: 'supabase-migrations', dopplerProject: 'p', dopplerConfig: 'prd', tokenKey: 'TOKEN_NAME', refKey: 'REF_NAME' };

test('productionSql: none by default; a good object loads; each bad field is refused by name', () => {
  assert.equal(validateProjectConfig(good()).productionSql, null);
  assert.deepEqual(validateProjectConfig(good({ productionSql: PSQL })).productionSql, PSQL);
  failsNaming(() => validateProjectConfig(good({ productionSql: 'x' })), '"productionSql"');
  failsNaming(() => validateProjectConfig(good({ productionSql: { ...PSQL, extra: 1 } })), 'unknown field "extra"');
  const { refKey, ...lacking } = PSQL;
  failsNaming(() => validateProjectConfig(good({ productionSql: lacking })), 'missing its field "refKey"');
  failsNaming(() => validateProjectConfig(good({ productionSql: { ...PSQL, history: 'files' } })), '"history"');
  failsNaming(() => validateProjectConfig(good({ productionSql: { ...PSQL, tokenKey: 'lower' } })), '"tokenKey"');
  failsNaming(() => validateProjectConfig(good({ productionSql: { ...PSQL, dopplerConfig: '' } })), '"dopplerConfig"');
});

test('productionSql plain-files (SP-683): explained is optional, needs a reason per .sql file, and is for plain-files only', () => {
  const plain = { ...PSQL, history: 'plain-files' };
  assert.deepEqual(validateProjectConfig(good({ productionSql: plain })).productionSql, plain);
  const withExplained = { ...plain, explained: { 'db/x.sql': 'reader removed' } };
  assert.deepEqual(validateProjectConfig(good({ productionSql: withExplained })).productionSql, withExplained);
  failsNaming(() => validateProjectConfig(good({ productionSql: { ...plain, explained: { 'db/x.sql': '' } } })), 'needs a reason');
  failsNaming(() => validateProjectConfig(good({ productionSql: { ...plain, explained: { 'notes.md': 'why' } } })), 'ending in .sql');
  failsNaming(() => validateProjectConfig(good({ productionSql: { ...plain, explained: ['db/x.sql'] } })), '"explained"');
  failsNaming(() => validateProjectConfig(good({ productionSql: { ...PSQL, explained: { 'db/x.sql': 'why' } } })), 'plain-files');
});
