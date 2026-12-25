// solve_captcha's child process, with `node -e` standing in for `captchakraken attach`. Runs on the built output.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { SOLVER_COMMAND, SOLVER_VERSION, SolveState, Solves, solverCommand } from '../dist/solve.js';

const fake = (script) => new Solves({ bin: process.execPath, args: ['-e', script, '--'] });
const request = { cdpUrl: 'http://127.0.0.1:9222', urlContains: 'login' };

test('a finished solve hands back the one JSON line the solver printed', async () => {
  const solves = fake(`console.error('log lines go to stderr');
    console.log(JSON.stringify({ solved: true, url: 'https://example.com/login', verdicts: [] }));`);
  assert.deepEqual(await solves.solve(request, 5_000),
    { state: SolveState.DONE, answer: { solved: true, url: 'https://example.com/login', verdicts: [] } });
});

test('the solver is told the endpoint and the tab', async () => {
  const solves = fake('console.log(JSON.stringify({ solved: true, url: process.argv.slice(1).join(" ") }))');
  const outcome = await solves.solve(request, 5_000);
  assert.equal(outcome.answer.url, '--cdp=http://127.0.0.1:9222 --url-contains=login');
});

test('a tab hint that starts with a dash reaches the solver as a value, not an option', async () => {
  const solves = fake(`const { values } = require('util').parseArgs({ args: process.argv.slice(1), strict: true,
      options: { cdp: { type: 'string' }, 'url-contains': { type: 'string' } } });
    console.log(JSON.stringify({ solved: true, url: values['url-contains'] }));`);
  const outcome = await solves.solve({ cdpUrl: request.cdpUrl, urlContains: '--checkout' }, 5_000);
  assert.equal(outcome.answer.url, '--checkout');
});

test('a slow solve answers RUNNING, and the same request resumes it instead of starting another', async () => {
  const starts = join(mkdtempSync(join(tmpdir(), 'ck-solve-')), 'starts');
  writeFileSync(starts, ''); // read before either solver may have started
  const solves = fake(`require('fs').appendFileSync(${JSON.stringify(starts)}, 'x');
    setTimeout(() => console.log(JSON.stringify({ solved: true, url: 'u' })), 400);`);
  assert.deepEqual(await solves.solve(request, 20), { state: SolveState.RUNNING });
  const resumed = await solves.solve(request, 5_000);
  assert.equal(resumed.state, SolveState.DONE);
  assert.equal(readFileSync(starts, 'utf8'), 'x', 'one solve, not two');
});

test('an answer that lands between two calls is kept for the next one, then forgotten', async () => {
  const starts = join(mkdtempSync(join(tmpdir(), 'ck-solve-')), 'starts');
  writeFileSync(starts, ''); // read before either solver may have started
  const solves = fake(`require('fs').appendFileSync(${JSON.stringify(starts)}, 'x');
    setTimeout(() => console.log(JSON.stringify({ solved: true, url: 'u' })), 100);`);
  assert.equal((await solves.solve(request, 10)).state, SolveState.RUNNING);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal((await solves.solve(request, 10)).state, SolveState.DONE);
  assert.equal((await solves.solve(request, 5_000)).state, SolveState.DONE);
  assert.equal(readFileSync(starts, 'utf8'), 'xx', 'a collected answer is not handed out twice');
});

test('a solver that dies without an answer says so, with what it printed', async () => {
  const outcome = await fake("console.error('Python 3.11 or newer is needed'); process.exit(1)").solve(request, 5_000);
  assert.equal(outcome.answer.solved, false);
  assert.match(outcome.answer.error, /exited 1 without an answer[\s\S]*Python 3\.11 or newer is needed/);
});

test('a solver that cannot start is a failed solve, not a crashed server', async () => {
  const outcome = await new Solves({ bin: 'captchakraken-no-such-binary', args: [] }).solve(request, 5_000);
  assert.equal(outcome.answer.solved, false);
  assert.match(outcome.answer.error, /Could not start the solver/);
});

test('the solver it runs is the client released beside it', () => {
  const client = JSON.parse(readFileSync(new URL('../../js/package.json', import.meta.url), 'utf8'));
  assert.equal(SOLVER_VERSION, client.version);
  assert.ok(SOLVER_COMMAND.args.includes(`captchakraken@${client.version}`));
});

test('a second solve in a browser that is busy is refused, not started beside the first', async () => {
  const starts = join(mkdtempSync(join(tmpdir(), 'ck-solve-')), 'starts');
  writeFileSync(starts, ''); // read before either solver may have started
  const solves = fake(`require('fs').appendFileSync(${JSON.stringify(starts)}, 'x');
    setTimeout(() => console.log(JSON.stringify({ solved: true, url: 'u' })), 300);`);
  assert.equal((await solves.solve(request, 10)).state, SolveState.RUNNING);
  const other = await solves.solve({ cdpUrl: request.cdpUrl, urlContains: 'checkout' }, 10);
  assert.equal(other.answer.solved, false);
  assert.match(other.answer.error, /already running in this browser \(url_contains "login"\)/);
  // Another browser starts its own solve while the first is still running.
  assert.equal((await solves.solve({ cdpUrl: 'http://127.0.0.1:9333' }, 10)).state, SolveState.RUNNING,
    'another browser is not refused');
  const deadline = Date.now() + 5_000;
  while (readFileSync(starts, 'utf8').length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.equal(readFileSync(starts, 'utf8'), 'xx', 'the busy browser got one solver, the other browser its own');
  assert.equal((await solves.solve(request, 5_000)).state, SolveState.DONE);
  assert.equal((await solves.solve({ cdpUrl: 'http://127.0.0.1:9333' }, 5_000)).state, SolveState.DONE);
});

test('on Windows the solver is npm run by this Node, not the npx shim spawn cannot start without a shell', () => {
  const command = solverCommand('win32', 'C:\\Program Files\\nodejs\\node.exe');
  assert.equal(command.bin, 'C:\\Program Files\\nodejs\\node.exe');
  assert.match(command.args[0], /nodejs[\\/]node_modules[\\/]npm[\\/]bin[\\/]npx-cli\.js$/);
  assert.deepEqual(command.args.slice(1), solverCommand('linux').args);
  assert.equal(solverCommand('darwin').bin, 'npx');
});
