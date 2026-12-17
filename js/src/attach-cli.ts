import { parseArgs } from 'node:util';

import { solveOverCdp } from './attach';
import { CaptchaKrakenAPIError } from './errors';

export const ATTACH_USAGE = `usage: captchakraken attach --cdp <url> [--url-contains <text>]

Attach to a running Chromium, solve the captcha in one of its tabs, and detach.
  --cdp           the browser's DevTools endpoint: http://127.0.0.1:9222, or a ws:// or wss:// URL
  --url-contains  solve in the tab whose URL contains this (needed when several tabs are open)

Prints one line of JSON. Exit status: 0 solved, 1 not solved, 3 the API refused.`;

export interface AttachArgs {
  cdp: string;
  urlContains?: string;
}

/** Python's CLI exit codes (contract.json `cli.exit_codes`), so a caller reads both ports' `attach` the same way. */
export enum AttachExit {
  OK = 0,
  FAILURE = 1,
  API_ERROR = 3,
}

export function parseAttachArgs(argv: string[]): AttachArgs | 'help' {
  const { values } = parseArgs({
    args: argv,
    options: { cdp: { type: 'string' }, 'url-contains': { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    strict: true,
  });
  if (values.help) return 'help';
  if (!values.cdp) throw new Error('--cdp is required.');
  return { cdp: values.cdp, urlContains: values['url-contains'] };
}

/** Stdout carries exactly one JSON line, the same in both ports, so the solver's progress log goes to stderr for the length of the run. */
export async function runAttach(argv: string[]): Promise<AttachExit> {
  const log = console.log;
  console.log = console.error;
  const print = (value: object) => process.stdout.write(`${JSON.stringify(value)}\n`);
  try {
    const args = parseAttachArgs(argv);
    if (args === 'help') {
      process.stdout.write(`${ATTACH_USAGE}\n`);
      return AttachExit.OK;
    }
    const { url, result } = await solveOverCdp(args.cdp, { urlContains: args.urlContains });
    print({ solved: result.isSolved, url, verdicts: result.verdicts });
    return result.isSolved ? AttachExit.OK : AttachExit.FAILURE;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof CaptchaKrakenAPIError) {
      print({ solved: false, error: message, code: error.code ?? null, resolutionUrl: error.resolutionUrl ?? null });
      return AttachExit.API_ERROR;
    }
    print({ solved: false, error: message });
    return AttachExit.FAILURE;
  } finally {
    console.log = log;
  }
}
