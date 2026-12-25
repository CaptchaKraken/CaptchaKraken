import { CaptchaKrakenSolver } from './solver';
import type { Page } from './playwright-types';
import type { CaptchaKrakenConfig, SolveResult } from './types';

/** A tab of a browser someone else is driving: an agent's, an automation platform's, or a remote browser service's. */
export interface AttachedTab {
  url(): string;
}

export interface AttachOptions {
  /** Solve in the tab whose URL contains this. Needed when the browser has more than one tab open. */
  urlContains?: string;
  /** Passed to the solver unchanged. */
  solver?: CaptchaKrakenConfig;
}

export interface AttachResult {
  /** The whole URL of the tab that was solved, query included. */
  url: string;
  result: SolveResult;
}

interface CdpBrowser {
  contexts(): { pages(): (Page & AttachedTab)[] }[];
  close(): Promise<void>;
}

interface CdpConnector {
  connectOverCDP(endpointURL: string): Promise<CdpBrowser>;
}

/** These carry a document or a script in the URL itself, so nothing past the scheme is shown. */
const INLINE_SCHEMES = /^(data|javascript|blob):/i;

/**
 * A tab as an error or `attach`'s answer shows it: scheme, host and path. Credentials, query strings and fragments
 * carry session ids and tokens, and the tabs listed may be ones the caller never opened (an agent attached to a
 * person's own browser).
 */
export function shownUrl(url: string): string {
  const inline = INLINE_SCHEMES.exec(url);
  if (inline) return `${inline[0].toLowerCase()}[hidden]`;
  try {
    const parsed = new URL(url);
    return parsed.host ? `${parsed.protocol}//${parsed.host}${parsed.pathname}` : `${parsed.protocol}${parsed.pathname}`;
  } catch {
    return url.split(/[?#]/)[0].replace(/\/\/[^/]*@/, '//');
  }
}

/** The one tab to solve in. Ambiguity is an error, never a guess: a click in the wrong tab is a click on someone's page. */
export function pickTab<T extends AttachedTab>(tabs: T[], urlContains?: string): T {
  if (tabs.length === 0) throw new Error('The browser has no open tabs.');
  const candidates = urlContains === undefined ? tabs : tabs.filter((tab) => tab.url().includes(urlContains));
  if (candidates.length === 1) return candidates[0];
  const open = tabs.map((tab) => shownUrl(tab.url())).join(', ');
  if (candidates.length === 0) throw new Error(`No open tab's URL contains "${urlContains}". Open tabs: ${open}.`);
  throw new Error(urlContains === undefined
    ? `The browser has ${tabs.length} tabs open; pass part of the URL of the one to solve (urlContains, url_contains or --url-contains). Open tabs: ${open}.`
    : `${candidates.length} tabs' URLs contain "${urlContains}"; pass a longer part of its URL. Open tabs: ${open}.`);
}

function chromium(): CdpConnector {
  try {
    // playwright-core is an optional peer: only a caller that attaches over CDP needs it, and it ships no browser.
    return (require('playwright-core') as { chromium: CdpConnector }).chromium;
  } catch {
    throw new Error('Attaching to a running browser needs playwright-core: `npm install playwright-core`.');
  }
}

/**
 * Attach to a Chromium that is already running, solve the captcha in one of its tabs, and detach.
 *
 * `cdpUrl` is the browser's DevTools endpoint: `http://127.0.0.1:9222` for a browser started with
 * `--remote-debugging-port=9222`, or the `ws://`/`wss://` URL a remote browser service gives you. Detaching leaves the
 * browser and its tabs open and clears nothing, so the caller carries on from the solved page.
 */
export async function solveOverCdp(cdpUrl: string, options: AttachOptions = {}): Promise<AttachResult> {
  const browser = await chromium().connectOverCDP(cdpUrl);
  try {
    const tab = pickTab(browser.contexts().flatMap((context) => context.pages()), options.urlContains);
    const result = await new CaptchaKrakenSolver(options.solver).solve(tab);
    if (!result) throw new Error('The solver returned no result.');
    return { url: tab.url(), result };
  } finally {
    // On a CDP connection close() disconnects; it does not close the browser or any tab this call did not open.
    await browser.close();
  }
}
