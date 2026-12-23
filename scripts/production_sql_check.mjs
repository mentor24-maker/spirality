#!/usr/bin/env node
/**
 * production_sql_check.mjs — which of a project's database files have not run
 * on production? (SP-682)
 *
 *   node scripts/production_sql_check.mjs --project <project folder>
 *
 * Reads only. Prints one answer (lib/productionSql.mjs). Exit 0 ok or nothing
 * to check, 3 files missing, 1 cannot tell, 2 bad usage or a bad manifest.
 */

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadProjectConfig, ProjectConfigError } from '../lib/projectConfig.mjs';
import { checkProductionSql, describeAnswer } from '../lib/productionSql.mjs';

export async function main(argv, deps = {}) {
  const i = argv.indexOf('--project');
  if (i < 0 || !argv[i + 1]) {
    console.error('usage: node scripts/production_sql_check.mjs --project <project folder>');
    return 2;
  }
  const root = resolve(argv[i + 1]);
  let config;
  try {
    config = loadProjectConfig({ project: root, cwd: root });
  } catch (e) {
    if (e instanceof ProjectConfigError) { console.error(e.message); return 2; }
    throw e;
  }
  const answer = await checkProductionSql({ root, sqlPaths: config.sqlPaths, productionSql: config.productionSql }, deps);
  console.log(describeAnswer(answer));
  return { ok: 0, none: 0, missing: 3, 'cannot-tell': 1 }[answer.state];
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
