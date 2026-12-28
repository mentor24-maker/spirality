import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCard, validateCard, buildCard, renderCard, cardSurvived, findBlockquoteLines, findBranchLinks, branchLinkRefusal, findSqlFiles, sqlBlockFiles, sqlBlocks, sqlFilesWithoutBlock, sqlBlockFor, sqlHandoffRefusal, databaseFiles, sqlHeaderSentence, sqlFilesMissingFromNeeded, launchSqlRefusal, SQL_BLOCK_HEAD, countWords, fenceFor, fenceLines, splitFences, renderCardComment, choiceFormProblems } from './operatorCard.mjs';

const sixty = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');

const good = `@@ASKED
build the to-do list
@@WHEN
2026-10-11 9:40am
@@CONTEXT
${sixty}
@@NEEDED
Pick option A or B.
Your move: Reply — A or B.`;

test('a well-formed card parses, validates and renders with the banner last', () => {
  const { card, rendered, comment } = buildCard(good);
  assert.equal(card.asked, 'build the to-do list');
  assert.equal(validateCard(card).length, 0);
  assert.ok(rendered.trim().endsWith('#'.repeat(29)));
  assert.ok(rendered.includes('NEEDED FROM DANE: Pick option A or B.'));
  const banner = comment.filter((r) => r.attributes && r.attributes.color);
  assert.ok(banner.length >= 3);
});

test('the three required sections and the word range are enforced', () => {
  const card = parseCard('@@ASKED\n\n@@CONTEXT\ntoo short\n@@NEEDED\n');
  const problems = validateCard(card);
  assert.ok(problems.some((p) => p.startsWith('@@ASKED is empty')));
  assert.ok(problems.some((p) => p.includes('the floor is 50')));
  assert.ok(problems.some((p) => p.startsWith('@@NEEDED is empty')));
  const long = `@@ASKED\nx\n@@CONTEXT\n${Array.from({ length: 120 }, () => 'w').join(' ')}\n@@NEEDED\ny`;
  assert.ok(validateCard(parseCard(long)).some((p) => p.includes('the ceiling is 100')));
});

test('text before the first marker, unknown markers and a bare @@MEASURED are refused', () => {
  assert.throws(() => parseCard('hello\n@@ASKED\nx'), /text before the first/);
  assert.throws(() => parseCard('@@BOGUS\nx'), /not a card section/);
  assert.throws(() => parseCard('@@EVIDENCE\n@@MEASURED\nx'), /SAME line/);
  assert.throws(() => parseCard('@@ASKED\nx\n@@ASKED\ny'), /appears twice/);
});

test('blockquotes are refused anywhere outside a fence', () => {
  assert.deepEqual(findBlockquoteLines('a\n> b\n```\n> inside fence is fine\n```\n> c'), [2, 6]);
  const card = parseCard(`${good}\n> quoted`);
  assert.ok(validateCard(card).some((p) => p.includes('blockquote')));
});

test('his own ``` inside a four-backtick @@ASKED fence does not end the fence', () => {
  assert.deepEqual(findBlockquoteLines('````\nsee:\n```\n> from the email\n```\n````'), []);
  assert.deepEqual(findBlockquoteLines('~~~\n```\n> from the email\n~~~\n> c'), [5]);
});

test('@@ASKED may carry his own "> " and ``` lines bare: the card fences it with a longer run (SP-44)', () => {
  const card = parseCard(good.replace('@@ASKED\n', '@@ASKED\n> his pasted line\n```\nnpm run thing\n```\n'));
  assert.ok(!validateCard(card).some((p) => p.includes('blockquote')));
  const fence = fenceFor(card.asked);
  assert.equal(fence, '````');
  assert.ok(renderCard(card).includes(`${fence}\n${card.asked}\n${fence}\n`), renderCard(card));
});

test('a costly ask needs evidence with a fence, output and a measured line', () => {
  const costly = good.replace('Pick option A or B.', 'Please upgrade the plan.');
  assert.ok(validateCard(parseCard(costly)).some((p) => p.startsWith('@@EVIDENCE is missing')));
  const withEvidence = `${costly}\n@@EVIDENCE\n@@MEASURED 8:04pm\n\`\`\`\n$ doppler me\nDanes-MacBook\n\`\`\``;
  assert.equal(validateCard(parseCard(withEvidence)).length, 0);
  assert.ok(renderCard(parseCard(withEvidence)).includes('measured at 8:04pm'));
  const noOutput = `${costly}\n@@EVIDENCE\n@@MEASURED 8:04pm\n\`\`\`\n$ doppler me\n\`\`\``;
  assert.ok(validateCard(parseCard(noOutput)).some((p) => p.includes('no output')));
});

test("cardSurvived notices when Dane's words were eaten", () => {
  const { card, rendered } = buildCard(good);
  assert.equal(cardSurvived(card, rendered), null);
  assert.ok(cardSurvived(card, rendered.replace('build the to-do list', '')));
  assert.equal(countWords('a — b, c!'), 3);
});

test('the card check and the card builder agree on where a fence ends (SP-44)', () => {
  for (const fenced of ['~~~\n> line from the email\n~~~', '````\n```\n> x\n```\n````']) {
    const card = parseCard(good.replace(sixty, `${sixty}\n${fenced}`));
    assert.deepEqual(validateCard(card), []);
    const quoted = renderCardComment(card).filter((r) => /^> /m.test(r.text));
    assert.ok(quoted.length, 'the quoted line is in the comment');
    for (const r of quoted) assert.equal(r.attributes?.['code-block'], 'plain', `"${r.text}" went out as plain text`);
  }
  assert.deepEqual(splitFences('a\n````\n```\nb\n```\n````\nc').blocks, [['```', 'b', '```']]);
  assert.deepEqual(fenceLines('~~~\nx\n```\n~~~').map((l) => l.role), ['open', 'body', 'body', 'close']);
});

test('the card `ask` posts needs the same one-line move as the shared module (SP-68)', async () => {
  const shared = (await import('../../lib/operatorCard.js')).default;
  const mjs = await import('./operatorCard.mjs');
  const sixty = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ');
  const without = mjs.parseCard(`@@ASKED\nx\n@@CONTEXT\n${sixty}\n@@NEEDED\nPick A or B.`);
  assert.ok(mjs.validateCard(without).some((p) => /must END with one line naming his move/.test(p)));
  assert.equal(mjs.readYourMove, shared.readYourMove, 'one rule, not a copy');
  assert.throws(() => mjs.buildCard(`@@ASKED\nx\n@@CONTEXT\n${sixty}\n@@NEEDED\nmove this ticket to Live yourself\nYour move: Reply — ok`), /move the ticket himself/);
});

test('the card `ask` posts refuses a Doppler write command, as the shared module does', async () => {
  const shared = (await import('../../lib/operatorCard.js')).default;
  const mjs = await import('./operatorCard.mjs');
  const sixty = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ');
  const ub7 = [
    'doppler secrets set APP_PASSWORD --project upwork-blaster --config dev',
    'openssl rand -base64 48 | doppler secrets set APP_SESSION_SECRET --project upwork-blaster --config dev --silent',
  ];
  assert.equal(mjs.dopplerWriteProblems, shared.dopplerWriteProblems, 'one rule, not a copy');
  for (const line of ub7) {
    const text = `@@ASKED\nx\n@@CONTEXT\n${sixty}\n@@NEEDED\nRun this on the Mini:\n${line}\nYour move: Reply — "done"`;
    assert.throws(() => mjs.buildCard(text), /doppler secrets set[\s\S]*DOCTRINE 4\.1[\s\S]*Nothing was posted/, line);
  }
  const asked = `@@ASKED\nI ran ${ub7.join(' and then ')}\n@@CONTEXT\n${sixty}\n@@NEEDED\nOpen the Doppler dashboard and add the key.\nYour move: Reply — "done"`;
  assert.doesNotThrow(() => mjs.buildCard(asked));
});

test('findBranchLinks flags branch links and passes main and commit links (SP-178)', () => {
  const gh = 'https://github.com/mentor24-maker/spirality';
  assert.deepEqual(findBranchLinks(`Read ${gh}/blob/setup-review/docs/onboarding/SETUP_REVIEW.md now`),
    [`${gh}/blob/setup-review/docs/onboarding/SETUP_REVIEW.md`]);
  assert.deepEqual(findBranchLinks(`See [the folder](${gh}/tree/some-branch/docs).`), [`${gh}/tree/some-branch/docs`]);
  assert.deepEqual(findBranchLinks(`${gh}/tree/some-branch`), [`${gh}/tree/some-branch`]);
  assert.deepEqual(findBranchLinks(`${gh}/blob/main/README.md`), []);
  assert.deepEqual(findBranchLinks(`${gh}/blob/a78628c/docs/x.md`), []);
  assert.deepEqual(findBranchLinks(`${gh}/blob/a78628c07fef41862bbfe69c77f4e10f2a64e107/docs/onboarding/SETUP_REVIEW.md`), []);
  assert.deepEqual(findBranchLinks(`${gh}/pull/83/files and ${gh}/pull/83`), []);
  // Six hex characters is too short to be a commit id; it reads as a branch name.
  assert.equal(findBranchLinks(`${gh}/blob/abc123/x.md`).length, 1);
  // Inside a fence it is quoted text, not a link offered to Dane.
  assert.deepEqual(findBranchLinks(`his words:\n\`\`\`\n${gh}/blob/setup-review/x.md\n\`\`\`\n`), []);
  const two = findBranchLinks(`${gh}/blob/a/x.md\nand ${gh}/blob/main/y.md and ${gh}/tree/b/z`);
  assert.deepEqual(two, [`${gh}/blob/a/x.md`, `${gh}/tree/b/z`]);
  const msg = branchLinkRefusal(two, 'Nothing was posted.');
  assert.match(msg, /Nothing was posted\./);
  assert.ok(msg.includes(`  ${gh}/blob/a/x.md`) && msg.includes('git rev-parse HEAD') && msg.includes('/files'), msg);
});

// DOCTRINE 6.5: SQL handed to Dane goes in the run block, one per file (SP-381).
const ROW = '#'.repeat(58);
const C = '0123456789abcdef0123456789abcdef01234567';
const block = (ref, file) => `${SQL_BLOCK_HEAD}\n\nhttps://github.com/o/r/blob/${ref}/${file}\n\n${ROW}`;
const handoff = (body) => `Run this file in the SQL editor, then reply here.\n\nIt adds two fields; it changes nothing that exists.\n\n\n${body}\n\n\nYour move: Reply "ran it".`;

test('a correct run block, by commit or by main, passes (SP-381)', () => {
  for (const ref of [C, C.slice(0, 7), 'main']) {
    const text = handoff(block(ref, 'docs/SQL/0042_add_field.sql'));
    assert.deepEqual(findSqlFiles(text), ['docs/SQL/0042_add_field.sql']);
    assert.deepEqual(sqlBlockFiles(text), ['docs/SQL/0042_add_field.sql']);
    assert.deepEqual(sqlFilesWithoutBlock(text), []);
  }
  const two = handoff(`${block(C, 'docs/SQL/a.sql')}\n\n\n${block(C, 'docs/SQL/b.sql')}`);
  assert.deepEqual(sqlFilesWithoutBlock(two), []);
});

test('a bare path, a bold numbered path, a fenced block and a branch link are refused (SP-381)', () => {
  assert.deepEqual(sqlFilesWithoutBlock(handoff('Run docs/SQL/x.sql in the editor.')), ['docs/SQL/x.sql']);
  assert.deepEqual(sqlFilesWithoutBlock(handoff('**1. docs/SQL/a.sql**\n**2. `docs/SQL/b.sql`**')), ['docs/SQL/a.sql', 'docs/SQL/b.sql']);
  const fenced = handoff(`\`\`\`\n${block(C, 'docs/SQL/x.sql')}\n\`\`\`\nThe file is docs/SQL/x.sql.`);
  assert.deepEqual(sqlBlockFiles(fenced), [], 'a fenced block is dead text, so it covers nothing');
  assert.deepEqual(sqlFilesWithoutBlock(fenced), ['docs/SQL/x.sql']);
  const branch = handoff(block('sql-handoff-check', 'docs/SQL/x.sql'));
  assert.deepEqual(sqlBlockFiles(branch), []);
  assert.deepEqual(sqlFilesWithoutBlock(branch), ['docs/SQL/x.sql']);
  const bareLink = handoff(`https://github.com/o/r/blob/${C}/docs/SQL/x.sql`);
  assert.deepEqual(sqlFilesWithoutBlock(bareLink), ['docs/SQL/x.sql'], 'a link with no block round it is not the handoff');
});

test('two files with one block leave the other refused; a block missing a line covers nothing (SP-381)', () => {
  const text = handoff(`${block(C, 'docs/SQL/a.sql')}\n\nThen also docs/SQL/b.sql.`);
  assert.deepEqual(findSqlFiles(text), ['docs/SQL/a.sql', 'docs/SQL/b.sql']);
  assert.deepEqual(sqlFilesWithoutBlock(text), ['docs/SQL/b.sql']);
  const squashed = `${SQL_BLOCK_HEAD}\nhttps://github.com/o/r/blob/${C}/docs/SQL/a.sql\n${ROW}`;
  assert.deepEqual(sqlFilesWithoutBlock(squashed), ['docs/SQL/a.sql']);
  const shortRow = `${SQL_BLOCK_HEAD}\n\nhttps://github.com/o/r/blob/${C}/docs/SQL/a.sql\n\n######`;
  assert.deepEqual(sqlFilesWithoutBlock(shortRow), ['docs/SQL/a.sql'], 'six # is a heading, not the row');
  assert.deepEqual(sqlFilesWithoutBlock(`${block(C, 'docs/SQL/a.sql')}\nSee a.sql above.`), [], 'a bare name is covered by its block');
});

test('a card naming no .sql file, or one only inside a fence, is untouched (SP-381)', () => {
  assert.deepEqual(findSqlFiles(good), []);
  assert.deepEqual(sqlFilesWithoutBlock('Nothing about SQL here; a `.sql` file is mentioned only by kind.'), []);
  assert.deepEqual(sqlFilesWithoutBlock('The review read:\n```\nsee docs/SQL/x.sql\n```\nnothing else.'), []);
  assert.deepEqual(sqlFilesWithoutBlock(`See https://github.com/o/r/pull/12/files for the change.`), []);
});

test('the refusal names each file and prints its block ready to paste (SP-381)', () => {
  const ready = sqlBlockFor('docs/SQL/x.sql', 'owner/repo');
  assert.equal(ready, `${SQL_BLOCK_HEAD}\n\nhttps://github.com/owner/repo/blob/<commit>/docs/SQL/x.sql\n\n${ROW}`);
  assert.ok(sqlBlockFor('docs/SQL/x.sql').includes('github.com/<owner>/<repo>/blob/<commit>/'));
  const msg = sqlHandoffRefusal(['docs/SQL/x.sql', 'docs/SQL/y.sql'], 'Nothing was posted.', 'owner/repo');
  assert.match(msg, /DOCTRINE 6\.5/);
  assert.match(msg, /Nothing was posted\./);
  assert.match(msg, /no block for: docs\/SQL\/x\.sql/);
  assert.match(msg, /no block for: docs\/SQL\/y\.sql/);
  assert.ok(msg.includes(`\n\n\n${ready}\n\n`), 'the block sits with two blank lines round it');
  // The ready-made block, once <commit> is filled in, passes the check it came from.
  const filled = handoff(sqlBlockFor('docs/SQL/x.sql', 'owner/repo').replace('<commit>', C));
  assert.deepEqual(sqlFilesWithoutBlock(filled), []);
});

test('MERGE CHOICE: buildCard refuses a "Merge choice:" line outside @@NEEDED', () => {
  const inContext = `@@ASKED\nfix it\n@@CONTEXT\n${sixty}\nMerge choice: B\n@@NEEDED\nA. Merge as is.\nB. Keep looking.\nMerge choice: A\nYour move: Reply — A or B.`;
  assert.throws(() => buildCard(inContext), /Merge choice:" line is in @@CONTEXT/);
  const noOption = `@@ASKED\nfix it\n@@CONTEXT\n${sixty}\nMerge choice: A\n@@NEEDED\nA. Rename it.\nB. Keep it.\nYour move: Reply — A or B.`;
  assert.throws(() => buildCard(noOption), /Merge choice:" line is in @@CONTEXT/);
});

test('databaseFiles: added or changed .sql only, inside sqlPaths when set (SP-534)', () => {
  const files = [
    { filename: 'db/a.sql', status: 'added', changes: 3 },
    { filename: 'other/b.sql', status: 'modified', changes: 1 },
    { filename: 'db/gone.sql', status: 'removed', changes: 4 },
    { filename: 'db/moved.sql', status: 'renamed', changes: 0 },
    { filename: 'db-old/c.sql', status: 'added', changes: 1 },
    { filename: 'db/readme.md', status: 'added', changes: 1 },
  ];
  const names = (paths) => databaseFiles(files, paths).map((f) => f.filename);
  assert.deepEqual(names([]), ['db/a.sql', 'other/b.sql', 'db-old/c.sql']);
  assert.deepEqual(names(['./db/']), ['db/a.sql']);
});

test('sqlHeaderSentence reads FEATURE and RUN AFTER, and never names a second .sql file (SP-534)', () => {
  const sentence = sqlHeaderSentence('-- RUN AFTER db/first.sql — columns on it\n-- FEATURE: reminders never send until this runs.\ncreate table x();');
  assert.equal(sentence, 'Reminders never send until this runs; run after first.');
  assert.equal(sqlHeaderSentence('create table x();'), 'No description in the file.');
});

test('sqlFilesMissingFromNeeded: a block counts unless it opens @@NEEDED; a spaced name matches its link (SP-534)', () => {
  const block = sqlBlockFor('db/my file.sql', 'o/r', 'abcdef1');
  assert.deepEqual(sqlFilesMissingFromNeeded(['db/my file.sql'], `Run this before you test.\n\n\n${block}`), []);
  assert.deepEqual(sqlFilesMissingFromNeeded(['db/my file.sql'], block), ['db/my file.sql']);
  const text = launchSqlRefusal([{ path: 'db/a.sql', commit: 'abcdef1', sentence: 'Adds a.' }], 'Nothing was posted.', 'o/r');
  assert.match(text, /Run this before you test\./);
  assert.deepEqual(sqlBlockFiles(text), ['db/a.sql']);
});

const REASONS = '\nReason for Recommendation: it is the cheaper of the two.\n\nTrade-offs: A is free, B is always up.\n';
const optionCard = (opts, reasons = REASONS) => ({ asked: 'x', context: Array(60).fill('word').join(' '), needed: `Pick one.\n${opts}\n${reasons}\nYour move: Reply — A or B.` });

test('choices with a bold headline and a short description pass (SP-588)', () => {
  const opts = 'A) **Keep it on the Mini.** It stays where it runs today; nothing to set up. (Recommended) ④\nB) **Move it to a hosted server.** It costs money each month.';
  assert.deepEqual(validateCard(optionCard(opts)), []);
});

test('a choice with no bold headline is refused, naming the option and the form (SP-588)', () => {
  const p = choiceFormProblems('A) Keep it on the Mini\nB) **Move it.** Costs money.\nYour move: Reply — A or B.');
  assert.equal(p.length, 1);
  assert.match(p[0], /option A has no bold headline/);
  assert.match(p[0], /\*\*Headline under 10 words\.\*\*/);
  assert.ok(validateCard(optionCard('A) Keep it\nB) **Move it.** ok')).length > 0);
});

test('a headline of 10 words or a description of 50 words is refused (SP-588)', () => {
  const ten = Array(10).fill('w').join(' ');
  const fifty = Array(50).fill('w').join(' ');
  assert.match(choiceFormProblems(`A) **${ten}.** ok\nB) **Fine.** ok`)[0], /option A's headline is 10 words/);
  assert.match(choiceFormProblems(`A) **Fine.** ${fifty}\nB) **Fine.** ok`)[0], /option A's description is 50 words/);
  assert.deepEqual(choiceFormProblems(`A) **${Array(9).fill('w').join(' ')}.** ${Array(49).fill('w').join(' ')}\nB) **Fine.** ok`), []);
});

test('numbered choices are checked, inline choices and a card with none are not (SP-588)', () => {
  assert.equal(choiceFormProblems('1. Keep it\n2. **Move it.** ok\nYour move: Reply — 1 or 2.').length, 1);
  assert.deepEqual(choiceFormProblems('Reply A (the Mini) or B (a hosted server).\nYour move: Reply — A or B.'), []);
  assert.deepEqual(choiceFormProblems('1. check this\n2. check that\nYour move: Reply — go.'), []);
  assert.deepEqual(choiceFormProblems('Pick option A or B.\nYour move: Reply — A or B.'), []);
});

test('SP-615: buildCard (the validator ask runs) refuses SP-609\'s card; the corrected card reads Close for relay and page', async () => {
  const sixty = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ');
  const make = (needed) => `@@ASKED\nx\n@@CONTEXT\n${sixty}\n@@NEEDED\n${needed}\nYour move: Close — nothing left to do.`;
  assert.throws(() => buildCard(make(`Close it.\n${'#'.repeat(29)}`)), /line 2 is a row of # marks/);
  const { rendered } = buildCard(make('Close it.'));
  const { postedCardMove } = await import('../../lib/relayLane.js');
  const { cardMove } = await import('../../tracker/web/render-ticket.mjs');
  assert.equal(postedCardMove(rendered), 'Close');
  assert.equal(cardMove(rendered), 'Close');
});

// ── Every Reply card gives him an answer to click (SP-626) ───────────────────

const asks = (needed) => `@@ASKED\nx\n@@CONTEXT\n${sixty}\n@@NEEDED\n${needed}`;

test('buildCard refuses a Reply card the ticket page would draw no button for (SP-626)', async () => {
  const mjs = await import('./operatorCard.mjs');
  for (const move of ['with the domain name.', 'once the key is in Doppler.', '\u2014 your three choices.', 'with your number and letter, for example "ii, a".']) {
    assert.throws(() => mjs.buildCard(asks(`Do it.\nYour move: Reply ${move}`)), /no answer to click/, move);
  }
  for (const move of ['"A" or "B", and whether it now reads Working.', '\u2014 "A" or "B", and "one list" or "two".', '"A" or "B" (and when), so it is done.']) {
    assert.throws(() => mjs.buildCard(asks(`Do it.\nYour move: Reply ${move}`)), /asks two things/, move);
  }
});

test('buildCard takes every form the page draws, an SQL block in the ask included (SP-626)', async () => {
  const mjs = await import('./operatorCard.mjs');
  const sql = `Run this.\n\n\n${mjs.sqlBlockFor('docs/SQL/a.sql', 'o/r', 'main')}\n\n\nYour move: Reply "ran it" once it has run.`;
  for (const needed of [
    'Run it.\nYour move: Reply "restarted" once the command has run.',
    'Look.\nYour move: Reply "set" or "missing" after checking.',
    `Pick.\nA) **Keep it.** Nothing changes. (Recommended) ④\nB) **Move it.** Takes a day.\n${REASONS}\nYour move: Reply A or B.`,
    'Reply "go" to queue it as written.\nYour move: Reply \u2014 "go", or what to change.',
    'It is an open question.\nYour move: Reply in VS Code \u2014 it needs talking through.',
    'It is done.\nYour move: Close \u2014 nothing to merge.',
    sql,
  ]) assert.doesNotThrow(() => mjs.buildCard(asks(needed)), needed);
});

test('buildCard: steps then one quoted word, a word only mentioned, and Ready to launch (SP-626 round 2)', async () => {
  const mjs = await import('./operatorCard.mjs');
  const { answerControl } = await import('../../tracker/web/render-ticket.mjs');
  const steps = 'Do these.\n1) **Make the widget.** In the console.\n2) **Add the site key.** In Doppler.\nYour move: Reply "site key is in" once steps 1 and 2 are done.';
  const body = mjs.renderCard(mjs.parseCard(asks(steps)));
  const control = answerControl({ status: 'needs your input', goPhrase: 'go', comments: [{ body }] });
  assert.equal(control.kind, 'words');
  assert.deepEqual(control.options.map((o) => o.letter), ['site key is in']);
  const only = (move) => answerControl({ status: 'needs your input', goPhrase: 'go', comments: [{ body: mjs.renderCard(mjs.parseCard(asks(`Look.\nYour move: Reply ${move}`))) }] }).options.map((o) => o.letter);
  assert.deepEqual(only('"done" once you see "Connected" or "Active".'), ['done']);
  assert.deepEqual(only('"done", "Saved" will show.'), ['done']);
  assert.deepEqual(only('"set", "missing" or "other".'), ['set', 'missing', 'other']);
  assert.doesNotThrow(() => mjs.buildCard(asks('Look.\nYour move: Reply "done" once it runs and what you see matches.')));
  for (const move of ['"go"', '"restarted"']) assert.throws(() => mjs.buildCard(asks(`Look.\nYour move: Reply ${move} once done.`), 'Ready to launch'), /Ready to launch/, move);
  assert.throws(() => mjs.buildCard(asks('Look.\nYour move: Reply "merge" or "hold".'), 'Ready to launch'));
  assert.throws(() => mjs.buildCard(asks('Look.\nYour move: Reply "merge" or "hold".')), /merge or close word/);
});

test('the card the timeout hand-off writes itself passes the same check (SP-626)', async () => {
  const mjs = await import('./operatorCard.mjs');
  assert.deepEqual(mjs.answerProblems({ asked: 'x', context: sixty, needed: 'Pick one: (A) try again, (B) finish by hand, or (C) narrow it.\nYour move: Reply \u2014 A, B or C.' }), []);
});

test('buildCard: every named answer needs a button, and a chat card draws no Go (SP-626 round 3)', async () => {
  const mjs = await import('./operatorCard.mjs');
  const { answerControl } = await import('../../tracker/web/render-ticket.mjs');
  const opts = 'Pick.\nA) **Keep it.** Nothing changes.\nB) **Move it.** Takes a day.\n';
  for (const move of ['Reply "done" once you see "Connected", or "failed".', 'Reply "go" to queue it as written, or A or B.', 'Reply "added" once the key is in, and tell me the name.']) {
    assert.throws(() => mjs.buildCard(asks(`${opts}Your move: ${move}`)), /./, move);
  }
  assert.doesNotThrow(() => mjs.buildCard(asks('Look.\nYour move: Reply "done" once you see "Connected" and "Active".')));
  const chat = mjs.renderCard(mjs.parseCard(asks('The "go" button is broken.\nYour move: Reply in VS Code — it needs talking through.')));
  assert.equal(answerControl({ status: 'needs your input', goPhrase: 'go', comments: [{ body: chat }] }).kind, 'other');
});

test('buildCard: any quoted phrase with no button is refused, a look-for phrase is not (SP-626 round 4)', async () => {
  const mjs = await import('./operatorCard.mjs');
  const opts = 'Pick.\nA) **Keep it.** Nothing changes.\nB) **Move it.** Takes a day.\n';
  for (const needed of [
    'Do it.\nYour move: Reply "yes" to go and "no" to stop.',
    'Do it.\nYour move: Reply "done" once you see "Connected" on the page, or "failed" if not.',
    `${opts}Your move: Reply A or B, or "neither".`,
  ]) assert.throws(() => mjs.buildCard(asks(needed)), /would get no button|names both|asks two/, needed);
  for (const needed of [
    'Look.\nYour move: Reply "done" once you see "Connected" and "Active".',
    'Look.\nYour move: Reply "done" once the page shows "Connected".',
  ]) assert.doesNotThrow(() => mjs.buildCard(asks(needed)), needed);
});

test('buildCard: a chat card is refused in Ready to launch, where nothing acts on a reply (SP-626 round 4)', async () => {
  const mjs = await import('./operatorCard.mjs');
  const card = mjs.parseCard(asks('Talk.\nYour move: Reply in VS Code \u2014 it needs talking through.'));
  assert.deepEqual(mjs.answerProblems(card, 'needs your input'), []);
  assert.match(mjs.answerProblems(card, 'ready to launch')[0], /Ready to launch/);
});

// ── SP-627: the card's "Check:" line ────────────────────────────────────────
import { checkLineProblems } from './operatorCard.mjs';

const checkCard = (needed, extra = {}) => ({ asked: 'a', context: 'c', needed, evidence: '', ...extra });
const REPLY = 'Your move: Reply "saved" once the keys are in Doppler.';

test('a plain "Check: secret" card is accepted', () => {
  assert.deepEqual(checkLineProblems(checkCard(`Save A.\nCheck: secret A\n${REPLY}`)), []);
});

test('a "Check: project" card is accepted, and refused beside the same things a secret check is', () => {
  assert.deepEqual(checkLineProblems(checkCard('Run the file.\nCheck: project db-file-run\nYour move: Reply "ran it" once it has run.')), []);
  assert.equal(checkLineProblems(checkCard('Check: project db-file-run\nYour move: Merge, it passed.')).length, 1);
  assert.equal(checkLineProblems(checkCard('Check: project db-file-run\nYour move: Reply "ran it".', { evidence: 'x' })).length, 1);
  assert.equal(checkLineProblems(checkCard('Check: project db-file-run --force\nYour move: Reply "ran it".')).length, 1);
});

test('a check is refused beside lettered choices, a merge choice, Merge or Close, two answers, or evidence', () => {
  const choices = 'A) **Keep it.** Stays.\nB) **Drop it.** Goes.';
  assert.equal(checkLineProblems(checkCard(`Pick.\n${choices}\nCheck: secret A\nYour move: Reply A or B.`)).some((p) => p.includes('choices')), true);
  assert.equal(checkLineProblems(checkCard(`Check: secret A\nMerge choice: A\n${REPLY}`)).length >= 1, true);
  assert.equal(checkLineProblems(checkCard('Check: secret A\nYour move: Merge, it passed.')).length, 1);
  assert.equal(checkLineProblems(checkCard('Check: secret A\nYour move: Close, done.')).length, 1);
  assert.equal(checkLineProblems(checkCard('Check: secret A\nYour move: Reply "saved" or "skip".')).length, 1);
  assert.equal(checkLineProblems(checkCard(`Check: secret A\n${REPLY}`, { evidence: 'x' })).length, 1);
});

test('a card linking the Doppler dashboard needs a Check line, or "Check: none" and a reason', () => {
  const link = 'Open https://dashboard.doppler.com/workplace/w/projects/p/configs/dev';
  assert.equal(checkLineProblems(checkCard(`${link}\n${REPLY}`)).length, 1);
  assert.deepEqual(checkLineProblems(checkCard(`${link}\nCheck: none the key is replaced, its name is there already\n${REPLY}`)), []);
  assert.equal(checkLineProblems(checkCard(`${link}\nCheck: none\n${REPLY}`)).length, 1);
  assert.deepEqual(checkLineProblems(checkCard(`${link}\nCheck: secret A\n${REPLY}`)), []);
});

test('validateCard carries the check rules', () => {
  const card = checkCard(`Check: secret A\nYour move: Close, done.`, { context: sixty });
  assert.ok(validateCard(card).some((p) => p.includes('"Check:" line is never allowed')));
});

const recommendation = (card) => validateCard(card).filter((p) => p.includes('without a full recommendation'));

test('a card with choices and no recommendation is refused, naming all three parts (SP-742)', () => {
  // SC-1161's options, as posted 2026-12-24.
  const opts = 'A) **Close it as already built.** Nothing new gets built.\nB) **Keep it for the one case left.** The build covers only that case.';
  const [problem, ...more] = recommendation(optionCard(opts, ''));
  assert.deepEqual(more, []);
  assert.match(problem, /no option carries a strength digit/);
  assert.match(problem, /no "Reason for Recommendation:" paragraph/);
  assert.match(problem, /no "Trade-offs:" paragraph/);
  // The form the refusal prints is itself a card that passes.
  const form = problem.split('\n').slice(1).map((l) => l.trim()).join('\n');
  assert.deepEqual(validateCard({ ...optionCard(''), needed: form }), []);
});

test('each missing part is refused alone, and so are two recommendations (SP-742)', () => {
  const good = 'A) **Close it.** Done. (Recommended) ⑤\nB) **Keep it.** More.';
  assert.deepEqual(recommendation(optionCard(good)), []);
  assert.match(recommendation(optionCard(good, '\nReason for Recommendation: because.\n'))[0], /recommendation: there is no "Trade-offs:" paragraph/);
  assert.match(recommendation(optionCard(good, '\nTrade-offs: some.\n'))[0], /recommendation: there is no "Reason for Recommendation:" paragraph/);
  assert.match(recommendation(optionCard('A) **Close it.** Done. ⑤\nB) **Keep it.** More. ②'))[0], /options A and B each carry/);
});

test('a card with no choices needs no recommendation (SP-742)', () => {
  const context = Array(60).fill('word').join(' ');
  for (const needed of ['Reply "go" to queue it.\nYour move: Reply — "go", or what to change.', 'Merge it.\nYour move: Merge — PR #1.',
    'Restart it.\nYour move: Reply "restarted" once it has run.', 'Talk it over.\nYour move: Reply in VS Code — it needs a conversation.']) {
    assert.deepEqual(validateCard({ asked: 'x', context, needed }), [], needed);
  }
});

test('sqlBlocks gives each correct block\'s file, link, repository and commit, and sqlBlockFiles is its paths (SP-824)', () => {
  const text = handoff(`${block(C, 'docs/SQL/a.sql')}\n\n\n${block('main', 'docs/SQL/b.sql')}`);
  assert.deepEqual(sqlBlocks(text).map((b) => [b.file, b.repo, b.ref, b.link]), [
    ['docs/SQL/a.sql', 'o/r', C, `https://github.com/o/r/blob/${C}/docs/SQL/a.sql`],
    ['docs/SQL/b.sql', 'o/r', 'main', 'https://github.com/o/r/blob/main/docs/SQL/b.sql'],
  ]);
  assert.deepEqual(sqlBlockFiles(text), ['docs/SQL/a.sql', 'docs/SQL/b.sql']);
});
