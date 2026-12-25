#!/usr/bin/env node
// `npx captchakraken fetch`, `start`, `stop`, `demo`: the Python engine's command, from its bundled environment.
// `attach` is the driver's own, but it needs the engine too: the solver shells out to it.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const python = path.join(root, 'python', '.venv', 'bin', 'python');
const windowsPython = path.join(root, 'python', '.venv', 'Scripts', 'python.exe');

function engine() {
  return [python, windowsPython].find((p) => fs.existsSync(p));
}

// A package manager that skips install scripts leaves the environment for now.
if (!engine()) {
  // Its progress goes to stderr: a command's stdout is its answer, and `attach` promises exactly one JSON line there.
  spawnSync(process.execPath, [path.join(root, 'scripts', 'setup-python.js')], { stdio: ['inherit', 2, 'inherit'] });
}
const found = engine();
if (!found) {
  console.error('[captchakraken] The Python engine is not installed. This needs Python 3.10 or newer.');
  process.exit(1);
}
// `attach` drives a browser, which is the TypeScript driver's job; every other command is the engine's.
if (process.argv[2] === 'attach') {
  require('../dist/attach-cli').runAttach(process.argv.slice(3)).then((code) => process.exit(code));
} else {
  const { status, signal } = spawnSync(found, ['-m', 'captchakraken.cli', ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(status ?? (signal ? 1 : 0));
}
