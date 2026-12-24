/**
 * onboardSupabase.mjs — the setup wizard's database step reads Dane's
 * Supabase account and makes the new project's database in it
 * (docs/ONBOARDING_A_PROJECT.md, section 7).
 *
 * Everything that reaches Supabase goes through `createSupabase`, which is
 * handed `fetch` and the access token, so a test hands it a stand-in and no
 * real call is ever made. The pure parts (finding the organization, counting
 * the free slots, working out the cost, reading the keys) are plain functions.
 *
 * Nothing project-specific is typed here (CLAUDE.md engineering rule 2): the
 * organization, region, project name, free-project limit and the price of a
 * paid project all come from the answers. What is typed is Supabase's own
 * vocabulary: its management address, its project statuses and the names of
 * the keys it hands out.
 *
 * No key, token or password is ever put in a message this module makes:
 * every error text goes through `scrub`.
 */

import { randomBytes } from 'node:crypto';

/** Supabase's management address (https://supabase.com/docs/reference/api). */
export const SUPABASE_API = 'https://api.supabase.com';

/** Where Dane makes the access token: a browser login, so his step. */
export const TOKEN_PAGE = 'https://supabase.com/dashboard/account/tokens';

/** The Doppler name the access token is kept under, in the tracker home's own config. */
export const TOKEN_NAME = 'SUPABASE_ACCESS_TOKEN';

/** The names the new project's address and keys are stored under, in the project's own Doppler config. */
export const KEY_NAMES = Object.freeze({
  url: 'SUPABASE_URL',
  publishable: 'SUPABASE_PUBLISHABLE_KEY',
  secret: 'SUPABASE_SECRET_KEY',
  anon: 'SUPABASE_ANON_KEY',
  service: 'SUPABASE_SERVICE_ROLE_KEY',
  password: 'SUPABASE_DB_PASSWORD',
});

/** Supabase's own word for a project that is not running, so not using a free slot. */
const NOT_RUNNING = Object.freeze(['INACTIVE', 'PAUSED', 'PAUSING', 'REMOVED', 'GOING_DOWN']);

/** The words that mean the project is paused (or going that way), as opposed to gone or still starting. */
const PAUSED = Object.freeze(['INACTIVE', 'PAUSED', 'PAUSING']);

/** What the access token must be allowed to do to read a key's value (Supabase's API keys guide). */
export const KEY_PERMISSIONS = 'API Keys: Read and API Key Secrets: Read';

/** Supabase's word for a project that is up and answering. */
export const READY_STATUS = 'ACTIVE_HEALTHY';

export class SupabaseError extends Error {
  constructor(message) { super(message); this.name = 'SupabaseError'; }
}

/** `text` with every secret in `secrets` replaced, so no message can carry one. */
export function scrub(text, secrets = []) {
  let s = String(text ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) s = s.split(secret).join('[hidden]');
  }
  return s;
}

/** A database password: 32 random bytes as hex, made here, kept in Doppler and nowhere else. */
export function makePassword(bytes = randomBytes) {
  return bytes(32).toString('hex');
}

/**
 * The client. `fetch` is the global fetch's shape; `token` the access token;
 * `base` the management address. Every method returns parsed JSON or throws a
 * SupabaseError whose message names the call and what Supabase said, with the
 * token and anything in `hide` taken out.
 */
export function createSupabase({ fetch, token, base = SUPABASE_API, hide = [] }) {
  const secrets = [token, ...hide];
  const call = async (method, path, body) => {
    let res;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), Connection: 'close' },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(60 * 1000),
      });
    } catch (err) {
      throw new SupabaseError(`${method} ${path} did not answer: ${scrub(err?.message ?? err, secrets)}`);
    }
    let text;
    try { text = await res.text(); } catch (err) {
      throw new SupabaseError(`${method} ${path} answered ${res.status} but its reply did not arrive: ${scrub(err?.message ?? err, secrets)}; a rerun finds the project if it was made`);
    }
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (res.status < 200 || res.status >= 300) {
      const said = typeof json?.message === 'string' ? json.message : text;
      // Take the secrets out of the whole text first, then cut it: a secret that crosses the cut must not leave its first part behind.
      throw new SupabaseError(`${method} ${path} answered ${res.status}: ${scrub(said, secrets).slice(0, 300) || 'no reason given'}`);
    }
    return json;
  };
  const list = async (path) => {
    const got = await call('GET', path);
    if (!Array.isArray(got)) throw new SupabaseError(`GET ${path} did not answer with a list`);
    return got;
  };
  return {
    organizations: () => list('/v1/organizations'),
    organization: (slug) => call('GET', `/v1/organizations/${encodeURIComponent(slug)}`),
    projects: () => list('/v1/projects'),
    project: (ref) => call('GET', `/v1/projects/${encodeURIComponent(ref)}`),
    // reveal=true: without it the list leaves the new keys' values empty.
    apiKeys: async (ref) => {
      try { return await list(`/v1/projects/${encodeURIComponent(ref)}/api-keys?reveal=true`); } catch (err) {
        if (err instanceof SupabaseError && /answered 40[13]/.test(err.message)) {
          throw new SupabaseError(`${err.message}; the access token needs the permissions "${KEY_PERMISSIONS}" to read a project's keys: make a new one at ${TOKEN_PAGE} with them`);
        }
        throw err;
      }
    },
    createProject: (body) => call('POST', '/v1/projects', body),
  };
}

/** The organization the answers name, matched by slug, id or name (case does not matter); null when none. */
export function findOrganization(orgs, wanted) {
  const w = String(wanted ?? '').trim().toLowerCase();
  if (!w) return null;
  return orgs.find((o) => [o.slug, o.id, o.name].some((v) => v != null && String(v).toLowerCase() === w)) ?? null;
}

/** Does this project belong to the organization? Supabase has named it by slug and by id. */
export function inOrganization(project, org) {
  return (project.organization_slug != null && project.organization_slug === org.slug)
    || (project.organization_id != null && (project.organization_id === org.id || project.organization_id === org.slug));
}

/** Is the project using up a slot? A paused one is not. */
export function isRunning(project) {
  return !NOT_RUNNING.includes(String(project.status ?? '').toUpperCase());
}

/** Is the project paused, so it needs unpausing in Supabase's dashboard (never done here)? */
export function isPaused(project) {
  return PAUSED.includes(String(project.status ?? '').toUpperCase());
}

/** The project's reference: `ref`, with `id` (which Supabase marks as retired) only when `ref` is absent. */
export function projectRef(project) {
  return project?.ref ?? project?.id ?? null;
}

/** Supabase's words for a project that will never come up: it needs no waiting, only a plain failure. */
const FAILED = Object.freeze(['INIT_FAILED', 'GOING_DOWN']);

/** Did the project fail to start, or is it going away? */
export function isFailed(project) {
  return FAILED.includes(String(project.status ?? '').toUpperCase());
}

/** The project of this name in this organization, or null. A removed one is gone, so is not found. */
export function findProject(projects, org, name) {
  const w = String(name).toLowerCase();
  return projects.find((p) => String(p.status ?? '').toUpperCase() !== 'REMOVED' && inOrganization(p, org) && String(p.name ?? '').toLowerCase() === w) ?? null;
}

/**
 * What making the project would charge, as the wizard's cost check wants it
 * (scripts/onboard/onboard.mjs, normalizeCost). `plans` maps an organization's
 * slug to its plan name ("free", "pro"...), as Supabase says it.
 *
 * The free limit is counted per person, across every organization on the free
 * plan, the cautious reading: the look into the account could not
 * settle whether Supabase counts per person or per organization, and the
 * cautious reading never makes a project that might charge.
 *
 * A paid plan or no free slot is a charge, priced from the answers'
 * `supabaseMonthlyCost`; with none written the cost is unknown, which always
 * stops. A plan that could not be read is unknown, never free.
 */
export function databaseCost({ answers, org, orgs, projects, plans, planWhy = {} }) {
  const name = answers.supabaseProjectName;
  if (findProject(projects, org, name)) return { free: true, why: `already there: Supabase has a project named ${name} in ${org.name ?? org.slug}` };
  const plan = plans[org.slug];
  const reason = (o) => (planWhy[o.slug] ? ` (${planWhy[o.slug]})` : '');
  if (plan == null) return { unknown: true, why: `Supabase did not say which plan ${org.name ?? org.slug} is on${reason(org)}` };
  // Only a free organization needs the count of free slots in use; an organization whose plan cannot be read
  // might be a free one holding running projects, so then the count would be too low.
  const blind = String(plan).toLowerCase() === 'free' ? orgs.find((o) => plans[o.slug] == null) : null;
  if (blind) return { unknown: true, why: `Supabase did not say which plan ${blind.name ?? blind.slug} is on${reason(blind)}, so the free slots in use cannot be counted` };
  const limit = answers.supabaseFreeLimit;
  const inFree = (o) => String(plans[o.slug] ?? '').toLowerCase() === 'free';
  const used = projects.filter((p) => isRunning(p) && orgs.some((o) => inFree(o) && inOrganization(p, o))).length;
  if (String(plan).toLowerCase() === 'free' && used < limit) {
    return { free: true, why: `Supabase's free plan: ${used} of ${limit} free projects in use across your organizations, so one slot is free` };
  }
  const why = String(plan).toLowerCase() === 'free'
    ? `no free slot: ${used} of ${limit} free projects are running`
    : `${org.name ?? org.slug} is on the ${plan} plan, which charges for each project`;
  if (!(answers.supabaseMonthlyCost > 0)) {
    return { unknown: true, why: `${why}, and "supabaseMonthlyCost" is not written in the answers file as a price above 0, so there is no amount to approve: write the monthly price Supabase's dashboard shows for a new project there` };
  }
  return { amount: answers.supabaseMonthlyCost, per: 'month', chargedBy: 'Supabase', how: `${why}; the price is the answers file's supabaseMonthlyCost` };
}

/**
 * The keys out of Supabase's api-keys list (read with reveal=true), each null
 * when missing or empty. The new publishable (`sb_publishable_...`) and secret
 * (`sb_secret_...`) keys are found by their `type`; the legacy `anon` and
 * `service_role` ones, which Supabase retires in early 2027, by their name.
 */
export function readKeys(list) {
  const value = (k) => (k && typeof k.api_key === 'string' && k.api_key.trim() ? k.api_key : null);
  const ofType = (type) => value(list.find((x) => x && x.type === type && value(x)));
  const named = (name) => value(list.find((x) => x && x.name === name && value(x)));
  return { publishable: ofType('publishable'), secret: ofType('secret'), anon: named('anon'), service: named('service_role') };
}

/**
 * The pair to store: the new keys when both are there, else the legacy pair,
 * else null. `kind` says which ("new" or "legacy"); `values` are the Doppler
 * name and value pairs.
 */
export function chooseKeys(keys) {
  if (keys.publishable && keys.secret) return { kind: 'new', values: [[KEY_NAMES.publishable, keys.publishable], [KEY_NAMES.secret, keys.secret]] };
  if (keys.anon && keys.service) return { kind: 'legacy', values: [[KEY_NAMES.anon, keys.anon], [KEY_NAMES.service, keys.service]] };
  return null;
}

/** The project's address, from its reference. */
export function projectUrl(ref) {
  return `https://${ref}.supabase.co`;
}
