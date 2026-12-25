/**
 * `solve_captcha` runs the solver as a child process, never in this one: the solver logs to stdout, which is this
 * server's MCP transport, and installing it pulls a Python engine the account tools have no need of. The child is
 * `captchakraken attach`, the same command a person runs, at versions pinned here; see TRIBAL_KNOWLEDGE.md.
 */
import { spawn } from 'node:child_process';
import { win32 } from 'node:path';

/** The release of the `captchakraken` client that `solve_captcha` runs. A test holds it to js/package.json. */
export const SOLVER_VERSION = '5.4.0';
/** Playwright's protocol client, which attaches to the caller's browser. It ships no browser. */
export const PLAYWRIGHT_CORE_VERSION = '1.66.0';

export interface Command {
  bin: string;
  args: readonly string[];
}

const NPX_ARGS = ['--yes', '-p', `captchakraken@${SOLVER_VERSION}`, '-p', `playwright-core@${PLAYWRIGHT_CORE_VERSION}`,
  'captchakraken', 'attach'];

/**
 * `npx` itself everywhere but Windows, where it is a `.cmd` shim that `spawn` cannot start without a shell, and a
 * shell would read the caller's URL as shell syntax. There it is npm's own entry script, run by this Node, from the
 * `node_modules\npm` the Windows installer puts beside `node.exe`.
 */
export function solverCommand(platform: NodeJS.Platform = process.platform, execPath = process.execPath): Command {
  if (platform !== 'win32') return { bin: 'npx', args: NPX_ARGS };
  return { bin: execPath, args: [win32.join(win32.dirname(execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js'), ...NPX_ARGS] };
}

export const SOLVER_COMMAND: Command = solverCommand();

/** What `captchakraken attach` prints: one JSON line, the same from both ports. */
export interface AttachAnswer {
  solved: boolean;
  url?: string;
  verdicts?: { vendor: string; verdict: string }[];
  error?: string;
  code?: string | null;
  resolutionUrl?: string | null;
}

export const SolveState = { DONE: 'done', RUNNING: 'running' } as const;
export type SolveState = (typeof SolveState)[keyof typeof SolveState];

export type SolveOutcome = { state: typeof SolveState.DONE; answer: AttachAnswer } | { state: typeof SolveState.RUNNING };

export interface SolveRequest {
  cdpUrl: string;
  urlContains?: string | undefined;
}

/** Enough of the child's stderr to say why it died when it printed no answer. */
const STDERR_TAIL_CHARS = 2_000;

function attach(command: Command, request: SolveRequest): Promise<AttachAnswer> {
  // Joined with `=`, so a hint that starts with a dash is still read as the value and not as an option.
  const args = [...command.args, `--cdp=${request.cdpUrl}`,
    ...(request.urlContains === undefined ? [] : [`--url-contains=${request.urlContains}`])];
  return new Promise((resolve) => {
    const child = spawn(command.bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL_CHARS); });
    child.on('error', (error) => resolve({ solved: false, error: `Could not start the solver: ${error.message}` }));
    child.on('close', (code) => {
      const line = stdout.trim().split('\n').pop() ?? '';
      try {
        resolve(JSON.parse(line) as AttachAnswer);
      } catch {
        resolve({ solved: false, error: `The solver exited ${code} without an answer. Its last output:\n${stderr.trim()}` });
      }
    });
  });
}

/**
 * One solve per browser at a time, waited on for at most `waitMs`. Two solves in one browser could act on the same
 * tab at once, whatever their hints say, so a second request while one runs is refused, not started. A first run
 * installs the solver, which takes longer than a common 60 s MCP client timeout, so a slow solve returns RUNNING and
 * the same request resumes it: the sign-in tool's pattern, for the same reason.
 */
export class Solves {
  private readonly running = new Map<string, { urlContains: string | undefined; job: Promise<AttachAnswer> }>();

  constructor(private readonly command: Command = SOLVER_COMMAND) {}

  async solve(request: SolveRequest, waitMs: number): Promise<SolveOutcome> {
    let entry = this.running.get(request.cdpUrl);
    if (entry && entry.urlContains !== request.urlContains) {
      const hint = entry.urlContains === undefined ? 'no url_contains' : `url_contains "${entry.urlContains}"`;
      return { state: SolveState.DONE, answer: { solved: false, error:
        `Another solve is already running in this browser (${hint}). Call solve_captcha with those same arguments ` +
        'to wait for it before starting another.' } };
    }
    if (!entry) {
      entry = { urlContains: request.urlContains, job: attach(this.command, request) };
      this.running.set(request.cdpUrl, entry);
    }
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
    const answer = await Promise.race([entry.job, waited]).finally(() => clearTimeout(timer));
    if (answer === null) return { state: SolveState.RUNNING };
    // Forgotten only once an answer is handed back, so one that lands between two calls is not lost to a fresh solve.
    this.running.delete(request.cdpUrl);
    return { state: SolveState.DONE, answer };
  }
}
