import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VercelError, createVercel, domainCost, domainRecords, findProjects, findTeam, hideAll, hobbyRefuses, hostingCost, isDomainName, linkedTo, missingSettings, pointsAtVercel, projectBody, projectNamed, recordLine, safeWords, seeRepo, teamLabel,
} from './onboardVercel.mjs';

const TOKEN = 'STAND-IN-VERCEL-TOKEN-1';
const reply = (status, body) => ({ status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const answers = { githubRepo: 'owner/site', vercelProjectName: 'site', vercelMonthlyCost: null };
const linked = (name, org = 'owner', repo = 'site') => ({ id: `id-${name}`, name, link: { type: 'github', org, repo } });

test('every page of projects is read, and a row two pages share is kept once', async () => {
  const asked = [];
  const vercel = createVercel({
    token: TOKEN,
    fetch: async (url, init) => {
      assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
      const q = new URL(url).searchParams;
      asked.push(q.get('from'));
      assert.equal(q.get('teamId'), 't1');
      return q.get('from') === '50'
        ? reply(200, { projects: [linked('b'), linked('c')], pagination: { next: null } })
        : reply(200, { projects: [linked('a'), linked('b')], pagination: { next: 50 } });
    },
  });
  assert.deepEqual((await vercel.projects('t1')).map((p) => p.name), ['a', 'b', 'c']);
  assert.deepEqual(asked, [null, '50']);
});

test('a list that cannot be read to its end throws: a project already there must never be missed', async () => {
  const stuck = createVercel({ token: TOKEN, fetch: async () => reply(200, { projects: [], pagination: { next: 7 } }) });
  await assert.rejects(stuck.projects('t1'), /same page twice/);
  const odd = createVercel({ token: TOKEN, fetch: async () => reply(200, { hello: 1 }) });
  await assert.rejects(odd.projects('t1'), /did not answer with a list/);
});

test('an error names the call and what Vercel said, never the token or a setting value, even written as JSON', async () => {
  const value = 'line-one-SECRET\nline-two-"SECRET"';
  const echo = createVercel({ token: TOKEN, fetch: async (url, init) => reply(400, `refused ${init.body} for ${init.headers.Authorization}`) });
  await assert.rejects(echo.createProject('t1', projectBody({ name: 'site', repo: 'owner/site', settings: [['K', value]] }), [value]), (err) => {
    assert.ok(err instanceof VercelError);
    assert.match(err.message, /POST \/v11\/projects answered 400: \(its words are left out/);
    assert.doesNotMatch(err.message, /SECRET|STAND-IN/);
    return true;
  });
  const down = createVercel({ token: TOKEN, fetch: async () => { throw new Error(`no route with ${TOKEN}`); } });
  await assert.rejects(down.teams(), (err) => /did not answer: no route with \[hidden\]/.test(err.message));
  assert.equal(hideAll('abcdefgh abcd', ['abcd', 'abcdefgh']), '[hidden] [hidden]');
});

test('the team is matched by slug, id or name, a slug before another team\'s name', () => {
  const teams = [{ id: 't1', slug: 'one', name: 'two' }, { id: 't2', slug: 'two', name: 'Second' }];
  assert.equal(findTeam(teams, 'TWO').id, 't2');
  assert.equal(findTeam(teams, 't1').id, 't1');
  assert.equal(findTeam(teams, 'second').id, 't2');
  assert.equal(findTeam(teams, 'three'), null);
  assert.equal(findTeam(teams, ' '), null);
});

test('a project is known by its repository: another owner\'s repository of the same name is not it', () => {
  assert.equal(linkedTo(linked('x'), 'Owner/Site'), true);
  assert.equal(linkedTo(linked('x', 'someone'), 'owner/site'), false);
  assert.equal(linkedTo({ link: { type: 'gitlab', org: 'owner', repo: 'site' } }, 'owner/site'), false);
  assert.equal(linkedTo({ name: 'site' }, 'owner/site'), false);
  assert.deepEqual(findProjects([linked('docs'), linked('site'), linked('z', 'someone')], 'owner/site', 'site').map((p) => p.name), ['site', 'docs']);
  assert.equal(projectNamed([linked('Site')], 'site').name, 'Site');
});

test('whether Vercel can see the repository: its owner, then the exact name; an app not installed is a no', async () => {
  const world = (rows, owners = [{ id: 9, slug: 'Owner' }]) => createVercel({
    token: TOKEN,
    fetch: async (url) => (url.includes('git-namespaces') ? reply(200, owners) : reply(200, rows)),
  });
  const row = { slug: 'site', namespace: 'owner', private: true, ownerType: 'team' };
  assert.deepEqual(await seeRepo(world({ repos: [{ slug: 'site-old', namespace: 'owner' }, row] }), 't1', 'owner/site'), row);
  assert.equal(await seeRepo(world({ repos: [{ slug: 'site-old', namespace: 'owner' }] }), 't1', 'owner/site'), null);
  assert.equal(await seeRepo(world({ error: { code: 'installation_not_found', message: 'x' } }), 't1', 'owner/site'), null);
  assert.equal(await seeRepo(world({ repos: [row] }, []), 't1', 'owner/site'), null);
  await assert.rejects(seeRepo(world({ surprise: true }), 't1', 'owner/site'), VercelError);
});

test('the cost: already there and Hobby are free; a paid plan is never free, with 0 or nothing written it is unknown', () => {
  const team = (plan) => ({ slug: 'crew', name: 'Crew', billing: plan ? { plan } : null });
  assert.equal(hostingCost({ answers, team: team('pro'), found: linked('site') }).free, true);
  assert.equal(hostingCost({ answers, team: team('hobby'), found: null }).free, true);
  for (const cost of [null, 0]) {
    const got = hostingCost({ answers: { ...answers, vercelMonthlyCost: cost }, team: team('pro'), found: null });
    assert.equal(got.unknown, true);
    assert.match(got.why, /billed once the plan's monthly credit is spent.*vercelMonthlyCost/);
  }
  const priced = hostingCost({ answers: { ...answers, vercelMonthlyCost: 5 }, team: team('pro'), found: null });
  assert.deepEqual([priced.amount, priced.per, priced.chargedBy], [5, 'month', 'Vercel']);
  assert.match(priced.how, /an estimate/);
  assert.equal(hostingCost({ answers, team: team(null), found: null }).unknown, true);
});

test('Hobby refuses only a private repository an organization owns', () => {
  const hobby = { billing: { plan: 'hobby' } };
  assert.equal(hobbyRefuses(hobby, { private: true, ownerType: 'team' }), true);
  assert.equal(hobbyRefuses(hobby, { private: true, ownerType: 'user' }), false);
  assert.equal(hobbyRefuses(hobby, { private: false, ownerType: 'team' }), false);
  assert.equal(hobbyRefuses({ billing: { plan: 'pro' } }, { private: true, ownerType: 'team' }), false);
});

test('the creation call carries the repository and write-only settings for the live site alone', () => {
  assert.deepEqual(projectBody({ name: 'site', repo: 'owner/site', settings: [['K', 'v']] }), {
    name: 'site', gitRepository: { type: 'github', repo: 'owner/site' },
    environmentVariables: [{ key: 'K', value: 'v', type: 'sensitive', target: ['production'] }],
  });
  assert.equal('environmentVariables' in projectBody({ name: 'site', repo: 'owner/site', settings: [] }), false);
  assert.deepEqual(missingSettings([{ key: 'A', target: ['production'] }, { key: 'B', target: 'production' }, { key: 'C', target: ['preview'] }], ['A', 'B', 'C', 'D']), ['C', 'D']);
});

test('a reply that repeats a setting value is left out whole, however short or escaped the value; one that does not is kept', () => {
  const body = (v) => JSON.stringify({ key: 'PIN', value: v });
  for (const [v, said] of [['917', body('917')], ['aa"SECRET', JSON.stringify({ sent: body('aa"SECRET') })], ['two\nlines', JSON.stringify({ sent: body('two\nlines') })], ['x', '{"environmentVariables":[]}']]) {
    assert.match(safeWords(said, { token: TOKEN, values: [v] }), /^\(its words are left out/, v);
  }
  assert.equal(safeWords(`a project of that name exists ${TOKEN}`, { token: TOKEN, values: ['917'] }), 'a project of that name exists [hidden]');
});

test('settings the token may not see, or a list cut short, are never called missing', async () => {
  const vercel = (body) => createVercel({ token: TOKEN, fetch: async () => reply(200, body) });
  await assert.rejects(vercel({ envs: [], hiddenProductionEnvCount: 2 }).settings('t1', 'p'), /may not see 2 of the live site's settings/);
  await assert.rejects(vercel({ envs: [], pagination: { next: 5 } }).settings('t1', 'p'), /only part of the project's settings/);
  assert.deepEqual(await vercel({ envs: [], hiddenProductionEnvCount: 0, pagination: { next: null } }).settings('t1', 'p'), []);
});

test('two teams of one name are refused by slug; a team is shown with its slug; a partly seen team says why', () => {
  const teams = [{ id: 't1', slug: 'studio-a', name: 'Studio' }, { id: 't2', slug: 'studio-b', name: 'Studio' }];
  assert.throws(() => findTeam(teams, 'studio'), (err) => err instanceof VercelError && /studio-a, studio-b/.test(err.message));
  assert.equal(findTeam(teams, 'studio-b').id, 't2');
  assert.deepEqual([teamLabel(teams[0]), teamLabel({ slug: 'crew', name: 'Crew' })], ['Studio (studio-a)', 'Crew']);
  const got = hostingCost({ answers, team: { slug: 'crew', name: 'Crew', limited: true, limitedBy: ['mfa'] }, found: null });
  assert.equal(got.unknown, true);
  assert.match(got.why, /sees only part of Crew \(Vercel's reason: mfa\)/);
});

test('an app that needs choosing, or an owner to sign in to again, reads as a repository Vercel cannot see', async () => {
  const world = (rows, owner) => createVercel({ token: TOKEN, fetch: async (url) => reply(200, url.includes('git-namespaces') ? [owner] : rows) });
  const row = { slug: 'site', namespace: 'owner' };
  assert.equal(await seeRepo(world({ error: { code: 'installation_selection_required', message: 'x' } }, { id: 9, slug: 'owner' }), 't1', 'owner/site'), null);
  assert.equal(await seeRepo(world({ repos: [row] }, { id: 9, slug: 'owner', requireReauth: true }), 't1', 'owner/site'), null);
});

// --- The domain step (SP-713) ---------------------------------------------

test('only a plain domain name is a domain: no address, path, port, wildcard, trailing dot or bare word', () => {
  for (const ok of ['example.com', 'photos.example.co.uk', 'a-b.example.io', 'xn--bcher-kva.example']) assert.equal(isDomainName(ok), true, ok);
  for (const bad of ['https://example.com', 'example.com/path', 'example.com:8080', '*.example.com', 'example.com.', 'example', 'Example.com', '-a.example.com', 'a..com', 'exa mple.com', 'example.c', '1.2.3.4', '']) assert.equal(isDomainName(bad), false, bad);
});

test('an apex name is told to set an A record, any other name a CNAME, and an unverified one its TXT proof too', () => {
  const config = { recommendedIPv4: [{ rank: 2, value: ['9.9.9.9'] }, { rank: 1, value: ['76.76.21.21'] }], recommendedCNAME: [{ rank: 1, value: 'abc123.vercel-dns-017.com.' }] };
  const apex = domainRecords({ domain: 'example.com', entry: { apexName: 'example.com', verified: true }, config });
  assert.deepEqual(apex.records, [{ type: 'A', host: 'example.com', value: '76.76.21.21' }]);
  assert.equal(recordLine(apex.records[0]), 'A record: name example.com, value 76.76.21.21');
  const sub = domainRecords({ domain: 'photos.example.com', entry: { apexName: 'example.com', verified: true }, config });
  assert.deepEqual(sub.records, [{ type: 'CNAME', host: 'photos.example.com', value: 'abc123.vercel-dns-017.com' }]);
  const proof = domainRecords({ domain: 'example.com', entry: { apexName: 'example.com', verified: false, verification: [{ type: 'TXT', domain: '_vercel.example.com', value: 'vc-domain-verify=example.com,xyz', reason: 'pending' }] }, config });
  assert.deepEqual(proof.records.map((r) => r.type), ['A', 'TXT']);
  // Vercel's config naming nothing falls back to its long-standing address and target.
  assert.equal(domainRecords({ domain: 'example.com', entry: null, config: {} }).records[0].value, '76.76.21.21');
  assert.equal(domainRecords({ domain: 'a.example.com', entry: null, config: null }).records[0].value, 'cname.vercel-dns.com');
});

test('a domain points at Vercel when any of its addresses or its CNAME target answers, trailing dot or not', () => {
  const need = domainRecords({ domain: 'a.example.com', entry: null, config: { recommendedIPv4: [{ rank: 1, value: ['76.76.21.21'] }], recommendedCNAME: [{ rank: 1, value: 'abc123.vercel-dns-017.com' }] } });
  assert.equal(pointsAtVercel({ a: ['76.76.21.21'], cname: [] }, need), true);
  assert.equal(pointsAtVercel({ a: [], cname: ['ABC123.vercel-dns-017.com.'] }, need), true);
  assert.equal(pointsAtVercel({ a: ['1.2.3.4'], cname: ['parked.example.net'] }, need), false);
  assert.equal(pointsAtVercel({ a: [], cname: [] }, need), false);
  assert.equal(pointsAtVercel(null, need), false);
});

test('attaching a domain you own is no charge once the plan is known; a plan Vercel will not name is unknown, never free', () => {
  const team = { slug: 'crew', name: 'Crew', billing: { plan: 'pro' } };
  assert.match(domainCost({ team, domain: 'example.com', onProject: false }).why, /adds no Vercel charge on Crew's plan; the step never buys or renews a domain/);
  assert.equal(domainCost({ team, domain: 'example.com', onProject: false }).free, true);
  assert.match(domainCost({ team, domain: 'example.com', onProject: true }).why, /^already there: example\.com is on the Vercel project in Crew/);
  const unknown = domainCost({ team: { slug: 'crew', name: 'Crew' }, domain: 'example.com', onProject: false });
  assert.equal(unknown.unknown, true);
  assert.notEqual(unknown.free, true);
});

test('a refusal carries Vercel\'s status, code and the project it named, for the step to act on', async () => {
  const vercel = createVercel({ token: TOKEN, fetch: async () => reply(409, { error: { code: 'domain_already_in_use', message: 'taken', projectId: 'prj_9' } }) });
  await assert.rejects(vercel.addDomain('t1', 'p1', 'example.com'), (err) => err instanceof VercelError && err.status === 409 && err.code === 'domain_already_in_use' && err.projectId === 'prj_9');
});

test('projectDomains keeps every domain row, though none has an id', async () => {
  const rows = [{ name: 'example.com', verified: true }, { name: 'pressplay.vercel.app', verified: true }];
  const vercel = createVercel({ token: TOKEN, fetch: async () => reply(200, { domains: rows, pagination: { next: null } }) });
  assert.deepEqual((await vercel.projectDomains('t1', 'p1')).map((d) => d.name), ['example.com', 'pressplay.vercel.app']);
});
