import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkProductionSql, describeAnswer, migrationVersion, listMigrationFiles, managementQuery } from './productionSql.mjs';

const SETTINGS = { history: 'supabase-migrations', dopplerProject: 'p', dopplerConfig: 'prd', tokenKey: 'TOKEN_NAME', refKey: 'REF_NAME' };
const FAKE_TOKEN = 'sbp_fake_token_value_123';
const FAKE_REF = 'fakeprojectref456';
const FILES = ['20261219000000_a.sql', '20261221000000_c.sql', '20261220000000_b.sql', 'README.md'];
const project = (over = {}) => ({ root: '/r', sqlPaths: ['db/migrations'], productionSql: SETTINGS, ...over });
const deps = (over = {}) => ({
  readDir: () => FILES,
  getSecret: async (name) => (name === 'TOKEN_NAME' ? FAKE_TOKEN : FAKE_REF),
  query: async () => [{ version: '20261219000000' }, { version: '20261220000000' }, { version: '20261221000000' }],
  ...over,
});

test('migrationVersion: the leading digits of a .sql name, else null', () => {
  assert.equal(migrationVersion('20261219000000_a.sql'), '20261219000000');
  assert.equal(migrationVersion('README.md'), null);
  assert.equal(migrationVersion('notes.sql'), null);
});

test('listMigrationFiles: migrations only, oldest first, with their folder', () => {
  assert.deepEqual(listMigrationFiles('/r', ['db/migrations/'], { readDir: () => FILES }).map((f) => f.path),
    ['db/migrations/20261219000000_a.sql', 'db/migrations/20261220000000_b.sql', 'db/migrations/20261221000000_c.sql']);
});

test('ok: every file is in the history', async () => {
  assert.deepEqual(await checkProductionSql(project(), deps()), { state: 'ok', checked: 3 });
});

test('missing: names each file not in the history, oldest first', async () => {
  const a = await checkProductionSql(project(), deps({ query: async () => [{ version: '20261220000000' }] }));
  assert.deepEqual(a, { state: 'missing', files: ['db/migrations/20261219000000_a.sql', 'db/migrations/20261221000000_c.sql'] });
  assert.match(describeAnswer(a), /missing: 2 .*\n  db\/migrations\/20261219000000_a\.sql/);
});

test('cannot tell: a key that cannot be fetched', async () => {
  const a = await checkProductionSql(project(), deps({ getSecret: async () => { throw new Error('doppler is not signed in'); } }));
  assert.equal(a.state, 'cannot-tell');
  assert.match(a.reason, /TOKEN_NAME.*not signed in/);
});

test('cannot tell: a connection that fails', async () => {
  const a = await checkProductionSql(project(), deps({ query: async () => { throw new Error(`connect failed for ${FAKE_TOKEN}`); } }));
  assert.equal(a.state, 'cannot-tell');
  assert.match(a.reason, /connect failed/);
});

test('cannot tell: a history that cannot be read (an error body, no table)', async () => {
  for (const rows of [{ message: 'relation does not exist' }, null, [{ nope: 1 }], 'x']) {
    const a = await checkProductionSql(project(), deps({ query: async () => rows }));
    assert.equal(a.state, 'cannot-tell');
  }
});

test('cannot tell: an empty key, and files that cannot be listed', async () => {
  assert.equal((await checkProductionSql(project(), deps({ getSecret: async () => '' }))).state, 'cannot-tell');
  assert.equal((await checkProductionSql(project(), deps({ readDir: () => { throw new Error('ENOENT'); } }))).state, 'cannot-tell');
});

test('cannot tell: a database folder with no reader settings, never ok', async () => {
  const a = await checkProductionSql(project({ productionSql: null }), deps());
  assert.equal(a.state, 'cannot-tell');
  assert.match(a.reason, /no reader settings/);
});

test('none: no database folder named', async () => {
  const a = await checkProductionSql(project({ sqlPaths: [], productionSql: null }), deps());
  assert.equal(a.state, 'none');
  assert.match(describeAnswer(a), /nothing to check/);
});

test('an empty history makes every file missing', async () => {
  assert.equal((await checkProductionSql(project(), deps({ query: async () => [] }))).files.length, 3);
});

test('the secret values never appear in any answer, description or error', async () => {
  const seen = [];
  const fail = async () => { throw new Error(`HTTP 401 for token ${FAKE_TOKEN} on ${FAKE_REF}`); };
  seen.push(await checkProductionSql(project(), deps({ query: fail })));
  seen.push(await checkProductionSql(project(), deps()));
  seen.push(await checkProductionSql(project(), deps({ query: async () => [] })));
  seen.push(await checkProductionSql(project(), deps({ query: async () => ({ echo: FAKE_TOKEN }) })));
  for (const a of seen) {
    const text = JSON.stringify(a) + describeAnswer(a);
    assert.ok(!text.includes(FAKE_TOKEN) && !text.includes(FAKE_REF), text);
  }
});

test('managementQuery: asks the web interface, and a refusal is an error naming no key', async () => {
  let seen;
  const rows = await managementQuery({ token: FAKE_TOKEN, ref: FAKE_REF, fetchImpl: async (url, init) => { seen = { url, init }; return { ok: true, json: async () => [{ version: '1' }] }; } });
  assert.deepEqual(rows, [{ version: '1' }]);
  assert.match(seen.url, /\/v1\/projects\/fakeprojectref456\/database\/query$/);
  assert.equal(seen.init.method, 'POST');
  await assert.rejects(managementQuery({ token: FAKE_TOKEN, ref: FAKE_REF, fetchImpl: async () => ({ ok: false, status: 401 }) }), (e) => !e.message.includes(FAKE_TOKEN) && /401/.test(e.message));
});

test('the module writes no project name, id or path (rule 2)', () => {
  const src = readFileSync(new URL('./productionSql.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /reel|starcaster|wavecenter|spirality\/|StarCaster|docs\/SQL|supabase\/migrations/i);
});
