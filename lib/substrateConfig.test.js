'use strict';

/**
 * The CommonJS config bridge (task 86bcgmnpy, slice 1).
 *
 * Three things are worth a test here and nothing else is: that a consumer reads
 * ITS OWN config rather than this package's, that an ABSENT config degrades to
 * wording that names no project instead of throwing, and that a config which is
 * PRESENT AND BROKEN does the opposite and fails loudly. The first was a real
 * bug, found by installing the package into a throwaway consumer and reading
 * the sender tag back; it said "[CC-spirality]" inside what was standing in for
 * StarCaster.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sc = require('./substrateConfig.js');

/** A complete, valid config, as a project's own file would be. */
const configFor = (overrides) => JSON.stringify({
  manifestVersion: 2, workspaceId: '111',
  spaceId: '222',
  loopQueueListId: '333',
  operatorUserId: '444',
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

/** Run `fn` with the process rooted in a throwaway folder holding `contents`. */
function inRepoWith(contents, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'substrate-config-'));
  if (contents !== null) fs.writeFileSync(path.join(dir, 'spirality.project.json'), contents);
  const before = process.cwd();
  try {
    process.chdir(dir);
    sc.resetProjectConfig();
    return fn(dir);
  } finally {
    process.chdir(before);
    sc.resetProjectConfig();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("the config read is the CONSUMER's, found from the working directory", () => {
  inRepoWith(configFor({ operatorName: 'Dana', projectSlug: 'starcaster' }), () => {
    assert.equal(sc.operatorName(), 'Dana');
    assert.equal(sc.machineSenderTag('bus-relay'), '[CC-starcaster bus-relay]');
    assert.equal(sc.machineSenderTag(), '[CC-starcaster]');
    assert.equal(sc.machineSenderTag('bus-relay', { agent: 'AG' }), '[AG-starcaster bus-relay]');
  });
});

test('the config is found from a subfolder too, the way a loop is run', () => {
  inRepoWith(configFor({ projectSlug: 'wavecenter' }), (dir) => {
    const deep = path.join(dir, 'a', 'b');
    fs.mkdirSync(deep, { recursive: true });
    process.chdir(deep);
    sc.resetProjectConfig();
    assert.equal(sc.machineSenderTag(), '[CC-wavecenter]');
  });
});

test('no config at all degrades to wording that names no project', () => {
  inRepoWith(null, () => {
    assert.equal(sc.projectConfig(), null);
    assert.equal(sc.operatorName(), 'the operator');
    assert.equal(sc.machineSenderTag('bus-relay'), '[CC-loop bus-relay]');
    assert.deepEqual(sc.legacyMachinePrefixes(), []);
  });
});

test('A CONFIG THAT IS PRESENT AND BROKEN FAILS LOUDLY — it is not "no config"', () => {
  // The whole point: an absent config is an expected state, a broken one is a
  // fault. Reading them the same way let one typo'd key take the project name,
  // the legacy prefixes and the whole `projectScripts` map out silently, which
  // re-skipped the wiring tests green (review of 86bcgmnpy, round 2).
  const broken = {
    'a key that is not a key at all': configFor({ operatorNmae: 'Sam' }),
    'a key with the wrong shape': configFor({ loopQueueListId: 'not-an-id' }),
    'a required key missing': configFor({ operatorName: undefined }),
    'not JSON': '{ not json',
    'an empty object': '{}',
  };
  for (const [label, contents] of Object.entries(broken)) {
    inRepoWith(contents, () => {
      assert.throws(() => sc.projectConfig(), { name: 'ProjectConfigError' }, label);
      // AND EVERY READER THROUGH IT, so no caller gets a quiet fallback either.
      assert.throws(() => sc.operatorName(), { name: 'ProjectConfigError' }, label);
      assert.throws(() => sc.machineSenderTag(), { name: 'ProjectConfigError' }, label);
      assert.throws(() => sc.legacyMachinePrefixes(), { name: 'ProjectConfigError' }, label);
      assert.throws(() => sc.mergePhrases(), { name: 'ProjectConfigError' }, label);
      // EVERY TIME, not just the first: a cached failure would be one loud line
      // followed by quiet ones.
      assert.throws(() => sc.operatorName(), { name: 'ProjectConfigError' }, label);
    });
  }
});

test('a broken config fails the project-script read too, instead of skipping green', () => {
  // This is the exact chain round 1's fix closed and a quiet fallback reopened:
  // `projectScripts` became `{}` and 45 door checks skipped saying nothing was
  // configured, which was untrue.
  const ps = require('./projectScripts.js');
  inRepoWith(configFor({ operatorNmae: 'Sam', projectScripts: { door: 'door.mjs' } }), () => {
    let skipped = null;
    assert.throws(() => ps.skipWithoutDoor({ skip: (why) => { skipped = why; } }),
      { name: 'ProjectConfigError' });
    assert.equal(skipped, null, 'a broken config never turns into a skip');
  });
});

test('merge phrases are the PROJECT\'s, not a literal in the module', () => {
  // CLAUDE.md rule 2 names merge phrases as config. A project that adds a
  // phrase must be able to merge with it; one that drops "approve" must not.
  const names = ['mergeOnComment.js'];
  const [mergeOnComment] = inRepoWith(null, () => freshRequire(names));
  try {
    inRepoWith(configFor({ mergePhrases: ['land it', 'merge'] }), () => {
      assert.deepEqual(sc.mergePhrases(), ['land it', 'merge']);
      assert.deepEqual(mergeOnComment.MERGE_PHRASES, ['land it', 'merge']);
      assert.equal(mergeOnComment.isMergeCommand('land it'), true);
      assert.equal(mergeOnComment.isMergeCommand('Land it.'), true, 'and still normalised');
      assert.equal(mergeOnComment.isMergeCommand('approve'), false,
        'a phrase this project dropped must not merge');
      assert.equal(mergeOnComment.isMergeCommand('do not land it yet'), false,
        'still a WHOLE-comment match, never a substring');
    });
    // With no config at all, StarCaster's four, which is what every project
    // config lists today — so nothing in service changes behaviour.
    inRepoWith(null, () => {
      assert.deepEqual(sc.mergePhrases(), ['merge', 'merge it', 'ship it', 'approve']);
      assert.deepEqual(mergeOnComment.MERGE_PHRASES, ['merge', 'merge it', 'ship it', 'approve']);
      assert.equal(mergeOnComment.isMergeCommand('ship it'), true);
    });
  } finally {
    for (const n of names) delete require.cache[require.resolve(`./${n}`)];
  }
});

test('A CONFIGURED PHRASE WRITTEN THE WAY A PERSON WRITES IT STILL MERGES', () => {
  // Round 3's bug (review of 86bcgmnpy). `isMergeCommand` normalized the
  // COMMENT and then looked for an exact match among the phrases AS WRITTEN.
  // That was safe while the phrases were a lower-case literal in the module
  // and unsafe the moment they became a project's config value: a project that
  // wrote "Ship it" loaded with no error and then never merged on anything,
  // which is the operator's merge word being ignored in silence. Both sides are
  // normalized now.
  const names = ['mergeOnComment.js'];
  const [mergeOnComment] = inRepoWith(null, () => freshRequire(names));
  try {
    inRepoWith(configFor({ mergePhrases: ['Ship it', 'Merge!', 'land  it', '**go**'] }), () => {
      for (const said of ['ship it', 'Ship it', 'SHIP IT.', '  ship it\n']) {
        assert.equal(mergeOnComment.isMergeCommand(said), true, said);
      }
      assert.equal(mergeOnComment.isMergeCommand('merge'), true, 'punctuation in the phrase');
      assert.equal(mergeOnComment.isMergeCommand('land it'), true, 'a double space in the phrase');
      assert.equal(mergeOnComment.isMergeCommand('go'), true, 'emphasis in the phrase');
      // Normalizing both sides must not loosen the whole-comment rule.
      assert.equal(mergeOnComment.isMergeCommand('do not ship it yet'), false);
      assert.equal(mergeOnComment.isMergeCommand('approve'), false,
        'a phrase this project does not list must not merge');
      // The exported list still reads as the config wrote it.
      assert.deepEqual(mergeOnComment.MERGE_PHRASES, ['Ship it', 'Merge!', 'land  it', '**go**']);
    });
  } finally {
    for (const n of names) delete require.cache[require.resolve(`./${n}`)];
  }
});

test('A PHRASE THAT NORMALIZES AWAY NEVER MERGES ON SILENCE', () => {
  // `projectConfig.mjs` refuses such a phrase at load time, so this is the
  // matcher's own belt for the no-config path and for any caller that hands it
  // a list directly: an empty phrase must not equal an empty comment.
  const names = ['mergeOnComment.js'];
  const [mergeOnComment] = inRepoWith(null, () => freshRequire(names));
  try {
    assert.throws(
      () => inRepoWith(configFor({ mergePhrases: ['merge', '.'] }), () => sc.mergePhrases()),
      { name: 'ProjectConfigError' },
      'a phrase with no letter or digit is refused where the config is read',
    );
    inRepoWith(null, () => {
      assert.equal(mergeOnComment.isMergeCommand(''), false);
      assert.equal(mergeOnComment.isMergeCommand('   '), false);
      assert.equal(mergeOnComment.isMergeCommand('.'), false);
    });
  } finally {
    for (const n of names) delete require.cache[require.resolve(`./${n}`)];
  }
});

test("legacy machine prefixes come from the project's own history", () => {
  inRepoWith(configFor({ legacyMachinePrefixes: ['[CC-starcaster]', '[AG-starcaster]'] }), () => {
    assert.deepEqual(sc.legacyMachinePrefixes(), ['[CC-starcaster]', '[AG-starcaster]']);
  });
});

test('machineComment builds its marker and prefix list from that config', () => {
  // The point of the move: the module holds no project name of its own.
  inRepoWith(configFor({ operatorName: 'Dana', legacyMachinePrefixes: ['[CC-oldname]'] }), () => {
    const file = require.resolve('./machineComment.js');
    delete require.cache[file];
    // eslint-disable-next-line global-require
    const mc = require('./machineComment.js');
    try {
      assert.match(mc.MACHINE_MARKER_LINE, /under Dana's token/);
      assert.ok(mc.LEGACY_MACHINE_PREFIXES.includes('[CC-oldname]'),
        "the project's retired prefix is honoured");
      assert.ok(mc.LEGACY_MACHINE_PREFIXES.includes('[auto-merge]'),
        'a lane name is the same everywhere and stays in the module');
      assert.equal(mc.isMachineComment('[CC-oldname] built something'), true);
    } finally {
      delete require.cache[file];
    }
  });
});

/** Require `names` fresh, as a process that has never loaded them would. */
function freshRequire(names) {
  const files = names.map((n) => require.resolve(`./${n}`));
  for (const f of files) delete require.cache[f];
  // eslint-disable-next-line global-require
  return files.map((f) => require(f));
}

test('NOTHING FREEZES AT LOAD — a module required with no config still names the operator later', () => {
  // A launchd runner starts with its working directory at `/`. If a module
  // read the name while loading, every card it stamped afterwards would say
  // "the operator" no matter where the work happened (review of 86bcgmnpy).
  const names = ['machineComment.js', 'refusalClass.js', 'operatorCard.js', 'waitingOnOperator.js'];
  const [mc, rc, oc, wo] = inRepoWith(null, () => freshRequire(names));
  try {
    inRepoWith(configFor({ operatorName: 'Sam', legacyMachinePrefixes: ['[CC-oldname]'] }), () => {
      assert.match(mc.MACHINE_MARKER_LINE, /under Sam's token/);
      assert.match(mc.stampMachineComment('built it'), /under Sam's token/);
      assert.equal(mc.isMachineComment('[CC-oldname] built something'), true);
      assert.match(rc.refusalNeeds(rc.REFUSAL_CODES.prAlreadyMerged), /\*\*an agent session or Sam\*\*/);
      assert.match(rc.refusalNeeds(rc.REFUSAL_CODES.authorizationPredatesVerdict), /\*\*Sam\*\*/);
      assert.equal(oc.BANNER_LABEL, 'NEEDED FROM SAM: ');
      assert.ok(oc.cardBlocks({ asked: 'x' })[0].text.startsWith("SAM'S WORDS"));
      assert.match(wo.verdictLine({ verdict: wo.WAITING, why: 'a card' }), /^WAITING ON SAM — /);
      assert.match(wo.verdictLine({ verdict: wo.NOT_WAITING, why: 'none' }), /^NOT waiting on Sam — /);
    });
  } finally {
    for (const n of names) delete require.cache[require.resolve(`./${n}`)];
  }
});

test('a project script that is configured but missing FAILS — it never skips green', () => {
  const ps = require('./projectScripts.js');
  inRepoWith(configFor({ projectScripts: { door: 'scripts/not_there.mjs' } }), () => {
    let skipped = null;
    const t = { skip: (why) => { skipped = why; } };
    assert.throws(() => ps.skipWithoutDoor(t), /"door" script is configured .* cannot be read/);
    assert.equal(skipped, null, 'a configured script never turns into a skip');
  });
  inRepoWith(configFor({ projectScripts: {} }), () => {
    let skipped = null;
    assert.equal(ps.skipWithoutDoor({ skip: (why) => { skipped = why; } }), true);
    assert.match(skipped, /no project "door" script configured here/);
  });
  inRepoWith(configFor({ projectScripts: { door: 'door.mjs' } }), (dir) => {
    fs.writeFileSync(path.join(dir, 'door.mjs'), '// the door\n');
    assert.equal(ps.doorSource(), '// the door\n');
  });
});

// ── Slice 2 (2026-10-13): two more reads, one more helper, same three rules ──

test('the log folder and the caller variable are the PROJECT\'s, with project-neutral fallbacks', () => {
  inRepoWith(configFor({ projectSlug: 'star-caster', logDir: '~/sc-logs' }), () => {
    assert.equal(sc.logDir(), '~/sc-logs');
    assert.equal(sc.callerEnvVar(), 'STAR_CASTER_CALLER', 'a slug that is not an identifier becomes one');
  });
  inRepoWith(configFor({ projectSlug: 'starcaster' }), () => {
    assert.equal(sc.callerEnvVar(), 'STARCASTER_CALLER', "StarCaster's own name for it, unchanged");
  });
  inRepoWith(null, () => {
    assert.equal(sc.logDir(), '~/loop-logs');
    assert.equal(sc.callerEnvVar(), 'LOOP_CALLER');
  });
});

test('NOTHING FREEZES AT LOAD in the slice-2 modules either', () => {
  // Same rule as above, for every sentence slice 2 made config-driven: the
  // modules are required with NO config, then read under a project's config.
  const names = ['wipCap.js', 'busRelayPlan.js', 'autoMergeLane.js', 'passTimeout.js', 'pipelinePause.js', 'pulse.js', 'busFallback.js'];
  const [wc, br, am, pt, pp, pu, bf] = inRepoWith(null, () => freshRequire(names));
  try {
    inRepoWith(configFor({ operatorName: 'Sam', projectSlug: 'example', logDir: '~/ex-logs' }), () => {
      const held = wc.wipDecision({
        prs: [{ number: 1, state: 'OPEN', body: 'ClickUp: https://app.clickup.com/t/x1' }],
        ticketStatusById: { x1: 'Ready to launch' }, cap: 5, operatorCap: 1,
      });
      assert.equal(held.limitHit, 'operator');
      assert.match(held.message, /waiting on Sam \(ceiling 1\)/);
      assert.match(held.message, /already waiting on Sam, and building more/);
      assert.match(br.handHeldText({}), /^HELD BY HAND — Sam is working this ticket/);
      assert.match(am.digestBody({ entries: [] }), /^\[CC-example bus-relay\] Auto-merge digest/);
      assert.match(am.nearMissNotice({}), /^\[CC-example bus-relay\] THAT DID NOT TAKE/);
      assert.match(pp.nagMessage({}), /^\[CC-example\] The build pipeline is still PAUSED/);
      assert.match(pp.resumedMessage({}), /^\[CC-example\] The build pipeline is RUNNING again/);
      assert.match(pp.resumeAuthorization({ operatorAsked: false }).message, /If Sam has said to resume/);
      assert.match(pp.resumeAuthorization({ operatorAsked: true, why: ' ' }).message, /paste what Sam actually said/);
      assert.match(pu.STAGE_THRESHOLDS['ready to launch'].why, /only Sam moves a ticket out of this stage/);
      assert.match(String(bf.renderFallbackSeed()), /2026-09-21 Sam chose to stay on the free plan/);
      const note = pt.timeoutNote({
        skill: 'loop-build', limitSeconds: 7200, at: 'x', rows: [], stuck: { kind: 'idle' },
        decision: { stop: 2, escalate: true },
      });
      assert.match(note, /goes to Sam instead of back to the claim line/);
      // The log folder is shared by every project, so the note names this
      // project's log, the way scripts/loop_runner.sh names it (SP-263).
      const long = pt.timeoutNote({
        skill: 'loop-build', limitSeconds: 7200, at: 'x', stuck: { kind: 'idle' },
        rows: Array.from({ length: 40 }, (_, i) => ({ depth: 1, seconds: i, command: `c${i}` })),
        decision: { stop: 1, escalate: false },
      });
      assert.match(long, /the full list is in ~\/ex-logs\/example-loop-build\.log\)/);
      assert.equal(sc.laneLogFile('relay'), '~/ex-logs/example-relay.log');
    });
    // A lane name, when the manifest has one, names the file (not the slug).
    inRepoWith(configFor({ projectSlug: 'example', laneName: 'renamed', logDir: '~/ex-logs' }), () => {
      const [, , , ptn] = freshRequire(names);
      assert.equal(sc.laneLogFile('relay'), '~/ex-logs/renamed-relay.log');
      // The timed-out note points at the lane-named file, never the slug's.
      const long = ptn.timeoutNote({
        skill: 'loop-build', limitSeconds: 7200, at: 'x', stuck: { kind: 'idle' },
        rows: Array.from({ length: 40 }, (_, i) => ({ depth: 1, seconds: i, command: `c${i}` })),
        decision: { stop: 1, escalate: false },
      });
      assert.match(long, /the full list is in ~\/ex-logs\/renamed-loop-build\.log\)/);
      assert.doesNotMatch(long, /example-loop-build/);
    });
  } finally {
    for (const n of names) delete require.cache[require.resolve(`./${n}`)];
  }
});

test('with no project slug, a lane\'s log is named in words, never invented as loop-<lane>.log', () => {
  // laneFile (scripts/lib/laneFiles.mjs) refuses a missing slug, so the
  // sentence form does not guess one either (SP-263 review).
  inRepoWith(null, () => {
    assert.equal(sc.laneLogFile('loop-build'), "the loop-build lane's log");
    assert.doesNotMatch(sc.laneLogFile('relay'), /loop-relay\.log/);
  });
});

test('a project FOLDER that is configured but missing, or not a folder, FAILS — it never skips green', () => {
  const ps = require('./projectScripts.js');
  inRepoWith(configFor({ projectScripts: { gates: 'scripts/not_there' } }), () => {
    let skipped = null;
    assert.throws(() => ps.skipWithoutProjectDir({ skip: (why) => { skipped = why; } }, 'gates'),
      /"gates" folder is configured .* cannot be read/);
    assert.equal(skipped, null, 'a configured folder never turns into a skip');
  });
  inRepoWith(configFor({ projectScripts: { gates: 'a-file' } }), (dir) => {
    fs.writeFileSync(path.join(dir, 'a-file'), '');
    assert.throws(() => ps.projectDir('gates'), /which is not a folder/);
  });
  inRepoWith(configFor({ projectScripts: {} }), () => {
    let skipped = null;
    assert.equal(ps.skipWithoutProjectDir({ skip: (why) => { skipped = why; } }, 'gates'), true);
    assert.match(skipped, /no project "gates" folder configured here/);
  });
  inRepoWith(configFor({ projectScripts: { gates: 'scripts' } }), (dir) => {
    fs.mkdirSync(path.join(dir, 'scripts'));
    // macOS hands out /var/… and reports /private/var/… back; compare real paths.
    assert.equal(fs.realpathSync(ps.projectDir('gates')), fs.realpathSync(path.join(dir, 'scripts')));
    assert.equal(fs.realpathSync(ps.projectRoot()), fs.realpathSync(dir), 'the project root is the folder holding the config');
  });
  inRepoWith(null, () => {
    assert.equal(ps.projectRoot(), null, 'no config, no project root');
  });
});

test('SPIRALITY_PROJECT names the checkout whose config is read, over the one found from the working directory (SP-270)', () => {
  const named = fs.mkdtempSync(path.join(os.tmpdir(), 'substrate-named-'));
  fs.writeFileSync(path.join(named, 'spirality.project.json'), configFor({
    projectSlug: 'starcaster', operatorName: 'Dana', mergePhrases: ['ship the thing'], trackerUrl: 'http://named.example:4180',
  }));
  const before = process.env.SPIRALITY_PROJECT;
  try {
    inRepoWith(configFor({ projectSlug: 'spirality', mergePhrases: ['merge'] }), () => {
      assert.equal(sc.machineSenderTag('relay'), '[CC-spirality relay]');
      process.env.SPIRALITY_PROJECT = named;
      // The cache is keyed on the named folder, so naming one is a fresh read.
      assert.equal(sc.machineSenderTag('relay'), '[CC-starcaster relay]');
      assert.equal(sc.operatorName(), 'Dana');
      assert.deepEqual(sc.mergePhrases(), ['ship the thing']);
      assert.equal(sc.filedTrackerUrl(), 'http://named.example:4180');
      // Empty is "nothing named": back to the working directory's.
      process.env.SPIRALITY_PROJECT = '';
      assert.equal(sc.machineSenderTag('relay'), '[CC-spirality relay]');
      // A named folder with no config is refused naming the file, never a fallback.
      process.env.SPIRALITY_PROJECT = path.join(named, 'nowhere');
      assert.throws(() => sc.machineSenderTag(), /nowhere.*does not exist/);
    });
  } finally {
    if (before === undefined) delete process.env.SPIRALITY_PROJECT; else process.env.SPIRALITY_PROJECT = before;
    sc.resetProjectConfig();
    fs.rmSync(named, { recursive: true, force: true });
  }
});
