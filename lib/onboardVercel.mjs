/**
 * onboardVercel.mjs — the setup wizard's hosting step reads Dane's Vercel
 * account and makes the new project's Vercel project in it
 * (docs/ONBOARDING_A_PROJECT.md, section 8).
 *
 * Everything that reaches Vercel goes through `createVercel`, which is handed
 * `fetch` and the access token, so a test hands it a stand-in and no real call
 * is ever made. The rest are plain functions.
 *
 * Nothing project-specific is typed here (CLAUDE.md engineering rule 2): the
 * team, project name, repository, setting names and price all come from the
 * answers. What is typed is Vercel's own vocabulary.
 *
 * The project, its link to the repository and its settings are made in ONE
 * call, so a refusal makes nothing and there is no half-made project to mend.
 *
 * No token or setting value is ever put in a message this module makes.
 */

/** Vercel's management address (https://vercel.com/docs/rest-api). */
export const VERCEL_API = 'https://api.vercel.com';

/** Where Dane makes the access token: a browser login, so his step. */
export const VERCEL_TOKEN_PAGE = 'https://vercel.com/account/settings/tokens';

/** Where Dane lets Vercel see a GitHub repository: a browser login, so his step. */
export const VERCEL_GITHUB_PAGE = 'https://github.com/apps/vercel';

/** The Doppler name the access token is kept under, in the tracker home's own config. */
export const VERCEL_TOKEN_NAME = 'VERCEL_TOKEN';

/**
 * Settings go to the live site only. A preview is built from a pull request
 * nobody has merged yet, so it is not handed the live database's keys.
 */
export const SETTING_TARGET = 'production';

/** Vercel shows at most this many rows a page. */
const PAGE_SIZE = 100;

export class VercelError extends Error {
  /** `extra` may carry `status`, Vercel's error `code` and the `projectId` it named, for a caller that acts on them. */
  constructor(message, extra = {}) { super(message); this.name = 'VercelError'; Object.assign(this, extra); }
}

/** `text` with every secret taken out, as written and as JSON would write it. */
export function hideAll(text, secrets = []) {
  let s = String(text ?? '');
  const forms = secrets
    .filter((x) => typeof x === 'string' && x.length >= 4)
    .flatMap((x) => [x, JSON.stringify(x).slice(1, -1)])
    // Longest first, so a secret inside another cannot leave the rest behind.
    .sort((a, b) => b.length - a.length);
  for (const form of forms) s = s.split(form).join('[hidden]');
  return s;
}

/**
 * What Vercel said, safe to show. `values` are the setting values the call
 * carried: when the reply repeats the settings or any value, however short and
 * however escaped, all of Vercel's words are left out, because taking out a
 * value of a few characters would leave its shape behind.
 */
export function safeWords(text, { token, values = [] }) {
  const s = String(text ?? '');
  const bare = (x) => x.replace(/\\/g, '');
  const repeats = values.some((v) => v && (s.includes(v) || bare(s).includes(bare(JSON.stringify(v).slice(1, -1)))));
  if (values.length && (repeats || s.includes('environmentVariables'))) return '(its words are left out: they repeat the settings sent)';
  return hideAll(s, [token]);
}

/**
 * The client. `fetch` is the global fetch's shape, `token` the access token.
 * Every method returns parsed JSON or throws a VercelError that names the call
 * and what Vercel said, with the token and any setting value taken out.
 */
export function createVercel({ fetch, token, base = VERCEL_API }) {
  const call = async (method, path, { query = {}, body, values = [] } = {}) => {
    const safe = (said) => safeWords(said, { token, values });
    const asked = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])).toString();
    let res;
    let text;
    try {
      res = await fetch(`${base}${path}${asked ? `?${asked}` : ''}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), Connection: 'close' },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(60 * 1000),
      });
      text = await res.text();
    } catch (err) {
      throw new VercelError(`${method} ${path} did not answer: ${safe(err?.message ?? err)}`);
    }
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (res.status < 200 || res.status >= 300) {
      const said = typeof json?.error?.message === 'string' ? json.error.message : text;
      throw new VercelError(`${method} ${path} answered ${res.status}: ${safe(said).slice(0, 300) || 'no reason given'}`, {
        status: res.status, code: json?.error?.code ?? null, projectId: json?.error?.projectId ?? null,
      });
    }
    return json;
  };
  /** Every page of a list. A list cut short could hide a project that is already there, so that throws. */
  const everyPage = async (path, key, param, query = {}, rowKey = 'id') => {
    const rows = [];
    let next = null;
    for (let page = 0; page < 100; page += 1) {
      const got = await call('GET', path, { query: { limit: PAGE_SIZE, ...query, ...(next == null ? {} : { [param]: next }) } });
      const part = Array.isArray(got) ? got : got?.[key];
      if (!Array.isArray(part)) throw new VercelError(`GET ${path} did not answer with a list`);
      rows.push(...part);
      const after = Array.isArray(got) ? null : got.pagination?.next ?? null;
      // Vercel's pages overlap by a row, so each is kept once (by `id`; a project's domain rows have none, so they are kept by `name`).
      if (after == null) return [...new Map(rows.map((r) => [r[rowKey], r])).values()];
      if (after === next) throw new VercelError(`GET ${path} gave the same page twice, so the list could not be read to its end`);
      next = after;
    }
    throw new VercelError(`GET ${path} did not come to an end after 100 pages`);
  };
  return {
    teams: () => everyPage('/v2/teams', 'teams', 'until'),
    projects: (teamId) => everyPage('/v10/projects', 'projects', 'from', { teamId }),
    project: (teamId, id) => call('GET', `/v9/projects/${encodeURIComponent(id)}`, { query: { teamId } }),
    settings: async (teamId, id) => {
      const got = await call('GET', `/v10/projects/${encodeURIComponent(id)}/env`, { query: { teamId } });
      const list = Array.isArray(got) ? got : got?.envs;
      if (!Array.isArray(list)) throw new VercelError('GET the project\'s settings did not answer with a list');
      // A list Vercel cut short would make a setting that is there look missing.
      if (got?.hiddenProductionEnvCount > 0) throw new VercelError(`your token may not see ${got.hiddenProductionEnvCount} of the live site's settings, so whether they are all there cannot be checked; make a token for an account that may`);
      if (got?.pagination?.next != null) throw new VercelError('Vercel gave only part of the project\'s settings, so whether they are all there cannot be checked');
      return list;
    },
    githubOwners: async () => {
      const got = await call('GET', '/v1/integrations/git-namespaces', { query: { provider: 'github' } });
      if (!Array.isArray(got)) throw new VercelError('GET /v1/integrations/git-namespaces did not answer with a list');
      return got;
    },
    /** The repositories Vercel can see under one GitHub owner; none when its GitHub app is not installed there. */
    searchRepos: async (teamId, namespaceId, query) => {
      const got = await call('GET', '/v1/integrations/search-repo', { query: { provider: 'github', teamId, namespaceId, query } });
      if (['installation_not_found', 'installation_selection_required'].includes(got?.error?.code)) return [];
      if (!Array.isArray(got?.repos)) throw new VercelError('GET /v1/integrations/search-repo did not answer with a list');
      return got.repos;
    },
    createProject: (teamId, body, values) => call('POST', '/v11/projects', { query: { teamId }, body, values }),
    /** The domains attached to one project (the domain step, SP-713). */
    projectDomains: (teamId, id) => everyPage(`/v9/projects/${encodeURIComponent(id)}/domains`, 'domains', 'until', { teamId }, 'name'),
    /** Attaches a domain to the project. It never buys one, and never moves one from another project. */
    addDomain: (teamId, id, name) => call('POST', `/v10/projects/${encodeURIComponent(id)}/domains`, { query: { teamId }, body: { name } }),
    /** Asks Vercel to check the domain's ownership records again; its answer says whether they are set. */
    verifyDomain: (teamId, id, name) => call('POST', `/v9/projects/${encodeURIComponent(id)}/domains/${encodeURIComponent(name)}/verify`, { query: { teamId } }),
    /** What Vercel asks the domain's DNS to hold (recommended addresses, and whether it is misconfigured). */
    domainConfig: (teamId, id, name) => call('GET', `/v6/domains/${encodeURIComponent(name)}/config`, { query: { teamId, projectIdOrName: id } }),
  };
}

const same = (a, b) => a != null && b != null && String(a).toLowerCase() === String(b).toLowerCase();

/**
 * The team the answers name, matched by slug, id or name (case does not
 * matter); null when none. A name two teams share throws: he would not know
 * which one he is approving a cost for.
 */
export function findTeam(teams, wanted) {
  const w = String(wanted ?? '').trim();
  if (!w) return null;
  const exact = teams.find((t) => [t.slug, t.id].some((v) => same(v, w)));
  if (exact) return exact;
  const named = teams.filter((t) => same(t.name, w));
  if (named.length > 1) throw new VercelError(`${named.length} Vercel teams are named "${w}" (${named.map((t) => t.slug).join(', ')}); write the slug of the one you mean as vercelTeam`);
  return named[0] ?? null;
}

/** How a team is named to him: its name, and its slug when that differs, since only the slug is one team's alone. */
export function teamLabel(team) {
  return team.name && team.slug && !same(team.name, team.slug) ? `${team.name} (${team.slug})` : team.name ?? team.slug;
}

/** Is this Vercel project connected to the GitHub repository `owner/name`? */
export function linkedTo(project, repo) {
  const link = project?.link;
  if (!link || !String(link.type ?? '').startsWith('github')) return false;
  const [owner, name] = String(repo).split('/');
  // Vercel names the owner in `org`; an older link may hold "owner/name" in `repo`.
  return (same(link.org, owner) && same(link.repo, name)) || same(link.repo, repo);
}

/** The projects connected to the repository, the one of the answered name first. */
export function findProjects(projects, repo, name) {
  return projects.filter((p) => linkedTo(p, repo)).sort((a, b) => Number(same(b.name, name)) - Number(same(a.name, name)));
}

/** The project that holds the name, or undefined: a name is used once in a team. */
export function projectNamed(projects, name) {
  return projects.find((p) => same(p.name, name));
}

/**
 * Can Vercel see the repository? Returns Vercel's own row for it, or null.
 * GitHub shows the Vercel app only the repositories Dane has let it see, so a
 * repository made minutes ago may not be among them.
 */
export async function seeRepo(vercel, teamId, repo) {
  const [owner, name] = repo.split('/');
  const space = (await vercel.githubOwners()).find((n) => same(n.slug, owner));
  // An owner Vercel must sign in to again is one it cannot see now.
  if (!space || space.requireReauth === true) return null;
  const rows = await vercel.searchRepos(teamId, space.id, name);
  return rows.find((r) => same(r.slug ?? r.name, name) && (r.namespace == null || same(r.namespace, owner))) ?? null;
}

/**
 * What making the project would charge, as the wizard's cost check wants it
 * (scripts/onboard/onboard.mjs, normalizeCost).
 *
 * Vercel asks no price for a project itself. On the Hobby plan nothing is
 * billed. On a paid plan the new site's usage draws on the team's shared
 * monthly credit and is billed past it, so no amount can be read beforehand:
 * the answers' `vercelMonthlyCost` is what Dane writes as the most he expects.
 * With none written, or 0, the cost is unknown, which always stops; it is
 * never called free. A plan Vercel does not name is unknown too.
 */
export function hostingCost({ answers, team, found }) {
  const where = teamLabel(team);
  if (found) return { free: true, why: `already there: Vercel has the project ${found.name}, connected to ${answers.githubRepo}, in ${where}` };
  const plan = String(team.billing?.plan ?? '').toLowerCase();
  if (!plan && team.limited) {
    const by = [].concat(team.limitedBy ?? []).join(', ');
    return { unknown: true, why: `your Vercel token sees only part of ${where}${by ? ` (Vercel's reason: ${by})` : ''}, so its plan is not known; make a token with full access to that team` };
  }
  if (!plan) return { unknown: true, why: `Vercel did not say which plan ${where} is on` };
  if (plan === 'hobby') return { free: true, why: `${where} is on Vercel's free Hobby plan` };
  const why = `${where} is on the ${plan} plan: a project has no price of its own, but its usage is billed once the plan's monthly credit is spent`;
  if (!(answers.vercelMonthlyCost > 0)) {
    return { unknown: true, why: `${why}, so there is no amount to approve: write the most you expect this site to add in a month, in dollars, as "vercelMonthlyCost" in the answers file` };
  }
  return { amount: answers.vercelMonthlyCost, per: 'month', chargedBy: 'Vercel', how: `an estimate, the answers file's vercelMonthlyCost; ${why}` };
}

/** Vercel's Hobby plan does not deploy a private repository an organization owns (https://vercel.com/docs/git). */
export function hobbyRefuses(team, repoRow) {
  return same(team.billing?.plan, 'hobby') && repoRow?.private === true && same(repoRow.ownerType, 'team');
}

/** The one creation call's body: the project, its repository and its settings (`[name, value]` pairs). */
export function projectBody({ name, repo, settings }) {
  return {
    name,
    gitRepository: { type: 'github', repo },
    ...(settings.length ? { environmentVariables: settings.map(([key, value]) => ({ key, value, type: 'sensitive', target: [SETTING_TARGET] })) } : {}),
  };
}

/** The names in `wanted` the live site does not have, from Vercel's list of settings. */
export function missingSettings(list, wanted) {
  const live = new Set(list.filter((e) => [].concat(e.target ?? []).includes(SETTING_TARGET)).map((e) => e.key));
  return wanted.filter((n) => !live.has(n));
}

// --- The domain step (SP-713) -----------------------------------------------

/** Vercel's own long-standing addresses, used only when its config answer names none. */
export const FALLBACK_ADDRESS = '76.76.21.21';
export const FALLBACK_TARGET = 'cname.vercel-dns.com';

/**
 * Is this text a plain domain name (`example.com`, `photos.example.co.uk`)?
 * No scheme, path, port, wildcard or trailing dot: the answers check refuses
 * a web address pasted whole, so what reaches Vercel is only a name.
 */
export function isDomainName(text) {
  const name = String(text ?? '');
  if (name.length > 253) return false;
  const labels = name.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return false;
  // The last label is a real top-level name: letters, or Vercel's punycode form.
  return /^([a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(labels.at(-1));
}

const dotless = (v) => String(v ?? '').trim().toLowerCase().replace(/\.$/, '');

/** Vercel gives a recommended value as one string or a list; every non-empty one, plain. */
const valuesOf = (rows) => [].concat(rows ?? []).flatMap((r) => [].concat(r?.value ?? r ?? [])).map(dotless).filter(Boolean);

/**
 * What the domain's DNS must hold, from the project's entry for it and
 * Vercel's config answer: `records` as `{ type, host, value }` in the order to
 * set them, and the `addresses` and `targets` that count as pointing at the
 * site. An apex name (`example.com`) takes A records; any other name takes a
 * CNAME. A domain Vercel has not verified yet also needs its TXT proof.
 */
export function domainRecords({ domain, entry, config }) {
  const apex = entry?.apexName ? dotless(entry.apexName) === domain : domain.split('.').length === 2;
  const addresses = [...new Set([...valuesOf(config?.recommendedIPv4), FALLBACK_ADDRESS])];
  const targets = [...new Set([...valuesOf(config?.recommendedCNAME), FALLBACK_TARGET])];
  // Rank 1 is Vercel's first choice; the first of each list is what he is told to set.
  const first = (rows, fallback) => { const v = valuesOf([[].concat(rows ?? []).sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))[0]]); return v[0] ?? fallback; };
  const records = apex
    ? [{ type: 'A', host: domain, value: first(config?.recommendedIPv4, FALLBACK_ADDRESS) }]
    : [{ type: 'CNAME', host: domain, value: first(config?.recommendedCNAME, FALLBACK_TARGET) }];
  if (entry && entry.verified === false) {
    for (const v of [].concat(entry.verification ?? [])) {
      if (v?.type && v?.domain && v?.value) records.push({ type: String(v.type).toUpperCase(), host: String(v.domain), value: String(v.value) });
    }
  }
  return { apex, records, addresses, targets };
}

/** One record as he would read it at his registrar. */
export const recordLine = (r) => `${r.type} record: name ${r.host}, value ${r.value}`;

/**
 * Does the DNS answer (`{ a: [...], cname: [...] }`) point the domain at
 * Vercel? Any one of Vercel's addresses, or its CNAME target, counts: a
 * subdomain's CNAME may be flattened to addresses, and an apex may be a CNAME.
 */
export function pointsAtVercel(dns, { addresses, targets }) {
  const a = [].concat(dns?.a ?? []).map(dotless);
  const cname = [].concat(dns?.cname ?? []).map(dotless);
  return a.some((x) => addresses.includes(x)) || cname.some((x) => targets.includes(x));
}

/**
 * What attaching the domain would charge, as the wizard's cost check wants it.
 * Vercel charges nothing to attach a domain a person already owns, and this
 * step never buys, renews or transfers one. Still the check is on Vercel's
 * word, not this file's: a team whose plan Vercel will not name is unknown,
 * which always stops for Dane.
 */
export function domainCost({ team, domain, onProject }) {
  const where = teamLabel(team);
  if (onProject) return { free: true, why: `already there: ${domain} is on the Vercel project in ${where}` };
  if (!String(team.billing?.plan ?? '').trim()) return { unknown: true, why: `Vercel did not say which plan ${where} is on, so whether attaching ${domain} is free is not known` };
  return { free: true, why: `attaching ${domain}, a domain you already own, adds no Vercel charge on ${where}'s plan; the step never buys or renews a domain` };
}
