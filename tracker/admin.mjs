#!/usr/bin/env node
/**
 * Set up the tracker's store: make the actors (people and loops) that sign in,
 * and the projects their tickets belong to. The store is at TRACKER_DB.
 *
 *   node tracker/admin.mjs create-actor --kind human|machine --name <name> [--site-url <https page address>]
 *   node tracker/admin.mjs create-actor --kind machine --name <name> --acts-for <person's actor id> --allow read,file,comment[,setup]
 *   node tracker/admin.mjs revoke-token --actor <actor id>
 *   node tracker/admin.mjs create-project --slug <slug> --name <name> --prefix <PREFIX> [--operator <actor id>]
 *
 * create-actor prints the new token ONCE, alone on stdout, so it can be piped
 * straight into a secret store without reaching a terminal log; everything
 * else it says goes to stderr. Only the token's hash is kept.
 *
 * `--site-url` (a machine only) marks the actor as an outside site, such as
 * another project's page for this tracker (docs/OUTSIDE_SITE_API.md): invites sent to it
 * and its "Forgot password?" calls email links that open on that page. The
 * address is https (http only for http://localhost); its token belongs in
 * the site's own Doppler project, never in a repository.
 *
 * `--acts-for` and `--allow` (a machine only) make a delegate sign-in: a
 * token that acts for one person (an actor id of a human) and may make only
 * the listed calls (read, file, comment; docs/TRACKER_MVP.md, "Delegate
 * sign-ins"). Its moves are recorded under its own actor id, never the
 * person's. `revoke-token` cancels one actor's token and nothing else.
 */
import { parseArgs } from 'node:util';
import { openStore } from './store.mjs';

const USAGE = `usage:
  node tracker/admin.mjs create-actor --kind human|machine --name <name> [--site-url <https page address>]
  node tracker/admin.mjs create-actor --kind machine --name <name> --acts-for <person's actor id> --allow read,file,comment[,setup]
  node tracker/admin.mjs revoke-token --actor <actor id>
  node tracker/admin.mjs create-project --slug <slug> --name <name> --prefix <PREFIX> [--operator <actor id>]
The store is opened at TRACKER_DB.`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const [command, ...rest] = process.argv.slice(2);
let values;
try {
  ({ values } = parseArgs({
    args: rest,
    options: {
      kind: { type: 'string' },
      name: { type: 'string' },
      slug: { type: 'string' },
      prefix: { type: 'string' },
      operator: { type: 'string' },
      'site-url': { type: 'string' },
      'acts-for': { type: 'string' },
      allow: { type: 'string' },
      actor: { type: 'string' },
    },
    strict: true,
  }));
} catch (err) {
  fail(`${err.message}\n${USAGE}`);
}

if (!process.env.TRACKER_DB) fail(`set TRACKER_DB to the store's database path.\n${USAGE}`);

let store;
let made = null;
try {
  store = openStore(process.env.TRACKER_DB);
  if (command === 'create-actor') {
    let actsFor = null;
    let allowed = null;
    if (values['acts-for'] != null || values.allow != null) {
      actsFor = /^[0-9]+$/.test(values['acts-for'] ?? '') ? Number(values['acts-for']) : NaN;
      if (!Number.isInteger(actsFor)) fail(`--acts-for is a person's actor id (a whole number), not "${values['acts-for'] ?? ''}"; nothing was created.`);
      allowed = (values.allow ?? '').split(',').map((a) => a.trim()).filter(Boolean);
    }
    const actor = store.createActor({ kind: values.kind, name: values.name, siteUrl: values['site-url'] ?? null, actsFor, allowed });
    made = `actor ${actor.id} was created but has no token; run create-actor again and ignore that one`;
    const token = store.issueToken(actor.id);
    const site = store.siteUrlOf(actor.id);
    const delegate = store.delegateOf(actor.id);
    console.error(`actor ${actor.id} (${actor.kind}${site ? `, a site at ${site}` : ''}${delegate ? `, acts for actor ${delegate.actsFor}, may ${delegate.allowed.join(', ')}` : ''}, "${actor.name}") created; its token follows on stdout and is not kept.`);
    process.stdout.write(`${token}\n`);
  } else if (command === 'revoke-token') {
    const id = /^[0-9]+$/.test(values.actor ?? '') ? Number(values.actor) : NaN;
    if (!Number.isInteger(id)) fail(`--actor is an actor id (a whole number), not "${values.actor ?? ''}".`);
    store.revokeToken(id);
    console.log(`actor ${id}'s token is cancelled; nothing else changed.`);
  } else if (command === 'create-project') {
    let operator = null;
    if (values.operator != null) {
      operator = Number(values.operator);
      if (!Number.isInteger(operator)) fail(`--operator is an actor id (a whole number), not "${values.operator}".`);
    }
    const project = store.createProject({ slug: values.slug, name: values.name, prefix: values.prefix, operator });
    console.log(`project "${project.slug}" created: name "${project.name}", tickets ${project.prefix}-1 onwards, operator ${project.operator ?? '(none)'}.`);
  } else {
    fail(USAGE);
  }
} catch (err) {
  fail(`${command} failed: ${err.message}\n${made ?? 'nothing was created.'}`);
} finally {
  store?.close();
}
