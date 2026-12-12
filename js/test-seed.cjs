// Every test file runs on the same random numbers every time.
//
// The driver is random on purpose: a selection is pressed nearest-first only four times in five, and myuri seeds
// each hand from Math.random. Unseeded, a test that read one draw could fail one run in five and pass on the re-run,
// which says nothing about the code. `node --test` runs each file in its own process, so seeding Math.random from the
// file's name gives each file its own fixed stream. Loaded with --require by `npm test` and `npm run coverage`;
// the Python twin is python/tests/conftest.py.
'use strict';
const path = require('node:path');

let h = 2166136261;
for (const c of path.basename(process.argv[1] || '')) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
let t = h >>> 0;
// mulberry32
Math.random = () => {
  t = (t + 0x6d2b79f5) >>> 0;
  let r = Math.imul(t ^ (t >>> 15), t | 1);
  r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
  return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
};
