const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// uv installs a Python of its own where the machine has none new enough: macOS ships 3.9, and Debian leaves out venv.
const UV_VERSION = '0.14.0';
const UV = {
  'darwin-arm64': ['uv-aarch64-apple-darwin.tar.gz', '9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1'],
  'darwin-x64': ['uv-x86_64-apple-darwin.tar.gz', '07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45'],
  'linux-arm64': ['uv-aarch64-unknown-linux-gnu.tar.gz', '8c02faed8eca1fba99194a9ee56c4795ff78d894bb28559cc2898257d7a88fef'],
  'linux-x64': ['uv-x86_64-unknown-linux-gnu.tar.gz', '5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9'],
  'win32-x64': ['uv-x86_64-pc-windows-msvc.zip', '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f'],
};
const PYTHON_VERSION = '3.12';

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

function venvPython(venvDir) {
  const candidates = [
    path.join(venvDir, 'bin', 'python'),
    path.join(venvDir, 'bin', 'python3'),
    path.join(venvDir, 'Scripts', 'python.exe'),
    path.join(venvDir, 'Scripts', 'python'),
  ];
  for (const c of candidates) if (exists(c)) return c;
  return null;
}

/** Whether this Python can hold the engine: 3.11 or newer, with the modules a virtual environment needs. */
function usable(python) {
  const check = 'import sys, venv, ensurepip; sys.exit(sys.version_info < (3, 11))';
  return spawnSync(python, ['-c', check], { stdio: 'ignore' }).status === 0;
}

/** The machine's Python, or null when it has none the engine runs on. */
function systemPython() {
  if (process.env.CAPTCHA_KRAKEN_PYTHON) return process.env.CAPTCHA_KRAKEN_PYTHON;
  return ['python3', 'python'].find(usable) || null;
}

/** Outside node_modules: the serving stack `fetch` installs is built on this Python, and npx empties its cache. */
function stateDir() {
  return path.resolve(process.env.CAPTCHA_KRAKEN_STATE_DIR || path.join(os.homedir(), '.captchakraken'));
}

async function downloadUv() {
  const [asset, sha256] = UV[`${process.platform}-${process.arch}`] || [];
  if (!asset) throw new Error(`No Python 3.11 or newer was found, and there is none to download for ${process.platform} ${process.arch}`);
  const dir = path.join(stateDir(), `uv-${UV_VERSION}`);
  const binary = () => {
    const name = process.platform === 'win32' ? 'uv.exe' : 'uv';
    return [path.join(dir, name), path.join(dir, asset.replace(/\.(tar\.gz|zip)$/, ''), name)].find(exists);
  };
  if (binary()) return binary();
  const url = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${asset}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const got = crypto.createHash('sha256').update(bytes).digest('hex');
  if (got !== sha256) throw new Error(`${asset} has sha256 ${got}, not the ${sha256} this release pins`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, asset), bytes);
  // Windows' own tar reads a zip; the one Git puts on the PATH does not.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  run(tar, ['-xf', asset], { cwd: dir });
  return binary();
}

async function createVenv(venvDir, cwd) {
  const python = systemPython();
  if (python) {
    console.log(`[CaptchaKraken] Creating venv at ${venvDir} using ${python}...`);
    return run(python, ['-m', 'venv', venvDir], { cwd });
  }
  console.log(`[CaptchaKraken] No Python 3.11 or newer here; installing Python ${PYTHON_VERSION} into ${stateDir()}...`);
  const env = { ...process.env, UV_PYTHON_INSTALL_DIR: path.join(stateDir(), 'python') };
  run(await downloadUv(), ['venv', '--seed', '--managed-python', '--python', PYTHON_VERSION, venvDir], { cwd, env });
}

async function main() {
  if (process.env.CAPTCHA_KRAKEN_SKIP_PYTHON_SETUP === '1') {
    console.log('[CaptchaKraken] Skipping python setup (CAPTCHA_KRAKEN_SKIP_PYTHON_SETUP=1).');
    return;
  }

  const pkgRoot = path.resolve(__dirname, '..');
  const cliRoot = path.join(pkgRoot, 'python');
  const venvDir = path.join(cliRoot, '.venv');

  if (!exists(path.join(cliRoot, 'pyproject.toml'))) {
    console.log(`[CaptchaKraken] No bundled python engine found at ${cliRoot}; skipping python setup.`);
    return;
  }

  let py = venvPython(venvDir);
  if (py && !usable(py)) {
    fs.rmSync(venvDir, { recursive: true, force: true });
    py = null;
  }
  if (py) {
    console.log(`[CaptchaKraken] Found existing venv python at ${py}; ensuring package is installed...`);
  } else {
    await createVenv(venvDir, cliRoot);
    py = venvPython(venvDir);
    if (!py) {
      throw new Error('[CaptchaKraken] Failed to locate venv python after venv creation.');
    }
    console.log('[CaptchaKraken] Upgrading pip/setuptools/wheel...');
    run(py, ['-m', 'pip', 'install', '--upgrade', 'pip', 'setuptools', 'wheel'], { cwd: cliRoot });
  }

  const pkgVersion = require(path.join(pkgRoot, 'package.json')).version;
  try {
    console.log(`[CaptchaKraken] Installing captchakraken==${pkgVersion} from PyPI...`);
    run(py, ['-m', 'pip', 'install', `captchakraken==${pkgVersion}`]);
  } catch (err) {
    console.warn(
      `[CaptchaKraken] PyPI install failed (${err && err.message ? err.message : err}); ` +
      'falling back to the bundled source tree.',
    );
    run(py, ['-m', 'pip', 'install', '.'], { cwd: cliRoot });
  }

  console.log('[CaptchaKraken] Python environment ready.');
}

main().catch((err) => {
  const strict = process.env.CAPTCHA_KRAKEN_PYTHON_SETUP_STRICT === '1';
  console.warn('[CaptchaKraken] Python setup failed during postinstall.');
  console.warn('Reason:', err && err.message ? err.message : String(err));
  console.warn(
    'You can re-run setup later, or skip it entirely with CAPTCHA_KRAKEN_SKIP_PYTHON_SETUP=1.\n' +
    '- Ensure you have Python 3.11 or newer installed\n' +
    '- Optionally set CAPTCHA_KRAKEN_PYTHON=/path/to/python3\n' +
    '- If you want the install to fail on setup errors, set CAPTCHA_KRAKEN_PYTHON_SETUP_STRICT=1'
  );
  if (strict) process.exit(1);
});

