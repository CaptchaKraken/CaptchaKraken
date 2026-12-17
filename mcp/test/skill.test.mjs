// skills/captchakraken/SKILL.md pins exact versions, because a skill hub refuses an unpinned `npx`. Those pins
// are the ones this repository releases together, and they move together.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { PLAYWRIGHT_CORE_VERSION, SOLVER_VERSION } from '../dist/solve.js';

const skill = readFileSync(new URL('../../skills/captchakraken/SKILL.md', import.meta.url), 'utf8');
const mcpReadme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const mcp = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const pins = (name) => [...skill.matchAll(new RegExp(`${name}@([0-9][^\\s\`]*)`, 'g'))].map((m) => m[1]);

test('every MCP install line pins the server this repository releases', () => {
  assert.equal(pins('captchakraken-mcp').length, 3);
  assert.deepEqual([...new Set(pins('captchakraken-mcp'))], [mcp.version]);
});

test('the shell solve runs the same client and Playwright as solve_captcha', () => {
  assert.deepEqual(pins('captchakraken'), [SOLVER_VERSION]);
  assert.deepEqual(pins('playwright-core'), [PLAYWRIGHT_CORE_VERSION]);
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
