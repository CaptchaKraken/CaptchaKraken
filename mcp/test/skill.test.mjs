// skills/captchakraken/SKILL.md pins exact versions, because a skill hub refuses an unpinned `npx`. Those pins
// are the ones this repository releases together, and they move together.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { PLAYWRIGHT_CORE_VERSION, SOLVER_VERSION } from '../dist/solve.js';

const skill = readFileSync(new URL('../../skills/captchakraken/SKILL.md', import.meta.url), 'utf8');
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
