#!/usr/bin/env node
'use strict';

/**
 * Claude Code SessionStart hook, supplied by Spirality's plugin folder
 * (plugin/hooks/hooks.json, SP-725).
 *
 * On a pass for another project (SPIRALITY_PROJECT names a folder that is not
 * Spirality's), adds one line of context: write every `npm run clickup` as
 * `npm --prefix "<spirality>" run clickup`. The door hook refuses a bare one
 * anyway; this note only saves the wasted call. Spirality's own passes get
 * nothing.
 */

const { worksForAnotherProject, SPIRALITY } = require('./door_from_spirality.cjs');

function quoted(dir) {
  return '"' + String(dir).replace(/(["\\$`])/g, '\\$1') + '"';
}

/** The hook's answer: the JSON to print, or null for none. */
function decide(env, spiralityDir = SPIRALITY) {
  if (!worksForAnotherProject(env, spiralityDir)) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext:
        'Tracker door: in this pass write every `npm run clickup` as `npm --prefix ' + quoted(spiralityDir)
        + ' run clickup`. A bare `npm run clickup` is refused.',
    },
  };
}

if (require.main === module) {
  const answer = decide(process.env);
  if (answer) process.stdout.write(JSON.stringify(answer));
  process.exit(0);
}

module.exports = { decide };
