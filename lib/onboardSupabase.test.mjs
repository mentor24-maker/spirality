import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SupabaseError, chooseKeys, createSupabase, databaseCost, findOrganization, findProject, inOrganization, isFailed, isRunning, makePassword, projectRef, projectUrl, readKeys, scrub,
} from './onboardSupabase.mjs';

const ALPHIRE = { id: 'org-1', slug: 'alphire', name: 'Alphire' };
const SIDE = { id: 'org-2', slug: 'side', name: 'Side Projects' };
const answers = { supabaseProjectName: 'spiral', supabaseFreeLimit: 2, supabaseMonthlyCost: null };
const cost = (over = {}) => databaseCost({ answers, org: ALPHIRE, orgs: [ALPHIRE, SIDE], projects: [], plans: { alphire: 'free', side: 'free' }, ...over });

test('scrub takes every secret out of a text, and ignores the empty and the short', () => {
  assert.equal(scrub('token abc12345 and abc12345 again', ['abc12345']), 'token [hidden] and [hidden] again');
  assert.equal(scrub('keeps ab', ['ab', '', null, undefined]), 'keeps ab');
  assert.equal(scrub(null), '');
});

test('makePassword is 64 hex characters, from the random source it is given', () => {
  assert.match(makePassword(), /^[0-9a-f]{64}$/);
  assert.equal(makePassword(() => Buffer.alloc(32, 1)), '01'.repeat(32));
  assert.notEqual(makePassword(), makePassword());
});

test('findOrganization matches slug, id or name, any case; nothing for a blank or unknown one', () => {
  for (const wanted of ['alphire', 'ORG-1', ' Alphire ']) assert.equal(findOrganization([SIDE, ALPHIRE], wanted), ALPHIRE, wanted);
  assert.equal(findOrganization([ALPHIRE], 'nowhere'), null);
  assert.equal(findOrganization([ALPHIRE], ''), null);
  assert.equal(findOrganization([ALPHIRE], null), null);
});

test('a project belongs to an organization by slug or by id; a paused one is not running', () => {
  assert.equal(inOrganization({ organization_slug: 'alphire' }, ALPHIRE), true);
  assert.equal(inOrganization({ organization_id: 'org-1' }, ALPHIRE), true);
  assert.equal(inOrganization({ organization_id: 'alphire' }, ALPHIRE), true);
  assert.equal(inOrganization({ organization_slug: 'side' }, ALPHIRE), false);
  assert.equal(inOrganization({}, ALPHIRE), false);
  assert.equal(isRunning({ status: 'ACTIVE_HEALTHY' }), true);
  assert.equal(isRunning({ status: 'COMING_UP' }), true);
  for (const status of ['INACTIVE', 'paused', 'PAUSING', 'REMOVED', 'GOING_DOWN']) assert.equal(isRunning({ status }), false, status);
  assert.equal(findProject([{ name: 'Spiral', organization_slug: 'alphire' }], ALPHIRE, 'spiral')?.name, 'Spiral');
  assert.equal(findProject([{ name: 'Spiral', organization_slug: 'side' }], ALPHIRE, 'spiral'), null);
});

test('the cost: a free slot is free; the limit counts every running project in a free organization, across organizations', () => {
  assert.match(cost().why, /0 of 2 free projects in use/);
  const one = [{ id: 'p', name: 'a', organization_slug: 'side', status: 'ACTIVE_HEALTHY' }];
  assert.match(cost({ projects: one }).why, /1 of 2 free projects in use/);
  const two = [...one, { id: 'q', name: 'b', organization_id: 'org-1', status: 'COMING_UP' }];
  assert.deepEqual(Object.keys(cost({ projects: two })), ['unknown', 'why']);
  assert.match(cost({ projects: two }).why, /no free slot: 2 of 2 free projects are running/);
  assert.equal(cost({ projects: [{ ...two[0], status: 'INACTIVE' }, two[1]] }).free, true, 'a paused project frees its slot');
});

test('the cost: a project of that name already there is free whatever the plan; an unreadable plan is unknown, never free', () => {
  const there = [{ id: 'p', name: 'Spiral', organization_slug: 'alphire', status: 'ACTIVE_HEALTHY' }];
  assert.match(cost({ projects: there, plans: { alphire: 'pro' } }).why, /^already there: Supabase has a project named spiral in Alphire/);
  const unread = cost({ plans: { alphire: null } });
  assert.equal(unread.unknown, true);
  assert.match(unread.why, /did not say which plan/);
});

test('the cost: a paid plan or no free slot is a charge priced from the answers only; with no price it is unknown', () => {
  const pro = { alphire: 'pro', side: 'free' };
  assert.equal(cost({ plans: pro }).unknown, true);
  assert.match(cost({ plans: pro }).why, /on the pro plan.*supabaseMonthlyCost/);
  const priced = databaseCost({ answers: { ...answers, supabaseMonthlyCost: 10 }, org: ALPHIRE, orgs: [ALPHIRE, SIDE], projects: [], plans: pro });
  assert.deepEqual({ amount: priced.amount, per: priced.per, chargedBy: priced.chargedBy }, { amount: 10, per: 'month', chargedBy: 'Supabase' });
});

test('readKeys finds the publishable and secret keys by type and the legacy pair by name, null for a missing or empty one', () => {
  const list = [{ name: 'default', type: 'publishable', api_key: 'sb_publishable_x' }, { name: 'default', type: 'secret', api_key: 'sb_secret_y' }, { name: 'anon', type: 'legacy', api_key: 'a' }, { name: 'service_role', type: 'legacy', api_key: 's' }, { name: 'other', api_key: 'o' }];
  assert.deepEqual(readKeys(list), { publishable: 'sb_publishable_x', secret: 'sb_secret_y', anon: 'a', service: 's' });
  assert.deepEqual(readKeys([{ name: 'anon', api_key: ' ' }, { type: 'secret', api_key: '' }]), { publishable: null, secret: null, anon: null, service: null });
  assert.equal(chooseKeys(readKeys(list)).kind, 'new');
  assert.equal(chooseKeys(readKeys(list.slice(2))).kind, 'legacy');
  assert.equal(chooseKeys(readKeys([list[0], list[2]])), null, 'half of each pair is not a pair');
  assert.equal(projectUrl('abc'), 'https://abc.supabase.co');
  assert.equal(projectRef({ ref: 'r', id: 'i' }), 'r');
  assert.equal(projectRef({ id: 'i' }), 'i');
});

test('the cost is unknown when any organization plan cannot be read', () => {
  assert.equal(cost({ plans: { alphire: 'free' } }).unknown, true);
});

const reply = (status, body) => ({ status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('the client sends the token and the body, parses the answer and reads a list as a list', async () => {
  const seen = [];
  const supa = createSupabase({ token: 'TOKEN-12345', fetch: async (url, init) => { seen.push({ url, init }); return reply(200, url.endsWith('/v1/projects') ? [{ id: 'p' }] : { plan: 'free' }); } });
  assert.deepEqual(await supa.projects(), [{ id: 'p' }]);
  assert.deepEqual(await supa.organization('a b'), { plan: 'free' });
  assert.equal(seen[1].url, 'https://api.supabase.com/v1/organizations/a%20b');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer TOKEN-12345');
  await supa.createProject({ name: 'x' });
  assert.equal(seen[2].init.method, 'POST');
  assert.equal(seen[2].init.body, '{"name":"x"}');
});

test('the client names a failed call and never carries the token or a hidden value in the message', async () => {
  const refuse = createSupabase({ token: 'TOKEN-12345', hide: ['HIDDEN-VALUE'], fetch: async () => reply(403, { message: 'no for TOKEN-12345 and HIDDEN-VALUE' }) });
  await assert.rejects(refuse.projects(), (err) => err instanceof SupabaseError && err.message === 'GET /v1/projects answered 403: no for [hidden] and [hidden]');
  const plain = createSupabase({ token: 'TOKEN-12345', fetch: async () => reply(502, 'Bad Gateway') });
  await assert.rejects(plain.projects(), /answered 502: Bad Gateway/);
  const down = createSupabase({ token: 'TOKEN-12345', fetch: async () => { throw new Error('connect failed for TOKEN-12345'); } });
  await assert.rejects(down.projects(), (err) => err.message === 'GET /v1/projects did not answer: connect failed for [hidden]');
  const notList = createSupabase({ token: 'TOKEN-12345', fetch: async () => reply(200, { not: 'a list' }) });
  await assert.rejects(notList.organizations(), /did not answer with a list/);
});

test('the cost: a price of 0 in the answers is never free, so a paid plan with that price is unknown', () => {
  const zero = databaseCost({ answers: { ...answers, supabaseMonthlyCost: 0 }, org: ALPHIRE, orgs: [ALPHIRE, SIDE], projects: [], plans: { alphire: 'pro', side: 'free' } });
  assert.equal(zero.unknown, true);
  assert.equal(zero.amount, undefined);
  assert.match(zero.why, /price above 0/);
});

test('the cost: a paid organization does not need the other plans read; a plan that failed to read gives Supabase\'s reason', () => {
  const priced = { ...answers, supabaseMonthlyCost: 10 };
  const paid = databaseCost({ answers: priced, org: ALPHIRE, orgs: [ALPHIRE, SIDE], projects: [], plans: { alphire: 'pro', side: null } });
  assert.equal(paid.amount, 10);
  const blind = databaseCost({ answers, org: ALPHIRE, orgs: [ALPHIRE, SIDE], projects: [], plans: { alphire: 'free', side: null }, planWhy: { side: 'GET /v1/organizations/side answered 403: no permission' } });
  assert.equal(blind.unknown, true);
  assert.match(blind.why, /answered 403: no permission/);
});

test('findProject leaves out a removed project; isFailed names a failed start', () => {
  const gone = [{ id: 'p', name: 'Spiral', organization_slug: 'alphire', status: 'REMOVED' }];
  assert.equal(findProject(gone, ALPHIRE, 'spiral'), null);
  assert.equal(isFailed({ status: 'INIT_FAILED' }), true);
  assert.equal(isFailed({ status: 'COMING_UP' }), false);
});

test('the client cuts an error text only after the secrets are out, so a secret across the cut leaves no part behind', async () => {
  const secret = 'S3CRET-'.padEnd(64, 'x');
  const supa = createSupabase({ token: 'TOKEN-12345', hide: [secret], fetch: async () => reply(502, `${'.'.repeat(170)}${secret}${'.'.repeat(50)}`) });
  await assert.rejects(supa.projects(), (err) => !err.message.includes('S3CRET') && err.message.includes('[hidden]'));
});

test('a reply whose body never arrives is a SupabaseError, not an unexpected one', async () => {
  const supa = createSupabase({ token: 'TOKEN-12345', fetch: async () => ({ status: 201, text: async () => { throw new Error('socket hang up'); } }) });
  await assert.rejects(supa.projects(), (err) => err instanceof SupabaseError && /did not arrive.*rerun finds the project/.test(err.message));
});
