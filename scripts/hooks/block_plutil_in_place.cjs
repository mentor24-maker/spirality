#!/usr/bin/env node
'use strict';

/**
 * Claude Code PreToolUse hook (Bash): refuse a `plutil` command that writes
 * over the file it was given (SP-571, DOCTRINE 6.27).
 *
 * `plutil -convert <format>`, and `plutil -extract <key> <format>` with any
 * format but `raw`, write their output over the input unless `-o` names where
 * it goes. A review lane did that to a launch file while only looking at it,
 * and WaveCenter's reviews were down for three hours two days later.
 *
 * It runs in every session, lane or hand-run: the risk is the same for both.
 * It reads the command's words as a shell would split them, and reads again
 * inside any quoted string that mentions plutil (`ssh host '...'`,
 * `bash -c "..."`), so prose that spells the whole command out is refused too.
 * A script that runs plutil gets round it: it reads command text only.
 */

/** Output formats of `plutil`; a `$variable` may hold any of them. */
const WRITING_FORMATS = /^(?:xml1|binary1|json|swift|objc)$|\$/;

/** `$(which plutil)`, `` `command -v plutil` `` and the like, spelled plainly. */
function plainLookups(command) {
  return command
    .replace(/\$\(\s*(?:which|whence|command\s+-[vV]|type\s+-[pPa])\s+(?:-\S+\s+)*["']?([^\s"')]*?)["']?\s*\)/g, '$1')
    .replace(/`\s*(?:which|whence|command\s+-[vV]|type\s+-[pPa])\s+(?:-\S+\s+)*["']?([^\s"'`]*?)["']?\s*`/g, '$1');
}

/**
 * The command as simple commands, each a list of words with its quotes taken
 * off, plus the text of every quoted string. A quote with no partner (an
 * apostrophe in a here-document) is an ordinary character.
 */
function split(command) {
  const text = command
    .replace(/\\\r?\n/g, ' ')
    .replace(/\d*>&(?:\d+|-)?|&>>?/g, ' ');
  const commands = [[]];
  const quoted = [];
  let word = '';
  const endWord = () => { if (word) commands[commands.length - 1].push(word); word = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      let inner = '';
      while (j < text.length && text[j] !== c) {
        if (c === '"' && text[j] === '\\' && /["\\$`]/.test(text[j + 1] || '')) j++;
        inner += text[j++];
      }
      if (j < text.length) {
        word += inner;
        quoted.push(inner);
        i = j;
        continue;
      }
      word += c;
    } else if (c === '\\') {
      word += text[++i] || '';
    } else if (/[;&|\n()`]/.test(c)) {
      endWord();
      commands.push([]);
    } else if (/[\s<>]/.test(c)) {
      endWord();
    } else {
      word += c;
    }
  }
  endWord();
  return { commands, quoted };
}

/** `-extract` or `-convert` when these words run plutil writing in place. */
function writesInPlace(words) {
  for (let i = 0; i < words.length; i++) {
    if (!/(?:^|\/)plutil$/.test(words[i])) continue;
    const args = words.slice(i + 1);
    if (args.includes('-o')) continue;
    const convert = args.indexOf('-convert');
    if (convert !== -1 && WRITING_FORMATS.test(args[convert + 1] || '')) return '-convert';
    const extract = args.indexOf('-extract');
    if (extract !== -1 && WRITING_FORMATS.test(args[extract + 2] || '')) return '-extract';
  }
  return null;
}

/** The plutil verb that makes this command write in place, or null. */
function refusal(command) {
  if (typeof command !== 'string' || !command) return null;
  const { commands, quoted } = split(plainLookups(command));
  for (const words of commands) {
    const verb = writesInPlace(words);
    if (verb) return verb;
  }
  for (const inner of quoted) {
    if (!/\s/.test(inner) || !inner.includes('-')) continue;
    const verb = refusal(inner);
    if (verb) return verb;
  }
  return null;
}

/** The hook's answer for one payload: a refusal line, or null to let it run. */
function decide(payload) {
  if (!payload || payload.tool_name !== 'Bash') return null;
  const verb = refusal((payload.tool_input || {}).command);
  return verb
    ? `Refused (DOCTRINE 6.27): \`plutil ${verb}\` without \`-o\` writes over the file it reads. `
      + 'To look, use `plutil -p <file>` or `plutil -extract <key> <format> -o - <file>`. '
      + 'If this was only text mentioning the command, write it to a file with the Write tool instead.'
    : null;
}

function main(stdin) {
  let payload;
  try { payload = JSON.parse(stdin); } catch { process.exit(0); }
  const why = decide(payload);
  if (why) {
    process.stderr.write(why + '\n');
    process.exit(2);
  }
  process.exit(0);
}

if (require.main === module) {
  let stdin = '';
  process.stdin.on('data', (c) => { stdin += c; });
  process.stdin.on('end', () => main(stdin));
}

module.exports = { refusal, decide };
