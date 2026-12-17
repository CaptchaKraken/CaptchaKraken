/**
 * NOTHING CHARGES A CARD WITHOUT A HUMAN. `get_topup_link` returns a URL; it does not charge a card, and
 * there is no tool that can. `solve_captcha` spends credits already bought, as any use of the key does.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { ApiError, ControlPlane, NOT_SIGNED_IN } from './api.js';
import {
  clearCredential,
  credentialPath,
  hasLiveToken,
  loadCredential,
  saveCredential,
  solverCredentialPath,
  writeSolverCredential,
} from './credentials.js';
import type { PendingDevice } from './credentials.js';
import { describePricing, type Pricing } from './pricing.js';
import { SolveState, Solves, type AttachAnswer } from './solve.js';

// Under the common 60s MCP client timeout: a tool that blocks for two minutes gets killed with its work stranded, so
// a sign-in or a solve that takes longer answers "still waiting" and the next call resumes it.
const TOOL_WAIT_MS = 25_000;

/** What the device-code poll came back with. */
export const PollKind = { GRANTED: 'granted', WAITING: 'waiting', DENIED: 'denied', DEAD: 'dead' } as const;
export type PollKind = (typeof PollKind)[keyof typeof PollKind];

/** What `/billing/checkout` returned: a page to pick an amount on, or a Stripe session for one amount. */
export const TopUpKind = { CHOOSER: 'chooser', CHECKOUT: 'checkout' } as const;
export type TopUpKind = (typeof TopUpKind)[keyof typeof TopUpKind];

/** RFC 8628 §3.5 device-token error codes this client acts on. */
const DeviceError = {
  AUTHORIZATION_PENDING: 'authorization_pending',
  SLOW_DOWN: 'slow_down',
  ACCESS_DENIED: 'access_denied',
  EXPIRED_TOKEN: 'expired_token',
} as const;

interface DeviceStart {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

interface TokenGrant {
  access_token: string;
  expires_at: string;
  account: {
    user_id: number;
    github_login: string | null;
    email: string | null;
    balance_credits: number;
    balance_usd: string;
  };
}

interface AccountResponse {
  account: {
    user_id: number;
    github_login: string | null;
    email: string | null;
    created_at: string;
    balance_credits: number;
    balance_usd: string;
    low_balance_threshold: number | null;
    low_balance: boolean;

    // Optional for a control plane older than migration 0008; absent reads as a normal account, the safe way to be wrong.
    unlimited?: boolean;
    is_admin?: boolean;
  };
  endpoint: { base_url: string; dashboard_url: string; requires_dev_header: boolean };
  credits_per_usd: number;
}

interface UsageResponse {
  window_days: number;
  totals: {
    billable_rounds: number;
    credits: number;
    usd: string;
    waived_rounds: number;
    by_client: Array<{ client: string | null; billable_rounds: number; credits: number }>;
  };
  daily: Array<{ day: string; billable_rounds: number; credits: number }>;
  recent: Array<{
    at: string;
    puzzle_class: string;
    credits: number;
    waived_reason: string | null;
    client: string | null;
    upstream_ms: number | null;
  }>;
  ledger: Array<{ at: string; kind: string; delta_credits: number; usd_amount_cents: number | null }>;
  balance_credits: number;
  balance_usd: string;

  unlimited?: boolean;
}

interface KeyListResponse {
  max_active_keys: number;
  keys: Array<{
    id: number;
    name: string | null;
    masked: string;
    created_at: string;
    last_used_at: string | null;
    revoked: boolean;
  }>;
}

interface CreatedKeyResponse {
  id: number;
  api_key: string;
  masked: string;
  name: string | null;
  base_url: string;
}

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

function text(body: string): ToolResult {
  return { content: [{ type: 'text', text: body }] };
}

function failure(body: string): ToolResult {
  return { content: [{ type: 'text', text: body }], isError: true };
}

function describe(error: unknown): ToolResult {
  if (error instanceof ApiError) {
    if (error.code === NOT_SIGNED_IN || error.status === 401) {
      return failure('Not signed in to CaptchaKraken. Run the `sign_in` tool first.');
    }
    return failure(`${error.code}: ${error.message}`);
  }
  return failure(error instanceof Error ? error.message : String(error));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function describeSolve(answer: AttachAnswer): ToolResult {
  if (answer.solved) {
    const verdicts = (answer.verdicts ?? []).map((v) => `${v.vendor}: ${v.verdict}`).join(', ');
    return text(`Solved the captcha in ${answer.url}.${verdicts ? ` The vendor answered: ${verdicts}.` : ''} ` +
      'The page is ready to continue.');
  }
  const fix = answer.resolutionUrl ? ` To fix it: ${answer.resolutionUrl}` : '';
  return failure(`Not solved: ${answer.error ?? 'the captcha is still on the page.'}${fix}`);
}

export function createServer(baseUrl: string, clientName: string, solves: Solves = new Solves()): McpServer {
  const api = new ControlPlane(baseUrl);
  const server = new McpServer(
    { name: 'captchakraken', version: '0.2.0' },
    {
      instructions:
        'CaptchaKraken solves captchas in a browser you are already driving. Use sign_in once to ' +
        'connect a GitHub account and create_api_key to get a key; then, when a page you are ' +
        'automating shows a captcha, call solve_captcha with that browser\'s DevTools (CDP) URL. ' +
        'get_usage and get_balance show what has been spent.',
    },
  );

  server.registerTool(
    'solve_captcha',
    {
      title: 'Solve a captcha in a running browser',
      description:
        'Attach to a Chromium you are already driving, solve the captcha showing in one of its tabs, ' +
        'and detach, leaving the tab solved and ready to continue. Needs an API key from ' +
        'create_api_key (or a self-hosted model). cdp_url is the browser\'s DevTools endpoint: ' +
        'http://127.0.0.1:9222 for a Chrome started with --remote-debugging-port=9222, the cdpUrl that ' +
        '`openclaw browser status` prints (http://127.0.0.1:<cdpPort> when it prints only a port), ' +
        'Hermes\'s browser.cdp_url, or the ws:// or ' +
        'wss:// URL of a remote browser service. If the browser has several tabs open, pass ' +
        'url_contains to say which. A first call installs the solver and can take a few minutes: if ' +
        'it answers that the solve is still running, call it again with the same arguments to keep ' +
        'waiting on the same solve. Spends credits per model response, like any use of the key.',
      inputSchema: {
        cdp_url: z.string().describe('The browser\'s DevTools endpoint: http(s)://host:port, or a ws:// or wss:// URL.'),
        url_contains: z
          .string()
          .optional()
          .describe('Solve in the tab whose URL contains this. Needed when more than one tab is open.'),
      },
      annotations: { title: 'Solve a captcha', destructiveHint: false, openWorldHint: true },
    },
    async ({ cdp_url, url_contains }) => {
      const outcome = await solves.solve({ cdpUrl: cdp_url, urlContains: url_contains }, TOOL_WAIT_MS);
      if (outcome.state === SolveState.RUNNING) {
        return text('The solve is still running (a first run also installs the solver). Call solve_captcha ' +
          'again with the same arguments to keep waiting on it; do not touch the tab meanwhile.');
      }
      return describeSolve(outcome.answer);
    },
  );

  server.registerTool(
    'sign_in',
    {
      title: 'Sign in to CaptchaKraken',
      description:
        'Connect a CaptchaKraken account using GitHub, creating one if it does not exist. ' +
        'Prints a short code and a link for the human to approve in a browser, then waits ' +
        'briefly. If it returns still-waiting, call it again to resume the same sign-in — it ' +
        'will not start a second one. New accounts get free trial credits and a first API key.',
      inputSchema: {
        client_name: z
          .string()
          .optional()
          .describe('Name shown on the approval page, e.g. the editor this is running in.'),
      },
      annotations: { title: 'Sign in to CaptchaKraken', openWorldHint: true },
    },
    async ({ client_name }) => {
      try {
        const credential = loadCredential(baseUrl);

        if (hasLiveToken(credential)) {
          const who = credential.account?.githubLogin ?? `account ${credential.account?.userId}`;
          return text(
            `Already signed in as ${who} on ${baseUrl}.\n` +
              'Run `sign_out` first if you want to connect a different account.',
          );
        }

        let pending = credential.pending;
        if (!pending || pending.expiresAtMs <= Date.now()) {
          const started = await api.request<DeviceStart>('/api/v1/device/start', {
            method: 'POST',
            authenticated: false,
            body: { client_name: client_name ?? clientName },
          });
          pending = {
            deviceCode: started.device_code,
            userCode: started.user_code,
            verificationUri: started.verification_uri,
            verificationUriComplete: started.verification_uri_complete,
            expiresAtMs: Date.now() + started.expires_in * 1000,
            intervalSeconds: started.interval,
          };
          saveCredential(baseUrl, { ...credential, pending });
        }

        const outcome = await pollForToken(api, pending);

        if (outcome.kind === PollKind.GRANTED) {
          saveCredential(baseUrl, {
            accessToken: outcome.grant.access_token,
            expiresAt: outcome.grant.expires_at,
            account: {
              userId: outcome.grant.account.user_id,
              githubLogin: outcome.grant.account.github_login,
              email: outcome.grant.account.email,
            },
          });
          const who = outcome.grant.account.github_login ?? `account ${outcome.grant.account.user_id}`;
          return text(
            `Signed in as ${who}.\n` +
              `Balance: ${outcome.grant.account.balance_usd} (${outcome.grant.account.balance_credits.toLocaleString('en-US')} credits).\n` +
              `The token is stored at ${credentialPath()} and can be revoked from the dashboard at any time.\n\n` +
              'Next: `create_api_key` mints a key for the solving endpoint.',
          );
        }

        if (outcome.kind === PollKind.WAITING) {
          return text(
            `Waiting for approval.\n\n` +
              `  Open:  ${pending.verificationUriComplete}\n` +
              `  Code:  ${pending.userCode}\n\n` +
              'Ask the human to open that link and approve the code. Then call `sign_in` again ' +
              'to resume — it will pick up this same request, not start a new one.',
          );
        }

        const { pending: _dropped, ...withoutPending } = credential;
        saveCredential(baseUrl, withoutPending);
        return failure(
          outcome.kind === PollKind.DENIED
            ? 'The sign-in was declined in the browser. Nothing was connected.'
            : 'That sign-in code expired or was already used. Call `sign_in` again for a new one.',
        );
      } catch (error) {
        return describe(error);
      }
    },
  );

  server.registerTool(
    'sign_out',
    {
      title: 'Sign out',
      description:
        'Revoke this client’s access token on the server and delete it from disk. API keys ' +
        'already minted keep working — this disconnects the management client, not the solving.',
      annotations: { title: 'Sign out', destructiveHint: true, openWorldHint: true },
    },
    async () => {
      try {
        // Revoke server-side first; if that fails the file stays, because it is the only copy of the token.
        await api.request('/api/v1/signout', { method: 'POST' });
        clearCredential(baseUrl);
        return text('Signed out. The token has been revoked on the server and removed from disk.');
      } catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.code === NOT_SIGNED_IN)) {
          clearCredential(baseUrl);
          return text('There was no live token. Local state cleared.');
        }
        return describe(error);
      }
    },
  );

  server.registerTool(
    'get_account',
    {
      title: 'Account and endpoint',
      description:
        'Who is signed in, the credit balance, and the base URL to point an OpenAI-compatible ' +
        'client at for solving.',
      annotations: { title: 'Account and endpoint', readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const me = await api.request<AccountResponse>('/api/v1/me');
        const lines = [
          `Account:   ${me.account.github_login ?? `#${me.account.user_id}`}${me.account.is_admin ? ' (admin)' : ''}`,
          `Email:     ${me.account.email ?? '(none on file)'}`,

          me.account.unlimited
            ? `Balance:   unlimited — this account is not billed for solves`
            : `Balance:   ${me.account.balance_usd} (${me.account.balance_credits.toLocaleString('en-US')} credits)`,
          `Endpoint:  ${me.endpoint.base_url}`,
          `Dashboard: ${me.endpoint.dashboard_url}`,
        ];
        if (me.account.low_balance) {
          lines.push('', 'Balance is low. `get_topup_link` returns a payment link for the human.');
        }
        if (me.endpoint.requires_dev_header) {
          lines.push(
            '',
            'This is a development deployment: its gateway also requires the shared X-CK-Dev-Auth header in front of the key.',
          );
        }
        return text(lines.join('\n'));
      } catch (error) {
        return describe(error);
      }
    },
  );

  server.registerTool(
    'get_balance',
    {
      title: 'Credit balance',
      description: 'The remaining credit balance, in credits and in dollars. Nothing else.',
      annotations: { title: 'Credit balance', readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const me = await api.request<AccountResponse>('/api/v1/me');
        if (me.account.unlimited) {
          return text('unlimited — this account is not billed for solves');
        }
        return text(
          `${me.account.balance_usd} (${me.account.balance_credits.toLocaleString('en-US')} credits)` +
            (me.account.low_balance ? ' — low' : ''),
        );
      } catch (error) {
        return describe(error);
      }
    },
  );

  server.registerTool(
    'get_usage',
    {
      title: 'Usage and spending',
      description:
        'Billable inference responses and credits spent, per day and in total, plus recent ' +
        'purchases. The server keeps a rolling 30-day window; `days` narrows what is reported.',
      inputSchema: {
        days: z
          .number()
          .int()
          .min(1)
          .max(30)
          .optional()
          .describe('How many of the last 30 days to report. Defaults to all 30.'),
      },
      annotations: { title: 'Usage and spending', readOnlyHint: true, openWorldHint: true },
    },
    async ({ days }) => {
      try {
        const usage = await api.request<UsageResponse>('/api/v1/usage');

        const window = days ?? usage.window_days;
        const daily = usage.daily.slice(-window);
        const credits = daily.reduce((sum, day) => sum + day.credits, 0);
        const rounds = daily.reduce((sum, day) => sum + day.billable_rounds, 0);

        const lines = [
          `Last ${window} day${window === 1 ? '' : 's'}:`,
          `  ${rounds.toLocaleString('en-US')} billable responses`,
          `  ${credits.toLocaleString('en-US')} credits spent`,
          `Balance now: ${usage.balance_usd} (${usage.balance_credits.toLocaleString('en-US')} credits)`,
        ];

        if (usage.unlimited) {
          lines.push(
            '',
            'This account is billing-exempt: every response above was served free, and the balance does not move.',
          );
        } else if (usage.totals.waived_rounds > 0) {
          lines.push(
            '',
            `${usage.totals.waived_rounds} response(s) in the full window were served free — our own retries and the per-attempt cap. Those are not billing errors.`,
          );
        }

        if (usage.totals.by_client.length > 1) {
          lines.push('', 'By integration (full window):');
          for (const row of usage.totals.by_client) {
            lines.push(
              `  ${row.client ?? 'direct'}: ${row.billable_rounds.toLocaleString('en-US')} rounds, ${row.credits.toLocaleString('en-US')} credits`,
            );
          }
        }

        const spending = daily.filter((day) => day.credits > 0);
        if (spending.length > 0) {
          lines.push('', 'Per day:');
          for (const day of spending) {
            lines.push(`  ${day.day}  ${day.credits.toLocaleString('en-US')} credits`);
          }
        }

        if (usage.ledger.length > 0) {
          lines.push('', 'Purchases and grants:');
          for (const entry of usage.ledger.slice(0, 10)) {
            const paid =
              entry.usd_amount_cents === null ? '' : ` ($${(entry.usd_amount_cents / 100).toFixed(2)})`;
            lines.push(
              `  ${entry.at.slice(0, 10)}  ${entry.kind}  ${entry.delta_credits > 0 ? '+' : ''}${entry.delta_credits.toLocaleString('en-US')}${paid}`,
            );
          }
        }

        return text(lines.join('\n'));
      } catch (error) {
        return describe(error);
      }
    },
  );

  server.registerTool(
    'list_api_keys',
    {
      title: 'List API keys',
      description:
        'The account’s solving keys, masked. The secret half is not stored anywhere and cannot ' +
        'be listed — only minted.',
      annotations: { title: 'List API keys', readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const listing = await api.request<KeyListResponse>('/api/v1/keys');
        if (listing.keys.length === 0) {
          return text('No keys yet. `create_api_key` mints one.');
        }
        const rows = listing.keys.map((key) => {
          const state = key.revoked ? 'revoked' : 'live';
          const used = key.last_used_at ? `last used ${key.last_used_at.slice(0, 10)}` : 'never used';
          return `  #${key.id}  ${key.masked}  ${key.name ?? '(unnamed)'}  [${state}, ${used}]`;
        });
        const live = listing.keys.filter((key) => !key.revoked).length;
        return text(
          [`${live} live of ${listing.max_active_keys} allowed:`, ...rows].join('\n'),
        );
      } catch (error) {
        return describe(error);
      }
    },
  );

  server.registerTool(
    'create_api_key',
    {
      title: 'Create an API key',
      description:
        'Mint a key for the captcha-solving endpoint and save it to disk where ' +
        'the solver will find it. THE SECRET IS NEVER RETURNED — it is written straight to a ' +
        '0600 file and only the path is reported back, so it cannot leak through this ' +
        'conversation. After this runs, a solve works with no environment variables set.',
      inputSchema: {
        name: z
          .string()
          .max(60)
          .optional()
          .describe('A label so this key is identifiable in the dashboard, e.g. "scraper-prod".'),
      },
      annotations: { title: 'Create an API key', readOnlyHint: false, openWorldHint: true },
    },
    async ({ name }) => {
      try {
        const created = await api.request<CreatedKeyResponse>('/api/v1/keys', {
          method: 'POST',
          body: { name: name ?? null },
        });

        let credentialFile: string;
        try {
          credentialFile = writeSolverCredential({
            apiKey: created.api_key,
            baseUrl: created.base_url,
          });
        } catch (writeError) {
          const reason = writeError instanceof Error ? writeError.message : String(writeError);
          return text(
            [
              `Key #${created.id} was created (${created.masked}), but saving it to ` +
                `${solverCredentialPath()} failed: ${reason}`,
              '',
              'The secret is NOT being printed here — it would end up in this transcript.',
              'The key exists server-side and cannot be retrieved again, so either fix the',
              `permissions on that path and mint a new key, or revoke key #${created.id} with`,
              'revoke_api_key so nothing untracked is left live.',
            ].join('\n'),
          );
        }

        return text(
          [
            `Key #${created.id} created${created.name ? ` (${created.name})` : ''}, shown as ${created.masked} in the dashboard.`,
            '',
            `Saved to ${credentialFile} (0600), pointing at ${created.base_url}.`,
            '',
            'The secret itself is deliberately not shown — it went straight to that file so it',
            'never enters this conversation, and only a SHA-256 is stored server-side. Solving',
            'now works with no environment variables set at all.',
          ].join('\n'),
        );
      } catch (error) {
        return describe(error);
      }
    },
  );

  server.registerTool(
    'revoke_api_key',
    {
      title: 'Revoke an API key',
      description:
        'Kill a key by its id. It stops working within about 30 seconds — the gateway’s refresh ' +
        'interval. This cannot be undone; mint a new key instead of trying to restore one.',
      inputSchema: {
        id: z.number().int().positive().describe('The key id from list_api_keys.'),
      },
      annotations: { title: 'Revoke an API key', readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async ({ id }) => {
      try {
        await api.request(`/api/v1/keys/${id}/revoke`, { method: 'POST' });
        return text(`Key #${id} revoked. It stops working within 30 seconds.`);
      } catch (error) {
        return describe(error);
      }
    },
  );

  server.registerTool(
    'get_topup_link',
    {
      title: 'Get a top-up link',
      description:
        'A URL the human opens to add credits. THIS DOES NOT CHARGE ANYTHING — it returns a ' +
        'link; a person completes the payment on Stripe. Any whole dollar amount from $5 is ' +
        'accepted, and larger amounts earn bonus credits. Omit `usd` to let them choose the ' +
        'amount, which is the right default when the agent has not been told what to spend.',
      inputSchema: {
        usd: z
          .number()
          .int()
          .min(5)
          .optional()
          .describe(
            'A whole dollar amount, $5 or more. Larger amounts earn bonus credits. Omit to ' +
              'return the chooser page, where the human picks the amount themselves.',
          ),
      },
      annotations: { title: 'Get a top-up link', readOnlyHint: false, openWorldHint: true },
    },
    async ({ usd }) => {
      try {
        const result = await api.request<{
          url: string;
          kind: TopUpKind;
          usd?: number;
          credits?: number;
          packs?: Array<{ usd: number; credits: number; bonus_percent?: number }>;
          min_usd?: number;
          max_usd?: number;
        }>('/api/v1/billing/checkout', {
          method: 'POST',
          body: usd === undefined ? {} : { usd },
        });

        if (result.kind === TopUpKind.CHECKOUT) {
          return text(
            `Stripe checkout for $${result.usd} (${result.credits?.toLocaleString('en-US')} credits):\n\n  ${result.url}\n\n` +
              'Nothing has been charged. The human completes the payment on that page, and the credits land within seconds of it succeeding.',
          );
        }

        const packs = (result.packs ?? [])
          .map(
            (pack) =>
              `  $${pack.usd} → ${pack.credits.toLocaleString('en-US')} credits` +
              (pack.bonus_percent ? ` (+${pack.bonus_percent}% bonus)` : ''),
          )
          .join('\n');
        const range =
          result.min_usd && result.max_usd
            ? `Any whole dollar amount from $${result.min_usd} to $${result.max_usd}.`
            : 'Any whole dollar amount.';
        return text(
          `Top-up page:\n\n  ${result.url}\n\n${range} Common choices:\n${packs}\n\nNothing has been charged.`,
        );
      } catch (error) {
        return describe(error);
      }
    },
  );

  server.registerTool(
    'get_pricing',
    {
      title: 'Pricing',
      description:
        'The rate card: dollars per 1,000 inference responses for images and for video, how many ' +
        'responses a captcha typically takes, and the per-captcha billing ceiling. Use this to ' +
        'estimate a job before running it.',
      annotations: { title: 'Pricing', readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const pricing = await api.request<Pricing>('/api/v1/pricing', { authenticated: false });
        return text(describePricing(pricing));
      } catch (error) {
        return describe(error);
      }
    },
  );

  server.registerTool(
    'get_models',
    {
      title: 'Models',
      description:
        'The model lineup: which weights can be self-hosted, and what the hosted endpoint ' +
        'serves. Useful for deciding whether to pay per solve or run it yourself.',
      annotations: { title: 'Models', readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const listing = await api.request<{
          base_url: string;
          models: Array<{
            name: string;
            zone: string;
            tagline: string;
            hosted: boolean;
            hugging_face_id: string | null;
            published: boolean;
            base_model: string;
            min_vram: string | null;
            weights_gb: number | null;
            accuracy: number | null;
            video: boolean;
          }>;
        }>('/api/v1/models', { authenticated: false });

        // `hosted` and `published` are read for what they say: a model can be downloadable and hosted, or
        // hosted and never downloadable, and deriving one from the other misreported both.
        const lines = [`Hosted endpoint: ${listing.base_url}`, ''];
        for (const model of listing.models) {
          lines.push(`${model.name} — ${model.zone}`);
          lines.push(`  ${model.tagline}`);
          lines.push(`  Base: ${model.base_model}`);

          if (model.published) {
            lines.push(
              `  Weights: ${model.hugging_face_id} (~${model.weights_gb} GB, needs ${model.min_vram})`,
            );
          } else if (model.hugging_face_id) {
            lines.push(`  Weights: ${model.hugging_face_id} — reserved, not uploaded yet`);
          } else {
            lines.push('  Hosted only — never published, nothing to download.');
          }
          if (model.hosted) lines.push('  This is what the hosted API answers the current client with.');
          if (model.accuracy !== null) {
            lines.push(`  Measured: ${(model.accuracy * 100).toFixed(1)}% exact match`);
          }

          lines.push('');
        }
        return text(lines.join('\n').trimEnd());
      } catch (error) {
        return describe(error);
      }
    },
  );

  return server;
}

type PollOutcome =
  | { kind: typeof PollKind.GRANTED; grant: TokenGrant }
  | { kind: typeof PollKind.WAITING }
  | { kind: typeof PollKind.DENIED }
  | { kind: typeof PollKind.DEAD };

/** The pending code is persisted, so a `waiting` return resumes the same request on the next call. */
async function pollForToken(api: ControlPlane, pending: PendingDevice): Promise<PollOutcome> {
  const deadline = Date.now() + TOOL_WAIT_MS;
  let interval = Math.max(1, pending.intervalSeconds) * 1000;

  while (Date.now() < deadline) {
    if (pending.expiresAtMs <= Date.now()) return { kind: PollKind.DEAD };

    try {
      const grant = await api.request<TokenGrant>('/api/v1/device/token', {
        method: 'POST',
        authenticated: false,
        body: { device_code: pending.deviceCode },
      });
      return { kind: PollKind.GRANTED, grant };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;

      switch (error.code) {
        case DeviceError.AUTHORIZATION_PENDING:
          break;
        case DeviceError.SLOW_DOWN:
          // Doubles for good, per RFC 8628 §3.5; a client that ignores it hammers an unauthenticated endpoint.
          interval *= 2;
          break;
        case DeviceError.ACCESS_DENIED:
          return { kind: PollKind.DENIED };
        case DeviceError.EXPIRED_TOKEN:
          return { kind: PollKind.DEAD };
        default:
          throw error;
      }
    }

    // The final sleep is clipped to the deadline so the tool answers inside the client's timeout.
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(interval, remaining));
  }

  return { kind: PollKind.WAITING };
}
