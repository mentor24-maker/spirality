'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const unapplied = require('./unappliedSql.js');

const live = (...pairs) => pairs.map((p) => {
  const [table, column] = p.split('.');
  return { table, column };
});

test('create table and add column are what a file declares; constraints are not columns', () => {
  const parsed = unapplied.parseSql(`
    -- create table not_this (id int);
    create table if not exists public.team_invitations (id uuid primary key, email text);
    alter table public.segments add column if not exists segment_type text not null default 'manual';
    alter table if exists public.builder_polls
      add column if not exists external_id text,
      add column personality_system text,
      add constraint builder_polls_ext unique (external_id);
    alter table public.x add primary key (id);
    create or replace function f() returns trigger as $$ begin create table nope (id int); end $$ language plpgsql;
    create table auth.not_public (id int);
  `);
  assert.deepEqual(parsed.tables, ['team_invitations']);
  assert.deepEqual(parsed.columns, [
    { table: 'segments', column: 'segment_type' },
    { table: 'builder_polls', column: 'external_id' },
    { table: 'builder_polls', column: 'personality_system' },
  ]);
});

test('a table renamed in a later file is looked for under its new name (the develop_* → builder_* rename)', () => {
  const { expected } = unapplied.expectedObjects([
    { file: 'a.sql', sql: 'create table public.develop_forms (id int); alter table develop_forms add column title text;' },
    { file: 'b.sql', sql: 'alter table if exists public.develop_forms rename to builder_forms;' },
  ]);
  assert.deepEqual(expected.map(unapplied.describeMissing), ['builder_forms (table)', 'builder_forms.title']);
});

test('a column renamed in a later file is looked for under its new name (messaging_tweets.category → topic)', () => {
  const { expected } = unapplied.expectedObjects([
    { file: 'a.sql', sql: 'alter table public.messaging_tweets add column if not exists category text;' },
    { file: 'b.sql', sql: 'alter table if exists public.messaging_tweets rename column category to topic;' },
  ]);
  assert.deepEqual(expected.map(unapplied.describeMissing), ['messaging_tweets.topic']);
});

test('a table or column a later file drops is not looked for, and is counted as skipped', () => {
  const { expected, superseded } = unapplied.expectedObjects([
    { file: 'a.sql', sql: 'create table old_thing (id int); alter table t add column gone text;' },
    { file: 'b.sql', sql: 'drop table if exists public.old_thing; alter table t drop column if exists gone;' },
  ]);
  assert.deepEqual(expected, []);
  assert.equal(superseded, 2);
});

test('a merged file production lacks is UNAPPLIED and names the file and the object (the 2026-10-28 outreach incident)', () => {
  const { expected } = unapplied.expectedObjects([
    { file: 'browser_view_sessions_setup.sql', sql: 'create table if not exists public.browser_view_sessions (id uuid);' },
    { file: 'segments.sql', sql: 'alter table segments add column segment_type text;' },
  ]);
  const judged = unapplied.judge({ expected, live: live('segments.id', 'segments.segment_type'), explained: {} });
  assert.equal(judged.verdict, unapplied.VERDICT.UNAPPLIED);
  assert.deepEqual(judged.files.map((f) => f.file), ['browser_view_sessions_setup.sql']);
  assert.deepEqual(judged.files[0].missing.map(unapplied.describeMissing), ['browser_view_sessions (table)']);
});

test('everything present is OK', () => {
  const { expected } = unapplied.expectedObjects([
    { file: 'segments.sql', sql: 'alter table segments add column segment_type text;' },
  ]);
  const judged = unapplied.judge({ expected, live: live('segments.segment_type'), explained: {} });
  assert.equal(judged.verdict, unapplied.VERDICT.OK);
  assert.equal(unapplied.EXIT[judged.verdict], 0);
});

test('an explained file stops counting but is still reported, with its reason', () => {
  const { expected } = unapplied.expectedObjects([
    { file: 'retired.sql', sql: 'create table retired_thing (id int);' },
  ]);
  const judged = unapplied.judge({ expected, live: live('other.id'), explained: { 'retired.sql': 'reader removed in #1' } });
  assert.equal(judged.verdict, unapplied.VERDICT.OK);
  assert.equal(judged.excused.length, 1);
  assert.equal(judged.excused[0].reason, 'reader removed in #1');
});

test('no reading, or a reading with no tables at all, is CANNOT TELL — never OK', () => {
  const expected = [{ file: 'a.sql', kind: 'table', table: 'a' }];
  const none = unapplied.judge({ expected, live: null, error: 'docker is not running' });
  assert.equal(none.verdict, unapplied.VERDICT.CANNOT_TELL);
  assert.match(none.reason, /docker is not running/);
  assert.equal(unapplied.EXIT[none.verdict], 2);
  const empty = unapplied.judge({ expected, live: [] });
  assert.equal(empty.verdict, unapplied.VERDICT.CANNOT_TELL);
});


const CREATORS = `-- youtube_creators_setup.sql
-- Outreach wizard 15/19: a list of YouTube creators.
--
-- FEATURE: the YouTube Creators screen shows no creators and Approve does
-- nothing.
create table if not exists youtube_creators (id uuid primary key, project_id text);`;
const CONVERSATIONS = `-- youtube_conversations_setup.sql
-- Outreach wizard 16/19: the comments worth replying to.
--
create table if not exists youtube_conversations (id uuid primary key,
  creator_id uuid references youtube_creators(id));
alter table youtube_creators add column if not exists last_scanned_at timestamptz;`;
const OLDER = `-- segments_type.sql
alter table segments add column if not exists segment_type text;`;

function waitingReading() {
  const files = [
    { file: 'youtube_creators_setup.sql', sql: CREATORS },
    { file: 'youtube_conversations_setup.sql', sql: CONVERSATIONS },
    { file: 'segments_type.sql', sql: OLDER },
  ];
  const { expected } = unapplied.expectedObjects(files);
  const judged = unapplied.judge({ expected, live: live('segments.id', 'campaigns.id'), explained: {} });
  const added = {
    'youtube_creators_setup.sql': '2026-10-30T10:00:00Z',
    // Merged AFTER the file it depends on, and also the newest of all.
    'youtube_conversations_setup.sql': '2026-10-31T10:00:00Z',
    'segments_type.sql': '2026-10-01T10:00:00Z',
  };
  const waiting = files.map((f) => ({ file: f.file, addedAt: added[f.file], feature: unapplied.featureOf(f.sql, f.file) }));
  return { files, judged, waiting, deps: unapplied.runAfter(files) };
}

test('a FEATURE line is what breaks; without one the first comment is used AND marked as a guess', () => {
  assert.deepEqual(unapplied.featureOf(CREATORS, 'youtube_creators_setup.sql'),
    { text: 'the YouTube Creators screen shows no creators and Approve does nothing.', guessed: false });
  assert.deepEqual(unapplied.featureOf(CONVERSATIONS, 'youtube_conversations_setup.sql'),
    { text: 'Outreach wizard 16/19: the comments worth replying to.', guessed: true });
});

test('a RUN AFTER line written right under FEATURE (the usual header shape) is not read as part of the feature', () => {
  const sql = `-- youtube_conversations_setup.sql
-- FEATURE: the Creators screen is empty
-- RUN AFTER db/youtube_creators_setup.sql
create table if not exists youtube_conversations (id uuid primary key);`;
  assert.deepEqual(unapplied.featureOf(sql, 'youtube_conversations_setup.sql'),
    { text: 'the Creators screen is empty', guessed: false });
  assert.deepEqual(unapplied.statedRunAfter(sql), ['youtube_creators_setup.sql']);
  // Without a FEATURE line, the guess stops at RUN AFTER too.
  const guessed = `-- a_setup.sql\n-- Adds the a table.\n-- RUN AFTER db/b_setup.sql\nselect 1;`;
  assert.deepEqual(unapplied.featureOf(guessed, 'a_setup.sql'), { text: 'Adds the a table.', guessed: true });
});

test('a file that references or alters a table another waiting file creates runs after it', () => {
  const { deps } = waitingReading();
  assert.deepEqual(deps['youtube_conversations_setup.sql'], ['youtube_creators_setup.sql']);
  assert.deepEqual(deps['youtube_creators_setup.sql'], []);
  assert.deepEqual(unapplied.statedRunAfter('-- RUN AFTER db/a_setup.sql — columns on its table.\nselect 1;'), ['a_setup.sql']);
});


test('runOrder: newest merge first, but never before a file it runs after', () => {
  const { waiting, deps } = waitingReading();
  assert.deepEqual(unapplied.runOrder(waiting, deps).map((w) => w.file),
    ['youtube_creators_setup.sql', 'youtube_conversations_setup.sql', 'segments_type.sql']);
});

test('nothing project-specific is written in the module', () => {
  const source = require('node:fs').readFileSync(require.resolve('./unappliedSql.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(source, /starcaster/i);
  assert.doesNotMatch(source, /docs\/SQL|EXPLAINED/);
});
