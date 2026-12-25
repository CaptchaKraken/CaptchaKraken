---
name: captchakraken
description: Solve a captcha that blocks a page in the browser you are driving (reCAPTCHA, Cloudflare Turnstile, GeeTest, NetEase Yidun, Tencent, sliders, distorted text), then carry on from the solved page. Use when a site you are automating for the user shows a captcha.
version: 5.4.0
license: LGPL-3.0-only
homepage: https://captchakraken.com
metadata:
  openclaw:
    emoji: "🐙"
    homepage: https://github.com/CaptchaKraken/CaptchaKraken
    requires:
      bins: [npx]
  hermes:
    category: browser
    tags: [browser, captcha, automation]
---

# CaptchaKraken

CaptchaKraken solves the captcha in a browser **you are already driving**. It attaches to that browser over
the Chrome DevTools Protocol (CDP), finds the captcha in the tab, solves it with a vision model, clicks
through, and detaches. The browser and the tab stay open and nothing is cleared, so you carry on from the
solved page.

Use it on sites the user is entitled to automate. It solves the captcha; it does not hide automation from
the site.

## 1. Set up once

Add the MCP server. It provides the `solve_captcha` tool and the account tools.

| Agent | Command |
|---|---|
| OpenClaw | `openclaw mcp add captchakraken --command npx --arg -y --arg captchakraken-mcp@0.2.0` |
| Hermes | `hermes mcp add captchakraken --command npx --args captchakraken-mcp@0.2.0 --env npm_config_yes=true` |
| Claude Code | `claude mcp add captchakraken -- npx -y captchakraken-mcp@0.2.0` |

OpenClaw names the tools `captchakraken__solve_captcha` and so on, and hides MCP tools in its `minimal`
tool profile. With a running OpenClaw gateway, `openclaw mcp add` also needs `--no-probe`. Hermes needs its
MCP support installed (`pip install "hermes-agent[mcp]"`), and `/reload mcp` loads the server into a session
that is already running. Its `--args` takes no dashed flag, which is why `npm_config_yes=true` stands in for
`npx -y`.

Then get a key for the hosted API, once. Skip this if the user runs the model on their own GPU:

1. Call `sign_in`. It returns a link and a code. **A human opens the link and approves with GitHub.** New
   accounts get free trial credits. If it says it is still waiting, call it again.
2. Call `create_api_key`. The key is written to `~/.captchakraken/credentials` and is never shown in the
   conversation. The solver reads it from there; there is nothing to export.

Python 3.11 or newer must be installed: the solver's engine runs on it. The first solve installs the solver
and can take a few minutes.

## 2. Find your browser's CDP URL

`solve_captcha` needs the DevTools endpoint of the Chromium you are driving.

- **OpenClaw:** run `openclaw browser status`. It prints `cdpUrl`, or `cdpPort`, which means
  `http://127.0.0.1:<cdpPort>`. The default profile's port is 18800.
- **Hermes:** the Chromium Hermes launches for itself has no CDP endpoint you can reach. Run
  `/browser connect` to drive a Chrome on `http://127.0.0.1:9222` instead (or set Hermes's `browser.cdp_url`
  setting, or `BROWSER_CDP_URL`), and pass that URL.
- **A Chrome you start yourself:** `--remote-debugging-port=9222` with its own `--user-data-dir` (Chrome 136
  and later ignore the port on the default profile). The URL is `http://127.0.0.1:9222`.
- **A remote browser service:** its `ws://` or `wss://` CDP URL.

Only Chromium-based browsers speak CDP. Firefox and its forks cannot be attached to.

## 3. Solve

When a page shows a captcha:

1. Stop interacting with the page.
2. Call `solve_captcha` with `cdp_url`. If more than one tab is open, also pass `url_contains`: a piece of
   the URL of the tab with the captcha.
3. If it answers that the solve is still running, call it again with the same arguments. It resumes the
   same solve rather than starting another. Do not touch the tab meanwhile.
4. When it reports the captcha solved, continue on the page: submit the form, click the next button.

If it reports a failure, read the message. A wrong `url_contains` or several matching tabs lists the open
tabs; a billing or key problem includes a link to fix it. Do not loop on a failure: tell the user.

### Without MCP

The same solve from a shell, for an agent that runs commands rather than MCP tools:

```bash
npx -y -p captchakraken@5.4.0 -p playwright-core@1.66.0 captchakraken attach --cdp http://127.0.0.1:9222 --url-contains login
```

It prints one line of JSON, `{"solved": true, "url": ..., "verdicts": [...]}` or
`{"solved": false, "error": ...}`, and exits 0 when solved. `pip install "captchakraken[attach]==5.4.0"`
gives the same `captchakraken attach` command in Python.

## Cost

Checkbox and Turnstile captchas are free. Image puzzles cost $0.30 per 1,000 model responses and
animated ones $1.00 per 1,000, and a captcha usually takes one or two. Each solve has a spending cap, which
`get_pricing` states. `get_balance` and `get_usage` show what has been spent, and `get_topup_link` returns a
page where the user can add credit.
Nothing charges a card without the user.

The model can also run on the user's own NVIDIA GPU instead of the hosted API:
<https://github.com/CaptchaKraken/CaptchaKraken/blob/main/docs/self-hosting.md>.
