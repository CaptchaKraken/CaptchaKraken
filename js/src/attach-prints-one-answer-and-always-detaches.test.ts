// What `captchakraken attach` promises a caller that reads its stdout (the MCP server, a shell, an agent): exactly
// one JSON line there, whatever goes wrong, and a browser that is never left attached. No real browser: a stand-in
// `playwright-core` is served to `attach.ts` through the module loader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Module from 'node:module';

import { solveOverCdp } from './attach';
import { AttachExit, runAttach } from './attach-cli';
import { CaptchaKrakenSolver } from './solver';

type Loader = (request: string, parent: unknown, isMain: boolean) => unknown;
const loader = Module as unknown as { _load: Loader };

/** Serve `playwright-core` from `make` for the length of `body`, whether or not the real one is installed. */
async function withPlaywright<T>(make: () => unknown, body: () => Promise<T>): Promise<T> {
  const real = loader._load;
  loader._load = (request, parent, isMain) => (request === 'playwright-core' ? make() : real(request, parent, isMain));
  try {
    return await body();
  } finally {
    loader._load = real;
  }
}

/** A browser with these tabs, which records what was asked of it. */
function browser(urls: string[]) {
  const seen = { connectedTo: '', closed: 0 };
  const pages = urls.map((url) => ({ url: () => url }));
  const chromium = {
    connectOverCDP: async (endpoint: string) => {
      seen.connectedTo = endpoint;
      return { contexts: () => [{ pages: () => pages }], close: async () => { seen.closed += 1; } };
    },
  };
  return { seen, playwright: () => ({ chromium }) };
}

async function captured<T>(body: () => Promise<T>): Promise<{ value: T; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  const error = console.error;
  // Late, as a full pipe is: a caller that does not wait for its write has returned before the line is out.
  process.stdout.write = ((chunk: string, done?: () => void) => {
    setTimeout(() => { out.push(String(chunk)); done?.(); }, 5);
    return false;
  }) as typeof process.stdout.write;
  console.error = (...args: unknown[]) => { err.push(args.join(' ')); };
  try {
    const value = await body();
    return { value, stdout: out.join(''), stderr: err.join('\n') };
  } finally {
    process.stdout.write = write;
    console.error = error;
  }
}

test('a browser whose tab cannot be picked is still detached', async () => {
  const fake = browser(['https://a.test/', 'https://b.test/']);
  await withPlaywright(fake.playwright, async () => {
    await assert.rejects(solveOverCdp('http://127.0.0.1:9222'), /2 tabs open/);
  });
  assert.equal(fake.seen.connectedTo, 'http://127.0.0.1:9222');
  assert.equal(fake.seen.closed, 1);
});

test('without playwright-core, attaching says how to install it', async () => {
  const missing = () => { throw Object.assign(new Error("Cannot find module 'playwright-core'"), { code: 'MODULE_NOT_FOUND' }); };
  await withPlaywright(missing, async () => {
    await assert.rejects(solveOverCdp('http://127.0.0.1:9222'), /npm install playwright-core/);
  });
});

test('a failed attach is exactly one JSON line on stdout, and exit 1', async () => {
  const fake = browser([]);
  const { value, stdout } = await withPlaywright(fake.playwright, () => captured(() => runAttach(['--cdp', 'http://127.0.0.1:9222'])));
  assert.equal(value, AttachExit.FAILURE);
  const lines = stdout.trim().split('\n');
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0]), { solved: false, error: 'The browser has no open tabs.' });
});

test('a solved attach names the tab without its credentials, query or fragment', async () => {
  const fake = browser(['https://user:pw@shop.example/cart?session=SECRET#SECRET']);
  const { solve } = CaptchaKrakenSolver.prototype;
  CaptchaKrakenSolver.prototype.solve = (async () => ({ isSolved: true, verdicts: [] })) as unknown as typeof solve;
  try {
    const { value, stdout } = await withPlaywright(fake.playwright, () => captured(() => runAttach(['--cdp', 'http://127.0.0.1:9222'])));
    assert.equal(value, AttachExit.OK);
    assert.deepEqual(JSON.parse(stdout), { solved: true, url: 'https://shop.example/cart', verdicts: [] });
  } finally {
    CaptchaKrakenSolver.prototype.solve = solve;
  }
});

test("the solver's log goes to stderr during an attach, and console.log is itself again after", async () => {
  const log = console.log;
  const chromium = {
    connectOverCDP: async () => {
      console.log('the solver talking');
      throw new Error('connect ECONNREFUSED 127.0.0.1:9');
    },
  };
  const { stdout, stderr } = await withPlaywright(() => ({ chromium }), () => captured(() => runAttach(['--cdp', 'http://127.0.0.1:9'])));
  assert.doesNotMatch(stdout, /the solver talking/);
  assert.match(stderr, /the solver talking/);
  assert.equal(console.log, log);
});

test("the bin's first-run setup prints to stderr, so stdout carries only the answer", () => {
  // The real bin in a package of its own whose setup script is a stand-in: it chatters as pip does, installs nothing,
  // and the bin then reports the missing engine. A first `npx` run once printed pip's progress ahead of the JSON.
  const root = mkdtempSync(join(tmpdir(), 'ck-bin-'));
  mkdirSync(join(root, 'bin'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(resolve(__dirname, '..', 'bin', 'captchakraken.js'), join(root, 'bin', 'captchakraken.js'));
  writeFileSync(join(root, 'scripts', 'setup-python.js'), "console.log('Collecting numpy==2.3.5');\n");
  const run = spawnSync(process.execPath, [join(root, 'bin', 'captchakraken.js'), 'attach', '--cdp', 'http://127.0.0.1:9'],
    { encoding: 'utf8' });
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /Collecting numpy==2\.3\.5/);
  assert.notEqual(run.status, 0);
});
