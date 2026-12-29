// macOS ships Python 3.9 and the engine needs 3.11: `npx captchakraken fetch` has to bring its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const SETUP = path.resolve(__dirname, '..', 'scripts', 'setup-python.js');

/** Runs setup in an empty package on a machine whose `python3` answers `newEnough`; uv and the venv only log. */
function setUp(newEnough: boolean): string[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-python-'));
  const [bin, state, pkg, log] = ['bin', 'state', 'pkg', 'log'].map((n) => path.join(root, n));
  const script = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  const makeVenv = `for a; do v=$a; done; mkdir -p "$v/bin"; printf '#!/bin/sh\\necho "venv $*" >> ${log}\\n' > "$v/bin/python"; chmod +x "$v/bin/python"`;
  // `python` too: a machine may have a real one further down the PATH.
  for (const name of ['python3', 'python']) script(path.join(bin, name), `[ "$1" = -c ] && exit ${newEnough ? 0 : 1}\necho "python3 $*" >> ${log}\n${makeVenv}`);
  const uv = /const UV_VERSION = '([^']+)'/.exec(fs.readFileSync(SETUP, 'utf8'))![1];
  script(path.join(state, `uv-${uv}`, 'uv'), `echo "uv $*" >> ${log}\n${makeVenv}`);
  fs.mkdirSync(path.join(pkg, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(pkg, 'python'));
  fs.copyFileSync(SETUP, path.join(pkg, 'scripts', 'setup-python.js'));
  fs.writeFileSync(path.join(pkg, 'package.json'), '{"version":"1.0.0"}');
  fs.writeFileSync(path.join(pkg, 'python', 'pyproject.toml'), '');
  const done = spawnSync(process.execPath, [path.join(pkg, 'scripts', 'setup-python.js')], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, CAPTCHA_KRAKEN_STATE_DIR: state, CAPTCHA_KRAKEN_PYTHON_SETUP_STRICT: '1' },
  });
  assert.equal(done.status, 0, done.stderr);
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  fs.rmSync(root, { recursive: true });
  return lines;
}

const skip = process.platform === 'win32' ? 'shell scripts stand in for Python' : false;

test('a Python that is too old is passed over for one uv installs', { skip }, () => {
  const [made, , installed] = setUp(false);
  assert.match(made, /^uv venv --seed --managed-python --python 3\.12 /);
  assert.match(installed, /pip install captchakraken==1\.0\.0/);
});

test('a Python that is new enough is used, and nothing is downloaded', { skip }, () => {
  const lines = setUp(true);
  assert.match(lines[0], /^python3 -m venv /);
  assert.ok(!lines.some((l) => l.startsWith('uv ')));
});
