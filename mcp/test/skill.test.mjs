// skills/captchakraken/SKILL.md pins exact versions, because a skill hub refuses an unpinned `npx`. Those pins
// are the ones this repository releases together, and they move together.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { PLAYWRIGHT_CORE_VERSION, SOLVER_VERSION } from '../dist/solve.js';

const skill = readFileSync(new URL('../../skills/captchakraken/SKILL.md', import.meta.url), 'utf8');
const mcpReadme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const mcp = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const pins = (doc, name) => [...doc.matchAll(new RegExp(`${name}@([0-9][^\\s\`]*)`, 'g'))].map((m) => m[1]);
// Every page that tells someone what to run. A pin that drifts in any of them installs an older release.
const docs = Object.fromEntries(['skills/captchakraken/SKILL.md', 'mcp/README.md', 'README.md', 'AGENTS.md', 'docs/usage.md']
  .map((file) => [file, readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')]));

test('every MCP install line pins the server this repository releases', () => {
  assert.equal(pins(skill, 'captchakraken-mcp').length, 3);
  for (const [file, doc] of Object.entries(docs)) {
    for (const pin of pins(doc, 'captchakraken-mcp')) assert.equal(pin, mcp.version, file);
  }
});

// The checks above and below read only the pins that are there, so a command that lost its pin would pass them.
test('no command that installs the server or runs a shell solve has lost its pin', () => {
  let installs = 0;
  let solves = 0;
  for (const [file, doc] of Object.entries(docs)) {
    for (const line of doc.split('\n')) {
      if (/ mcp add captchakraken\b/.test(line)) {
        installs += 1;
        assert.match(line, /captchakraken-mcp@\d/, `${file}: ${line}`);
      }
      if (/npx .*captchakraken attach/.test(line)) {
        solves += 1;
        assert.match(line, / captchakraken@\d/, `${file}: ${line}`);
        assert.match(line, / playwright-core@\d/, `${file}: ${line}`);
      }
    }
  }
  assert.ok(installs >= 9, `${installs} install commands found`);
  assert.ok(solves >= 4, `${solves} shell solves found`);
});

test('every shell solve runs the same client and Playwright as solve_captcha', () => {
  assert.deepEqual(pins(skill, 'captchakraken'), [SOLVER_VERSION]);
  for (const [file, doc] of Object.entries(docs)) {
    for (const pin of pins(doc, 'captchakraken')) assert.equal(pin, SOLVER_VERSION, file);
    for (const pin of pins(doc, 'playwright-core')) assert.equal(pin, PLAYWRIGHT_CORE_VERSION, file);
  }
});

test('the skill is versioned as the client it drives, and named as its folder', () => {
  assert.match(skill, new RegExp(`^version: ${SOLVER_VERSION.replace(/\./g, '\\.')}$`, 'm'));
  assert.match(skill, /^name: captchakraken$/m);
});

// Hermes scans a skill before installing it, and a "dangerous" verdict cannot be forced. Its scanner rates any
// mention of Hermes's own config file a critical persistence finding, which blocked this skill outright.
test('the skill never names a Hermes config file, which Hermes blocks as persistence', () => {
  assert.doesNotMatch(skill, /\.hermes\/config\.yaml|\.hermes\/SOUL\.md/);
});

// `hermes mcp add --args` is an argparse list: a value starting with a dash is read as Hermes's own option, and
// `--args -y captchakraken-mcp@…` failed with "unrecognized arguments".
test('no Hermes install line hands --args a dashed value', () => {
  const lines = [skill, mcpReadme].flatMap((doc) => doc.split('\n')).filter((line) => line.includes('hermes mcp add'));
  assert.ok(lines.length >= 2);
  for (const line of lines) assert.doesNotMatch(line, /--args\s+-/, line);
});

test('every pip install of the client names the release', () => {
  const pip = [...skill.matchAll(/pip install "captchakraken[^"]*"/g)].map((m) => m[0]);
  assert.deepEqual(pip, [`pip install "captchakraken[attach]==${SOLVER_VERSION}"`]);
});
