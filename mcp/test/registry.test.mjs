// The MCP Registry listing, held to the package it lists. The registry checks `mcpName` against the published
// package.json, and a version that disagrees is refused at publish time, after npm has already taken the release.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const pkg = read('package.json');
const server = read('server.json');

test('the listing names the package, and the package claims the listing', () => {
  assert.equal(pkg.mcpName, server.name);
  assert.deepEqual(server.packages.map((p) => [p.registryType, p.identifier]), [['npm', pkg.name]]);
});

test('the listing is the version being published', () => {
  assert.equal(server.version, pkg.version);
  assert.ok(server.packages.every((p) => p.version === pkg.version));
});

test('the description fits the registry limit of 100 characters', () => {
  assert.ok(server.description.length <= 100, `${server.description.length} characters`);
});
