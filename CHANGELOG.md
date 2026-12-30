# Changelog

All notable changes to CaptchaKraken are documented here. This project follows
semantic versioning; v2 is a major, **breaking** release.

## [Unreleased]

## [5.5.0] - 2026-12-30

### Added

- **`captchakraken fetch` sets up Macs, AMD and Intel GPUs.** On a Mac with Apple
  silicon it serves through Metal and keeps the server on with a launch agent; on
  Linux it finds AMD and Intel cards with a Vulkan driver too, not only NVIDIA's.
- **`captchakraken fetch abyss` installs Abyss V3** for Abyss Licence holders, on
  llama.cpp, on NVIDIA cards and Macs with Apple silicon.
  `captchakraken fetch --list` says whether yours can run it. AMD and Intel cards are not cleared for it yet.
- **`captchakraken fetch --list` prints every choice**, and why one cannot run
  here. With `--json` an AI agent or a script reads them, then installs with the
  matching flags.
- **`npx captchakraken` brings its own Python** when the machine has none that is
  3.11 or newer, as on every Mac.

### Changed

- The engine menu always shows both engines and says why one cannot run.
- llama.cpp is v1.2.0. The prompt reaches it as token ids, so it can no longer be
  split differently from how the model was trained.

### Fixed

- **A Cloudflare checkbox in a closed shadow root is found.** No selector reaches
  into one, so a full-page Cloudflare check ended in "drew no widget". The driver
  now also looks through the browser's own list of frames.
- **A reCAPTCHA, hCaptcha or Turnstile frame is taken for the checkbox only at a
  size the vendor draws one at**, so a badge or a notice is not clicked. The sizes
  are `checkbox_sizes` in `captchakraken.config.json`.
- **A tile that is already ticked is not clicked again.** On a board without a
  Verify button, an answer that named too few tiles left them ticked, and the next
  answer's click on the same tile took the tick off. Only the missing tiles are
  clicked now.
- **llama.cpp read text after a picture at the wrong position.** It counted a
  picture as one step; the model was trained with as many as its longer side.

## [5.4.1] - 2026-12-29

### Changed

- `captchakraken fetch abyss` says how to install Abyss V3, which ships as its
  own package. It used to install Abyss V2, which the Abyss Licence no longer
  covers. Abyss V2 is out of the menu; an account that has access to it can still
  fetch it by its full name.
- `NoCaptchaFoundError` on a page with no vendor's captcha code no longer blames
  reCAPTCHA v3. It says a captcha you can see there is a custom one, and points
  to "A captcha the solver does not know" in `docs/usage.md`.

### Fixed

- **A moving board that blanks for a moment is filmed to its last screen.**
  GeeTest's board goes blank between screens now and then. The blank counted as
  a screen of its own, so "board, blank, board" ended the film before the screen
  with the answer had been shown.
- **A still board opened before `solve()` is answered at once (JavaScript).**
  The check that asks the page how its board was dealt was sent as text and never
  run, so such a board was filmed for four seconds first. The pixel-ratio check
  of the touch driver had the same mistake.
- **A refused DingXiang answer is no longer reported as solved.** DingXiang takes
  its card away for a moment before it asks a second puzzle, and the empty page
  was read as a solve. Its server's own answer is read now.
- **Only a JPEG or a PNG is taken for a still board.** An animated GIF or WebP
  could be, and would then not have been filmed.
- **A still board behind a custom selector no longer waits for its film.** Every
  board its vendor had not described was filmed for four seconds, and the answer
  waited for the film. The film now runs beside the ask: a board that has not
  moved when the answer arrives is answered then. One that has moved is filmed
  to the end and solved as a video if it cycles, or read again if it settled.
  One that moves later is filmed when the first answer fails.
- **Prosopo and Yandex are read and sent again.** Prosopo renamed its page
  elements and names its Next button by label only. Yandex's puzzle frame covers
  the whole page, so the picture of it was mostly empty; the card inside it is
  read now.
- **An accepted MTCaptcha is seen as solved.** The code was typed and accepted,
  but the field MTCaptcha fills on a pass was not read, so it was typed again
  until the solve failed.
- **The mouse keeps its own pace in a slow browser.** Every point of the path was
  sent and waited for, so a browser that needs longer per move than the 5 ms
  between points stretched the whole movement, by a third in Camoucat and by more
  on a busy machine. The mouse now goes on to where it should be by then, still
  without a jump.
- **GeeTest slides no longer land on a decoy hole.** GeeTest darkens two holes
  the piece was not cut from, and an answer could name one of them. It is now
  checked against the picture on the piece before the slide. The check runs once
  per slide and is on for vendors marked `decoy_holes` in the selector config. It
  covers every model, the self-hosted v2 and v1.2 ones included, and is a stopgap
  until they all tell the holes apart by themselves.
- **A slide no longer swings to the end of its track.** The mouse path
  overshoots as a hand does, and on some long slides that carried the handle to
  the end of the track, where GeeTest submits it. It still overshoots, but by no
  more than the track has room for.
- **A slide looks for its piece once.** It was found again on every look, 0.3 to
  0.6s each time on a busy machine.
- **Python: a slider board is no longer filmed after a miss.** The new board was
  recorded for 4s to see whether it moved. It does not.

## [5.4.0] - 2026-12-24

### Added

- **Solve in a browser something else drives.** `solveOverCdp(cdpUrl)` in
  TypeScript and `solve_over_cdp(cdp_url)` in Python attach to a running
  Chromium over the Chrome DevTools Protocol, solve the captcha in one of its
  tabs, and detach, leaving the browser and the tab open with nothing cleared.
  `urlContains` (`url_contains` in Python, `--url-contains` on the command
  line) picks the tab when several are open; an ambiguous one is an error
  listing them by scheme, host and path. `captchakraken attach --cdp <url>` does the same from a
  shell and prints one line of JSON, which names the solved tab the same way. TypeScript needs `playwright-core`, now an
  optional peer dependency; Python needs the new `captchakraken[attach]` extra.
- **`solve_captcha` in the MCP server** (captchakraken-mcp 0.2.0). An agent
  that drives a browser (OpenClaw, Hermes, Claude Code) passes that browser's
  CDP URL and gets the captcha solved. The server is listed in the MCP Registry
  as `io.github.CaptchaKraken/captchakraken`.
- **An agent skill**, `skills/captchakraken/SKILL.md`, for OpenClaw and Hermes:
  when to call `solve_captcha` and where each agent's browser endpoint comes
  from.

- **ALTCHA, v2 and v3.** The toggle or checkbox is clicked once and its proof of
  work waited out, with no model call. When the site also asks for the code in
  an image, the code is read and typed, for one model response per image. A
  refused code is answered again on a new one.
  ([#137](https://github.com/CaptchaKraken/CaptchaKraken/issues/137))

### Fixed

- **The Python package installs in a fresh environment again.** It pinned
  `av==18.1.0`, which was withdrawn from PyPI, so a resolver that honours
  withdrawn releases could not install it. The pin is now `av==18.1.1`.
- **Cancelling an `AsyncPageSolver` solve stops it at once.** The driver's
  handling of failed page calls swallowed the cancellation, so a cancelled
  solve could go on polling for up to 13 seconds, and the solver's next solve
  waited for it.
- **A solve the vendor accepted during the last loop is reported solved.** A
  slow vendor closes its widget seconds after the answer. When that happened
  inside the final solve loop, both drivers reported "still detected after 6
  solve loops" without looking at the page again. A paged puzzle, which spends
  most of its loops walking to the matching screen, was the one that lost
  solves this way.
- **A slow answer check is waited for, not answered twice.** Each solve loop
  gave the vendor one second to judge an answer. On a slow network or proxy
  the check takes longer, and the next loop then started on a widget that had
  not been judged: selected grid tiles were clicked again, which unselects
  them, and a released slider was slid a second time. Both drivers now watch
  the page's own requests. While one sent after the answer is unanswered, the
  loop waits for it, for at most `postSubmitChangeTimeoutMs` /
  `post_submit_change_timeout_ms` (4 seconds by default). Every reply then gets
  a full second for the widget to act on it, so a board that has just been
  accepted is not clicked again while it closes.

- **A typed answer the text box is too short for deals a new picture.** The
  browser refuses to send a code shorter than the box's `minlength`, so the
  same picture was asked about again until the solve gave up.

## [5.3.0] - 2026-12-11

### Added

- **Async Python: `AsyncPageSolver`.** `await AsyncPageSolver().solve(page)`
  drives an `async_playwright`, `AsyncCamoufox` or patchright async page, with
  `capture`, `detect_captcha`, `is_captcha_solved` and `watch` awaited too, and
  `solve_captcha_on_page_async(page)` as the one-call form. It is the same
  driver as `PageSolver`, run on a worker thread, so the caller's event loop
  keeps running for the whole solve. Cancelling the task stops the solve.
  ([#122](https://github.com/CaptchaKraken/CaptchaKraken/issues/122))
- **Self-hosting on older NVIDIA GPUs.** `captchakraken fetch` reads each
  card's compute capability. A card older than 7.5 (GTX 10 series, Tesla P40,
  V100), which the vLLM build has no kernels for, runs the model's GGUF build
  on llama.cpp through Vulkan: a prebuilt `pointer_states` binary
  (`native/pointer_states`), the new `captchakraken[serve-llamacpp]` extra on
  CPU torch, and the weights, with nothing to compile. Midnight V2 4B Q4 and
  Twilight V2 2B run on an 8 GB card; Abyss has no GGUF build yet and is not
  offered there. `fetch` checks that Vulkan sees the chosen card before it
  downloads anything, and the server runs on that card by its PCI address.
- **Choose the engine.** On a card both engines run, `captchakraken fetch`
  asks whether to serve with vLLM (the default, several solves at once) or
  llama.cpp (a 1 GB install through Vulkan, one solve at a time), and
  `--engine vllm|llamacpp` chooses without asking. The last choice is kept.
  `python -m captchakraken.pointer.server --engine llamacpp` runs it on a
  server you manage.

### Changed

- **A selection's clicks are pressed nearest-first.** The model lists the
  targets to click in reading order, and pressing them in that order swept
  every board top-left first. Both ports now press the target nearest the
  pointer next, and one time in five the second nearest, so no two boards are
  walked alike. A vendor whose click puzzles can ask for an order ("click these
  in turn") is marked `ordered_clicks` in `captchakraken.config.json` and keeps
  the model's order; so does a click timed to an animation frame. A selector
  config of your own can set `ordered_clicks: true` for the same reason.

### Fixed

- **On a phone, Yidun's click boards are shown with their prompt bar.** A
  phone zooms a page out, and there the board photographs itself rather than
  being cropped from the screen. For Yidun, the board is its picture plus the
  bar under it that names the characters to click and their order, and the
  photograph took the picture alone. Shown no order, the model repeated one
  wrong answer until the solve gave up. Both ports now photograph the picture
  and the bar together; a text captcha's answer box is kept the same way.

- An async page handed to `PageSolver` raises a `TypeError` naming
  `AsyncPageSolver`. It used to run a whole attempt against unawaited
  coroutines and fail with `'coroutine' object is not iterable`.

## [5.2.1] - 2026-11-22

### Fixed

- **`captchakraken fetch custom-yidun` downloads only the 4-bit build.** Its
  repo now also holds the full-precision weights and the LoRA, each in its own
  folder; the fetch takes the `q4/` folder (3.8 GB) instead of the whole repo,
  and checks access against that folder.
- An account without access to that model is told to use the access token it
  was sent.

## [5.2.0] - 2026-11-22

### Added

- **`speed: 'fast'`** (`PageSolverConfig(speed="fast")`, or `CAPTCHA_SPEED=fast`)
  plays the same recorded human paths 2.5x faster, types at about 110 wpm, and
  halves the waits between gestures. On a three-icon click-in-order board it cut
  the board from 3.8–6.0 s to 2.7–2.9 s, all solved on the first try. The
  default, `human`, is unchanged.
- **`humanizeSettings`** (`humanize_settings` in Python) passes any
  [myuri setting](https://github.com/JWriter20/Myuri#settings) straight through,
  laid over the speed's values. An unknown key raises when the solver is
  constructed.
- `Speed` and `Motion` are exported from both packages.
- **`captchakraken fetch custom-yidun`** installs CaptchaKraken-Custom-Yidun-Commision, Abyss tuned for
  Yidun icon click-in-order boards. It is sold separately and reached only by
  name, never offered in the `fetch` menu; an account without access is told to
  ask the CaptchaKraken team rather than sent to the Abyss Licence page.

### Changed

- **The mouse and keyboard now run on myuri** (`myuri` 5.1.0 on PyPI,
  `@jwriter20/myuri` 5.1.0 on npm), the same move camoufox made. The paths are
  still cursory's recordings. myuri plays them at the mouse's own report rate,
  draws one consistent person per solve, and types with timed key presses,
  rollover and corrected typos instead of one `type()` per character. Both
  ports still agree exactly on a seed.
- The JS client needs **Node 20.19 or newer**: myuri is ESM-only, and our
  CommonJS build loads it with `require()`. `engines` now says so.
- `MouseHumanizer` and `MobileHumanizer` still accept `frequency` but ignore
  it, because myuri samples at the recording's own rate. Pass
  `motion=Motion(...)` (`new Motion(...)` in JS) to control the hand.
- A page object handed to the JS solver needs `keyboard.down`, `keyboard.up`
  and `keyboard.insertText`. Playwright has them, and the Puppeteer adapter
  maps them.

### Fixed

- **A captcha inside another site's frame is detected.** A widget drawn
  inside a frame the vendor does not serve, such as a bot-protection block
  page that frames its security check, a modal or an embedded form, was never
  found: detection read only the top page and the vendor's own frames. Every
  visible frame is now searched, up to four levels deep, in both clients. A
  frame with nothing of a vendor's in it, such as an ad, is passed through
  without reading every selector in it, so pages full of ads stay fast.

## [5.1.0] - 2026-11-16

### Added

- **`captchakraken fetch abyss`** sets up Abyss V2 for Abyss Licence holders
  in one command: it signs in to Hugging Face (or uses `hf auth login` /
  `HF_TOKEN`), checks the account can download the gated repo before
  anything installs, then installs, downloads and starts it like any other
  model. `AbyssV2-q4` and `AbyssV2` are also in the `fetch` menu, and are
  registered as licensed.

## [5.0.0] - 2026-11-13

### Removed (breaking)

- **The element detector.** The client runs no CNN. `onnxruntime` is no longer
  a dependency and no detector weights are downloaded; `captchakraken fetch`
  downloads the model alone. The pointer models score higher on the bare board
  than with the detector's numbered marks (TwilightV2-2B 72.6% against 68.2%,
  MidnightV2-4B q4 75.1% against 70.8%, on 1,067 real boards), so every board is
  now sent bare.
- `find_grid`, `config.pointer_detector()`, the CLI commands `find-grid`,
  `detect-selected`, `get-numbered-grid` and `grid-cell-states`, and the
  `CAPTCHA_POINTER_DETECTOR`, `CAPTCHA_KRAKEN_DETECTOR` and
  `CAPTCHA_KRAKEN_DETECTOR_MODEL` variables. A `detector` key in
  `captchakraken.config.json` is ignored rather than refused.
- The letter detector beside the pointer model: a typed code is read by the
  model alone. The pointer server ignores `marked`, returns `"elements": []`, and
  still accepts `--detector` and `--letters` so an existing unit file starts it.

### Changed

- **A vendor whose boards are all stills is asked at once.** A new
  `stills_only` field in `captchakraken.config.json` marks the fourteen vendors
  that deal only sliders, holds, clicks and typed codes (Tencent, Yidun, Yandex,
  Lemin, Prosopo, MTCaptcha, BotDetect, HUMAN, AWS WAF, CaptchaFox, DingXiang,
  FunCaptcha, Proton, DataDome). Their boards are no longer filmed for 4 seconds
  to check for animation before the model's answer is used. hCaptcha, GeeTest,
  CyberSiara and an unlisted widget are still filmed.
- **hCaptcha, GeeTest and CyberSiara say whether a board moves, and the burst
  is only the fallback.** Both ports read it off the vendor's own network.
  hCaptcha deals each board as a file from `imgs*.hcaptcha.com/tip/`:
  `image/jpeg` or `image/png` for a still, `video/webm` for an animated one (a
  GIF says nothing). CyberSiara's `GenerateCaptcha` names a `.gif` board, and it
  always moves. GeeTest v4's `/load` names its
  `captcha_type`, and only `svg_icon` and `svg_seed` move. Measured over 46 live
  hCaptcha deals and 22 GeeTest deals, the file type matched the board's motion
  every time. A board dealt as a still is now asked at once, and one dealt as a
  video is filmed without first waiting for it to settle. A board dealt before
  `solve()` started, which the listener never heard, is read off each frame's
  resource timeline instead: what loaded after the vendor's latest deal, and
  what loaded it. A board no network has described, an unknown GeeTest type, and every other vendor keep the 4 s
  burst.
- **The slide loop tracks frames in CSS pixels.** On a phone (device pixel ratio
  2.6) each frame had seven times the pixels, and tracking them took 4.7 s of an
  11.6 s Tencent solve. A Tencent slide on a Pixel 7 now takes 5.8 s, down from
  16.8 s.
- **DataDome's pass is read inside its frame.** `accepted` is now also looked for
  inside the vendor's challenge frame, and DataDome's is
  `.sliderContainer.slider-success .slider`. Before, the pass went unseen, the
  page reloaded, and the next round spent its 9-second settle window
  photographing a closing frame. The Python port no longer retries screenshots of
  a widget that has closed, and no longer arms a second look at one. The JS port
  already stopped.

- **A Proton board's Verify and Next are read from the board's own frame.** The
  board, its pieces and its Next sit a frame below the widget's frame; both
  ports now read those buttons from the frame that holds the photographed board,
  if that frame is inside the widget's frame.
- **A slide whose handle is answered on its target presses the page's handle.**
  On a slide-to-end bar (DataDome) the handle is also the part that moves. When
  the answer puts the handle point inside the target box and the source on the
  handle the page names, the press goes to that handle. Before, it pressed empty
  track and nothing moved.

- **A reCAPTCHA grid's cells come from its markup.** The selector config's new
  `tiles` field names them (`td.rc-imageselect-tile`); both ports read each
  tile's rectangle in the challenge frame and scale it onto the screenshot.
- **The tick box is found with pixel arithmetic:** the largest flat, square
  region closed in by an outline, with no model. It must also be empty, flat and
  neutral inside, sit near the widget's leading edge, and sit on the widget's
  flat panel on two sides, so a square on a puzzle board is never taken for one:
  0 hits on 4,329 real boards, against 777 for the first version, and every
  tick box found on 1,128 labelled reCAPTCHA, hCaptcha, Turnstile and CaptchaFox
  widgets, in every theme, size and scale. A label or warning crowding one side
  of the box no longer hides it (German and Russian widgets).
- **`captchakraken fetch` downloads licensed weights** with the caller's own
  Hugging Face credentials (`hf auth login` or `HF_TOKEN`) instead of refusing
  them. A refusal by the Hub names the licence and points at the hosted API.
- **The board's identity ignores verdict toasts.** The hash that tells one board
  from the next is taken from its own screenshot, with every feedback selector
  (each vendor's banners, plus generic `[role="alert"]` and toast names) hidden.
  A "try again" toast over an unchanged board no longer makes it a new board.
  The model's screenshot is unchanged. The Puppeteer adapter injects the style
  itself, and Playwright before 1.41, which has no screenshot `style`, retakes
  the shot without it.
- **DingXiang's restore slide is steered by its bands.** A new `band` selector
  field names the two picture strips; the slide reads their background offsets
  and stops when the strip has rolled as far as the answer's two points are
  apart. A probe that rolls neither strip falls back to the pixel tracker.
- **Betas publish from `dev`:** a push to `dev` publishes a pre-release
  (`X.Y.Zb<run>` on PyPI, `X.Y.Z-beta.<run>` under npm's `beta` tag) unless
  that version is already final. Plain installs get the last final.

### Added

- **A `board` selector field** names the board inside a vendor's frame, and
  `capture(page)` (both ports) returns the box a solve would photograph,
  without asking the model.
- **CyberSiara is a vendor:** the `#myModal .pluginPopups` modal, its
  `#Input_Captcha` box and its refresh are found and typed into. It has no
  submit button; it checks itself on the fourth letter. The models are not
  trained on it yet, so it is detected but not yet solved.

### Fixed

- **Proton is shot as its board,** two frames down, not the whole padded
  682x600 frame around it.
- **Yidun's click modes are shot with their prompt bar** (`.yidun_control`),
  which names the marks to click and their order.
- **A typed BotDetect answer is sent.** Its Validate button sits beside the
  widget, outside the scope where a submit was looked for, so the code was typed
  and never sent. After a typed answer the lookup also searches the widget's own
  fieldset or form, and only for the vendor's named submit selectors, so a host
  page's Submit is never pressed.

## [4.2.0] - 2026-11-12

### Added

- **DataDome.** Its slide-to-the-end interstitial is found by its
  captcha-delivery.com frame and solved; a refused session ("You have been
  blocked") raises `blocked` instead of being asked about again.

### Fixed

- **A slide that reaches the end of its track is let go.** Both ports notice a
  push that moves the pointer but not the part, return to where it began and
  release, instead of dragging past the stop (DataDome snaps such a drag home).
- **Yidun's jigsaw is shot with its slider bar.** The bar sits outside the
  picture, so the model was answering without the handle in view; the shot now
  widens to the handle's track. A piece that trails its handle is found again by
  searching the whole rail.

## [4.1.1] - 2026-11-07

### Fixed

- **`captchakraken --help` lists the commands.** Bare `captchakraken` and
  `--help` now name `fetch`, `start`, `stop`, `status`, `demo` and
  `server ensure`, not only the single-image options.
- **`<command> --help` only prints help.** `captchakraken stop --help` used to
  stop the server and `captchakraken demo --help` started building the demo
  environment; each command's `--help` now prints its usage and does nothing
  else.
- **Hosted solves no longer warn about an "older model".** Since 4.0.0, every
  hosted solve printed "The hosted API answers the model name 'captcha-pointer'
  with an older model". That name is the client's own default, and the hosted
  API answers it with the current pointer model. Nothing was mis-routed; the
  warning was wrong.

## [4.1.0] - 2026-11-07

### Added

- **`npx captchakraken fetch` (or `pipx run captchakraken fetch`) sets up
  self-hosting in one go.** It detects your GPUs, asks for a model, a GPU and a
  startup mode, then installs the stack, downloads the weights, and starts the
  server. No clone, no PATH edit, no environment variables.
- **`captchakraken start`, `stop`, `status` and `demo`.** `stop` stays stopped
  across reboots and solves until `start`.
- **Twilight V2 2B is registered** and offered by `fetch`.

### Fixed

- **A pointer solve now starts a cold local server.** The docs said the first
  solve starts it, but 4.0.0 only did that on the legacy chat path, so a solve got
  "connection refused".
- **Tencent, YiDun and Arkose passes no longer read as failures.** These widgets
  stay on screen after accepting, and the client kept going until it reported
  a failure. It now reads each vendor's answer-check response, refusals included:
  a wrong Tencent or YiDun slide is known within about a second and the next board
  is solved.
- **The stock server fits on an 8 GB card.** Cards under 12 GB get a smaller memory
  reservation and graph set, through `VLLM_GPU_MEMORY_UTILIZATION` and the new
  `VLLM_MAX_CUDAGRAPH_CAPTURE_SIZE`.
- **The pointer server starts on the vLLM this package pins.** vLLM 0.29 warms its
  kernels up with a short made-up prompt, which the pointer heads refused, so a
  4.0.0 server crashed before it served anything.
- **A start whose server crashes says so at once.** A crashed server read as still
  loading, so `server start` waited out its whole timeout, and an always-on
  service that crashed while loading was restarted for ever.
- **Calls to a local server skip `HTTP_PROXY`.** Behind a proxy, a local server
  never read as up.
- **Loading a model no longer spends the solve's time limit.** A cold server now
  loads before a solve's clock starts, so the first solve after a reboot does
  not time out.

### Removed

- **`setup.sh` and `captchakraken.env`.** `captchakraken fetch` replaces both.
  Environment variables still override it for a server you run yourself.

## [4.0.0] - 2026-11-06

### Changed

- **Midnight V2 4B Q4 is the default self-hosted and hosted model.** The
  one-command installer downloads the merged Q4 checkpoint and CNN detector;
  `./setup.sh --quant bf16` selects full precision.
- **CaptchaKraken and all its models are LGPL-3.0-only.** The former custom
  license no longer applies to this release or the v2 weights.
- **A solve stops once the next round could do nothing different.** A repeated
  answer ends it unless the model has another plan, a recording is left to take
  or a retry mode applies. An answer already pressed on a picture counts as a
  repeat even with another plan in between, and a refresh that brings the same
  picture back ends the solve. The failure reported is now always the last
  round's.
- **A line's two ends are two clicks.** The server dropped a click on an element
  an earlier click had taken, and the detector outlines a whole line as one
  element, so a board asking for both ends got one click. Only a click in the
  same place or the same grid cell is dropped now. This needs the server updated.
- **A plan never repeats a drag it already made.** The count head can ask for more
  drags than there are pieces, and the extra slots read the same piece and the same
  target, which spent a move on boards that count them.
- **A click board with no Verify keeps only plans of the count it submitted at.**
  A plan of another count leaves its tiles ticked and the next plan unticks them.
- **A backup plan is always the same action as the first answer.** The server
  still ranks others, but a click after a refused slider is a move the vendor sees
  and refuses. On 1,954 real boards these backups rescued 2 and pressed 237.
- **A hold presses the model's own point**, not a random spot in its box, which can
  land off a bar narrower than the box.

Version 4.0.0.

### Breaking

- **The package root exports only what a caller writes.** Both ports now
  publish what you construct, configure, receive or implement, so internal
  helpers can change without a major release.
  - TypeScript drops `ActionKind`, `RetryMode`, `SettleVerdict`,
    `PaintVerdict`, `KeyframeMode`, `RecaptchaBanner`, `Phase`, `isOneOf`,
    `SELECTORS`, `DETECTOR_MODELS`, `resolveLoraName`, `BaseHumanizer`,
    `resolveHumanizer`, `touchBackendFor`, the three touch backends,
    `PAUSE_KINDS`, `HUMANIZATION_MODES`, `Widget`, `HumanizerOptions`,
    `TouchSample`, and the action and CLI types from `types.ts`. It now
    exports the `Point` type a custom `Humanizer` is written against.
  - Python drops `ActionPlanner`, `ImageProcessor`, `add_overlays_to_image`,
    `SELECTORS`, `Availability`, `KeyframeMode` and the three touch backends
    from `captchakraken`, and adds `PageSolverConfig` and `CaptchaSolveError`,
    which the docs already imported from `captchakraken.page_solver`.
  - Submodules (`captchakraken.page_solver`, `js/src/*`) are internal.

### Fixed

- **A repeated pointer prompt no longer fails.** The pointer server disables
  vLLM prefix caching: the heads read a hidden state at every prompt token, and
  a cached prefix would return only the uncached suffix.

### Added

- **`POST /v1/pointer` returns the three likeliest actions.** `actions` holds
  three distinct complete plans, best first; perform the first and keep the
  other two as fallbacks. `answer` repeats the first for clients that predate
  the field.

- **The drivers use those three actions in order.** The first is performed; the
  second and third are tried when the widget refuses it, and the board is
  refreshed after the third instead of re-asking an argmax that cannot move.

- **`HF_TOKEN` fetches the detector weights from a private repository.** The
  download sends it as a bearer token when it is set, and nothing otherwise.

- **Every selector and URL pattern is in one config file.**
  `captchakraken.config.json` at the repository root holds each vendor's
  `hosts` and selectors in detection order, the generic fallbacks, and a
  `custom` entry of your own; both ports load it by default (`selectors` in
  `PageSolverConfig` / `CaptchaKrakenConfig`, default `DEFAULT_CONFIG_PATH`).
  Pass the path of a file of your own, or the parsed object: it is laid over
  the default, so it holds only what it changes. A bad key raises
  `SelectorConfigError` naming the file and the key. `load_config` /
  `loadConfig` load one. The table is byte-for-byte the one the code held.

- **Your own selectors.** `customSelectors` (`custom_selectors=` in Python, a
  `VendorSelectors`) is one vendor entry of your own, in the built-in table's
  shape, for a captcha the table does not know. It is detected before every
  built-in vendor, reported as `unknown`, and its submit, text box, refresh and
  slider controls are tried before the generic ones. An entry that names no
  `widget`, `challenge` or `checkbox` is refused when the solver is built.

- **A lite element detector for small machines.** Two detectors are released:
  `standard` (ResNet-18) and `lite` (MobileNetV3, about 100 ms a board on one
  vCPU), trained on the same data. `detector` in `captchakraken.config.json`
  picks one: `auto` (the default) runs `lite` on two usable CPUs or fewer, a
  container's CPU quota included, and otherwise times one board once and runs
  `standard` when it fits in 200 ms; the verdict is cached per machine. Only
  the chosen weights are downloaded. `CAPTCHA_KRAKEN_DETECTOR_MODEL` overrides
  the config. `lite` does not find a box that fills the whole screenshot, such as
  GeeTest v4's "click to verify" bar; the driver clicks that bar through its
  `box` selector and never asks the detector.

### Changed

- **Grids and checkboxes are found by a CNN, and OpenCV is gone.** `find_grid`
  and `find_checkbox` read an element detector (a small Mask R-CNN) that runs
  on the CPU through onnxruntime, about a quarter of a second per board. Its
  weights (124 MB) are downloaded once on first use into the state directory
  and checked against a pinned hash; `CAPTCHA_KRAKEN_DETECTOR` names a local
  file instead. Image and video I/O moved to Pillow and PyAV, and the slide and
  hold trackers to numpy and scipy, with the same measured thresholds.
  `opencv-python-headless` is no longer a dependency; `onnxruntime`, `scipy`
  and `av` are. onnxruntime ships no Intel-macOS wheel, so the client no longer
  installs there.
- **Only the grids the grid model was trained on reach it.** reCAPTCHA's 3x3
  and 4x4 and hCaptcha's 3x3 are asked as grids; a grid from any other named
  vendor goes to the model trained on that vendor. A caller that names no
  vendor (the CLI, a script) keeps both shapes.
- **Animated boards are cut faster.** Keyframe extraction measures each pair
  of frames once; it re-compared the same screens about seven times over.
- **`customSelectors` / `custom_selectors=` is deprecated** in favour of
  `custom` in a `selectors` file. It still works, and wins over the file's
  entry when both are given.

- **A pointer answer carries both the point and the element id, and how sure
  each is.** Every slot now also reads the number drawn on its element, decided
  apart from the point. `checks` in the answer gives the action's, count's and
  moment's probabilities, and per slot its point's probability, the element it
  read with that read's probability, and `under`: the element its point lands
  on. `checks.agree` says whether the two name the same element on every slot
  (None on a plain board). The packed decision vector grows to six values per
  slot, so a checkpoint must be trained with this head to be served.

- **`mouse` mode hands a browser that humanises its own pointer one move per
  gesture.** The first move of each solve times one 3 px step against a
  zero-length move; under camoufox's `humanize` the step takes hundreds of
  milliseconds, and from then on the browser draws the path instead of
  re-drawing each of ours. Pauses and per-key typing are unchanged. A checkbox
  click under camoufox `humanize=True` went from 14-23 s to under 4 s.

### Fixed

- **A wrong reCAPTCHA answer is asked fresh, not as missed tiles.** The
  "Please try again" banner set the missed-tiles retry, the same as "Please
  select all matching images", so the next ask told the model it had
  under-selected on a board it had answered wrongly. Only the under-selection
  banner sets it now.
- **A grid whose cells the detector half-misses is still a grid.** On two real
  reCAPTCHA 4x4 photo boards it read 14 and 17 cells: a faint gutter merged
  two tiles, or split none. When the cells do not make whole rows, `find_grid`
  takes the lattice they mostly fill (three in four slots, every row and
  column seen), counted from the spacing between cells, and puts each tile in
  its slot. Boards whose cells fill no lattice are refused as before.
- **A HUMAN or FunCaptcha press-and-hold is held until it says it is done.**
  These buttons complete on their own once full and verify only after drawing
  their done state; let go at full and they reset. When the answer named the
  fill's end, both drivers let go the moment the fill reached it, and a correct
  answer usually failed. They now hold until the widget reports success,
  closes, or its finished picture sits still. A hold graded on where it is let
  go, such as a line filled to a mark, is still released at the mark; a
  `customSelectors` / `custom_selectors` entry is that kind unless it sets
  `holdCompletes` / `hold_completes`.
- **Cloudflare Turnstile's tick box is found.** The on-screen finder looked only
  for a dark outline on a light panel, so a dark-theme widget (and `auto` on a
  dark-mode system) reported "no tick box to click" on every attempt. It now
  reads both themes. And a widget still showing "Verifying…" is looked at again
  until `detectionTimeoutMs` instead of failing on the first capture; one that
  passes without drawing a box is not clicked.
- **The mouse never jumps.** The recorded movements a reach is drawn from were
  sampled up to 250 ms and 560 px apart, so the page saw the cursor vanish and
  reappear, and a short reach swung far off its line (a 5 px move went 61 px
  wide). Both drivers now send an event at least every 8 ms and 16 px, and keep
  a reach within 15% of its length of the straight line.
- **Waiting on a reCAPTCHA tile is calm.** The driver reached for a different
  reloading tile on every 250 ms poll. It now rests on one tile and drifts a few
  pixels every second or two.
- **A reCAPTCHA board is asked about once it has loaded.** The grid gate gave up
  after `gridLoadTimeoutMs` and asked about a half-painted board. A tile still
  painting is now waited on up to three times that, or the solve's deadline; a
  blank tile that has stopped changing counts as loaded.
- **A pointer click is never sent twice.** Two of the pointer's click slots
  picking one token answer one point, and on a tile board the second click
  deselected the first. Repeated points are dropped (Python).
- **GeeTest v4 opens its own puzzle.** The "Click to verify" bar is clicked as a
  checkbox, where it is, and only while no puzzle is open; it was not detected,
  and the puzzle waited for a person to open it.

### Changed

- **`hcaptcha_images_timeout_ms` is `board_images_timeout_ms`**
  (`boardImagesTimeoutMs`), and its phase is `board-images`: the wait runs for
  any vendor whose config lists `images`, not only hCaptcha. The old option
  name is still read, and `Phase.HCAPTCHA_IMAGES` is an alias; only the key in
  a result's phase timings reads `board-images` instead of `hcaptcha-images`.
- **`CAPTCHA_RESAMPLE_LEVEL` is no longer read.** Re-asks were greedy at every
  level, so it never changed a request; a repeated answer still makes the
  pointer avoid the answers already refused.

- **`grid::<type>` templates in a `prompts.json` are not read.** No caller
  ever passed a puzzle type, so they never replaced the grid prompt.

## [3.3.0] - 2026-10-27

### Added

- **Prompt generation 4: the pointer.** A generation-4 model is a pointer, not a
  chat model. The client POSTs the bare board (or the `clipvideo`-cut frames) to
  `{base_url}/pointer` and never runs `find_grid`. The server numbers every
  element its detector finds, outlining each by its mask, and reads the answer
  from one prefill: no token is generated. The answer is generation 3's shape,
  always with points, plus the number of the element under each point when one
  was found (`ids`, `from_id`/`to_id`, `handle_id`). It is served by a vLLM
  plugin (`captchakraken.pointer.vllm_plugin`, registered via the
  `vllm.general_plugins` entry point) behind `python -m
  captchakraken.pointer.server`. `LATEST_PROMPT_VERSION` is unchanged.
- **Prompt generation 3: one prompt for every puzzle.** `BUILTIN_PROMPTS["3"]`
  is a single `general` prompt; the puzzle's type is never named and a
  generation-3 model's `experts` are never routed to. A grid the driver finds is
  sent with its cells numbered and read by the ids the model names. Generations
  1 and 2 are unchanged and `LATEST_PROMPT_VERSION` stays `"2"`.
- **A `hold` action.** Both drivers press and hold until the widget reports
  success, closes, or finishes drawing its progress (12s cap), and always
  release. Press-and-hold widgets are detected by their host-page container.
  A generation-3 hold can name where to let go —
  `{"action": "hold", "press": [x, y], "from": [x, y], "to": [x, y]}` — and
  then the driver follows the fill from `from` and releases when it reaches
  `to` (new `fill-step` CLI command), timing the release between looks.
- **The generation-3 prompt says what order several clicks or drags go in**: the
  order they must be done, else increasing — by number when the things are
  numbered, otherwise top to bottom and left to right within a row. It is the
  order a generation-3 model is trained to answer in.
- **A `refresh` action.** A generation-3 model can ask for a new puzzle instead
  of solving one a person would not; the driver presses the vendor's reload
  control (new `refresh` selector table) or the model's point on it, and does
  nothing more on the replaced board.
- **Prompt generation 3 watches an animated captcha as a video.** A model on
  generation 3 is sent the recorded frames as one video and answers the moment
  it acts on as `"t"`, in seconds; `CaptchaSolver.solve_animated` picks the
  video or the keyframe stills by the model's generation. Generation 2 models
  are unchanged. The local vLLM is started with the video flags it needs.
- **A `slide` action, steered by what the handle moves.** A generation-3 model
  answers a slider with the handle, a point on the part it moves, and where that
  point belongs. Both drivers press the handle, nudge it, track that part on
  screen — a jigsaw piece, a picture that turns, a piece the pointer carries —
  and steer until the point is on its target. No selector is read and no
  handle-to-piece ratio is assumed. The tracker is the new `slide-step` CLI
  command.
- **Five more vendors are found and driven by the general solve loop**: AWS WAF,
  CaptchaFox, Dingxiang, Arkose FunCaptcha and Proton's own captcha. Each is a
  row in the selector table of both drivers, read off the markup the vendor's
  own page ships: AWS WAF's card (in an open shadow root, which Playwright
  pierces), CaptchaFox's "I am human" box and the puzzle modal it opens,
  Dingxiang's popup card, the Arkose frame on the host page, and Proton's
  `/core/v4/captcha` frame. The `puzzleSource` / `puzzle_source` value and the
  `X-CK-Vendor` header name them `awswaf`, `captchafox`, `dingxiang`,
  `funcaptcha` and `proton` instead of `unknown`.
- **A button labelled Confirm submits a round**, after Verify, Next, Submit and
  Skip. AWS WAF's card has no other submit control.
- **Each JS solver can have its own endpoint.** `new CaptchaKrakenSolver({ baseUrl })`
  sets the OpenAI-compatible base for that solver; it defaults to
  `VLLM_BASE_URL`. It decides the model name sent (`--model`), and the engine
  each solve and outcome report starts is given it as `VLLM_BASE_URL`, together
  with the solver's own `apiKey`. One process can now drive solvers that talk to
  different servers with different keys without one environment variable
  routing them all. Nothing changes when the option is absent.

### Changed

- **The pointer overlay's numbers are drawn at 3x.** Each tag's digits are
  15x21 px with 3 px strokes, so a digit spans more than one vision patch. The
  look is part of a pointer model's input: models trained on the old overlay
  must be retrained.

### Changed

- **The pointer overlay's numbers are drawn at 3x.** Each tag's digits are
  15x21 px with 3 px strokes, so a digit spans more than one vision patch. The
  look is part of a pointer model's input: models trained on the old overlay
  must be retrained.

### Fixed

- **The pointer's point offset head learns.** It normalises its input and
  answers linearly, clamped to the token when deciding, instead of passing raw
  hidden states through a tanh that one optimiser step could saturate. Its
  weights change shape (`offset.0` is now a LayerNorm): retrain, then re-export.
- **A board the model has no answer for is skipped.** Both ports pressed on
  re-asking the same board until the loop cap (~30 s); they now press Skip for
  a new one, as the empty-plan path already did. An unread text captcha is
  still never submitted empty.
- **hCaptcha boards reach the right expert more often.** A 6x3 card board is
  no longer read as a 3x3 of tile pairs when the frame's scrollbars shift it
  (macOS), and an off-centre 3x3 photo grid is no longer missed. Routing over
  13,325 captured live boards (every vendor) is unchanged.
- **reCAPTCHA Enterprise is detected.** An Enterprise sitekey serves the
  checkbox and the challenge from `/recaptcha/enterprise/`, which the table's
  `/recaptcha/api2/` selectors never matched, so the page read as "no captcha".

### Removed

- **The `track-piece` CLI command** and the diff-based piece finder behind it.
  `slide-step` replaces it, for generation-2 answers too.

### Security

- **Pillow 13.0.0** (`pillow==13.0.0`, was 12.3.0): 12.3.0 carries CVEs that
  13.0.0 fixes, and the exact pin kept downstream projects on it (#70).

## [3.2.2] - 2026-10-18

### Changed

- **The mouse no longer kinks as it arrives.** Both drivers move to Cursory
  2.1.0 (`cursory==2.1.0` in Python, `cursory-js@2.1.0` in JS), which morphs the
  recorded movement onto the requested endpoints before roughening it and fades
  the jitter and knots to nothing at both ends. A move used to be able to swing
  a few pixels past its target and come back in its last samples; it now leaves
  and arrives the way the person who recorded it did. A seed gives a different
  path than it did on 3.2.1, and the two drivers still agree on it bit for bit.

## [3.2.1] - 2026-10-15

### Fixed

- **A widget drawn inside an enclave frame is found again.** One vendor's newer
  loader puts no frame on the host page: every frame it draws sits inside a
  full-viewport enclave iframe, one per render, and only the visible enclave
  holds the open challenge. Detection only searched the host page, so a
  challenge that was on screen read as "no captcha", and the error blamed the
  selector table. Both drivers now read every host-page selector inside each
  visible enclave as well — detection, the solved and fresh-round checks, the
  verdict banners and the refusal screen — so the token the vendor writes
  inside the enclave counts as a solve. A hidden enclave is skipped. The
  enclave and the vendor's invisible-checkbox frame are no longer counted as
  markup the table missed.

## [3.2.0] - 2026-10-07

### Changed

- **A solve gives up only when the vendor refuses to serve you, when
  `max_solve_loops` is spent, or when `overall_solve_timeout_ms` /
  `overallSolveTimeoutMs` (still 45 s by default) runs out.** A refused answer, a board that would not
  screenshot, an answer the widget could not use, the same answer twice, a
  second under-selection banner and a round that pressed nothing each ended the
  solve early before, often with loops still in hand. Each now counts one loop
  and the next round goes again. The one exception is a board the model answers
  identically after every resample: a third identical answer still ends the
  solve, as `max_no_progress_rounds` / `maxNoProgressRounds` (default 2) says. A round that performed nothing starts the next
  at once; only a widget caught mid-transition (a stale handle, a board that
  would not screenshot) pauses `stale_element_backoff_ms` /
  `staleElementBackoffMs` first. `UnsupportedChallengeError` is raised once every
  loop came back unusable; a solve that runs out of loops says what its last
  failed round was. The time budget, a closed page and hosted API refusals still
  end a solve at once. `max_stale_element_retries`, `max_unsupported_resolves`
  and `post_solve_delay_ms` (and their TypeScript twins) are deprecated and
  ignored; they will be removed in 4.0.

- **`solve()` waits for a widget the page has not drawn yet.** Calling it
  straight after `goto(..., wait_until="domcontentloaded")` failed every time on
  a demo page whose frames arrived a moment later. Detection now polls for up
  to `detection_timeout_ms` / `detectionTimeoutMs` (default 15000) before
  raising "no captcha", and that wait is not charged to the solve's time budget.
  A page with no captcha at all now takes that long to say so; set it to `0` for
  the old fail-fast behaviour.

- **"No captcha" says why.** The error used to claim the vendor's markup had
  changed whenever its code was loaded. It now says so only when a vendor frame
  is on screen that no selector matches; loaded code with no widget is reported
  as that.

- **The npm package ships only what it runs**: the driver and the Python engine
  source it installs. The engine's examples, Dockerfile and bytecode caches are
  no longer in the tarball.

### Added

- **The vendor's own verdict decides each round.** Both drivers listen to the
  page's network for the vendor's answer-check response and read whether the
  round was accepted or rejected, a new board was dealt, or the vendor refused
  to serve at all. An accepted verdict ends the solve; a rejected one counts the
  loop; a refusal ends it with `VendorBlockedError` (Python) or an `Error`
  saying so (TypeScript). Vendors whose answer is not readable are judged by
  the page's done-signals, as before. The verdicts are on the result as
  `SolveResult.verdicts` / `result.verdicts`.

- **Outcome reports carry the vendor's verdict, the vendor and the site.** The
  hosted API is told whether the vendor accepted the solve, and hosted requests
  send `X-CK-Vendor` and `X-CK-Site` (the page's hostname only — never its path
  or query). Neither can be overridden through `CAPTCHA_KRAKEN_EXTRA_HEADERS`.

- **Hosted requests also send `X-CK-Widget-Host`:** the hostname the captcha's
  own frame was served from, never a path or query. Like the site, it cannot be
  overridden through `CAPTCHA_KRAKEN_EXTRA_HEADERS`.

- **A model name the hosted API no longer routes is called out once.** Pinning
  a name that is neither a routing alias nor one of its experts is answered by
  an older model; both ports now log one warning saying so, in the same words.
  Remove the pin (`CAPTCHA_LORA_NAME` or the `model` option) to use the current
  model, or set `CAPTCHA_KRAKEN_MODEL_WARNING=0` to silence it.

### Fixed

- **The page no longer flickers while the solver looks at it.** Every picture
  the solver took was an element screenshot, and in a headed Chromium each one
  made the whole page repaint at the element's size for a frame — the page
  visibly flashed and jumped on every look, dozens of times a solve. Both
  drivers now take one screenshot of the whole viewport and cut the widget out
  of it themselves, which repaints nothing and is about twice as fast (35 ms
  against 69 ms measured on a checkbox, 68 ms against 91-103 ms on a challenge
  board). The picture the model sees is unchanged: same region, same size, same
  pixels, at any device pixel ratio. A widget larger than the viewport is still
  photographed on its own, and so is any widget on a page laid out wider than
  the device and zoomed out to fit (a desktop page on a phone), where the
  viewport capture is not in the widget's coordinates. The structural `Page` type gains `screenshot()`,
  which every Playwright page already has; `fromPuppeteer()` supplies it.

- **A checkbox is ticked, not studied.** The "I'm not a robot" box used to go
  through the same round as a puzzle: the solver waited for it to "paint",
  filmed it for four seconds, and when it could not find the box on the picture
  asked the model where to click — one measured solve spent 70 screenshots and
  three model responses on a checkbox before the puzzle had even opened. The box
  is now clicked through the page itself, and where it cannot be reached that way
  it is found on a single picture without the model. The solver then waits for the
  challenge to open or the box to tick instead of clicking it again. On a demo
  page the challenge now opens about 3.5 s into the solve (12-29 s before), with
  no model response spent before it.

- **A still puzzle is no longer mistaken for an animated one because the
  pointer was resting on it.** A button or picture under the cursor changes as
  it is hovered, and the solver read those changes as the puzzle moving: after a
  wrong answer, a still puzzle could be filmed as a video and answered as one,
  adding up to half a minute. The pointer now leaves the puzzle before the
  solver decides whether it moves, and pictures taken while the puzzle is still
  reacting to the pointer are left out.

- **A hosted outcome report that fails is reported, every time.** A 404 from
  the hosted API used to switch outcome reporting off silently for the rest of
  the process. It is now a warning on each failure; only a self-hosted endpoint,
  which has no such route, switches reporting off. The TypeScript driver now
  surfaces the same warnings and, like Python, stops asking a self-hosted
  endpoint after its first 404.

## [3.1.0] - 2026-09-18

### Fixed

- **A round is decided from the board it can see.** Two questions open every
  round, and both were asked before the widget had necessarily drawn anything:
  WHICH EXPERT answers it, read out of the DOM as "is there a text box in
  here", and WHETHER THE BOARD CYCLES, read off its motion. A vendor frame that
  has resolved but painted nothing holds no text box, so a distorted-text board
  went to the still expert and only the second round asked about it as text;
  and a classifier that started on a widget still arriving spent its window
  there and called a board that cycles a still — which is then answered from
  one screen, clicked, and refused. The round now waits for the board to paint
  before it asks either question. That wait is not new: it is the one the round
  already paid a few lines further down, moved ahead of the two decisions that
  depend on it. Measured on the fixture suite, both ports: a distorted-text
  board is asked about as text on its first round and solves in 4-6s against
  ~10-16s.

- **A recording that has ended still answers "is this board cycling".** A
  speculative round films the widget while the model reads one screen of it,
  then asks the film whether the board moved. On a slow round the ask outlived
  the recording, and the verdict then fell back to "a screen came back" and
  ignored the screens the film actually held — so a board that cycled for its
  whole window read as a still, and its one-screen answer was pressed onto a
  widget that scores behaviour. A finished film is now read by the same rule as
  one still rolling, off its own clock rather than the wall's. JS only; the
  Python port films that decision synchronously and was never exposed.

- **A solve the vendor accepted is no longer lost to a closing widget.**
  `answer_needs_element_box` called `.get` on each action, but the planner
  returns TYPED actions as readily as dicts, so it raised
  `AttributeError: 'ClickAction' object has no attribute 'get'`. It runs only
  when the element has no bounding box — which is what a widget that is CLOSING
  looks like, and it closes because the answer was accepted. Measured against
  the hosted endpoint: five puzzle types graded `solved: true` on the board and
  then ended the attempt with that error. The reader now takes either shape; a
  widget with no box is asked whether the captcha is solved before the attempt
  is failed; and `bounding box of captcha element` joins the stale-handle
  patterns, which the JS port has always had. Twelve attempts across six types,
  0 lost solves.

- **One ask cannot outlive the solve it belongs to.** A request in flight
  cannot be cancelled — the deadline is only read between steps — so the
  timeout it was SENT with is the only thing bounding it. The planner sent
  every request with a hardcoded 120s, 2.7x the whole 45s solve budget, and the
  JS port ran the inference CLI as a child process with no timeout at all.
  Measured against the hosted endpoint: one ask hung, gave up after ~124s with
  "the write operation timed out", and the attempt ran 143.3s of which 123.9s
  was that single call. The caller now passes what is LEFT of its budget, with
  a 10s floor so a nearly-spent budget still buys a real attempt, and the child
  process is killed rather than waited on.

- **An answer with nothing to execute is not proof the page is stuck.** The
  driver aborts a solve when a round performs no interactions, which is right
  for a page with nothing to press and wrong for an answer it simply could not
  use. On an animated board that is what a still answer looks like: measured
  against the hosted endpoint, a board came back as a drag with no source box,
  the driver logged "slide action, but the widget has neither a slider nor a
  draggable piece", and the solve ended 6.0s into its 45s budget with the
  recording never taken — three animated types failed every attempt that way
  while the same boards solved on another adapter. Such a round now buys the
  recording path one look before the solve is abandoned, in both ports. A page
  that takes nothing at all still gives up, one round later than before.

- **A board the vendor replaces ends its film.** The whole-solve camera lets a
  recorded answer be reused once — the widget refuses it, the no-progress fence
  spots the repeat, and the next round re-asks on a longer film. That reuse was
  never bounded to the board it was cut from, so when the vendor dealt a
  DIFFERENT puzzle the plan survived it and the next animated round replayed the
  previous board's coordinates onto the new one. Measured live on a vendor demo
  page, a keyframe answer cut from one board was pressed onto a board two deals later
  — landing on the reference photo in the banner, then submitting, which with
  nothing selected reads as Skip. Six rounds could pass without a real attempt.
  The film, the animated verdict and the slice now end the moment a next round
  paints, which is what `stopAnimatedFilm` already documented.

  The second look is per board too, and so is what arms it. A new board used to
  inherit the arm: in Python a failed round armed it at every loop head, and in
  JS a repeat seen on any board kept it armed. With each board granted its own
  look, that filmed every still board dealt after a solve's first miss, even
  boards nobody had answered yet: 28.8s of recording in a 48.3s session, against
  the 45s budget. Now only a board that failed and is still up gets its second
  look.

- **Python honours the recording budget at the top of every round.** A
  recording extends the solve's deadline once, and the checks inside a round
  already read the extended deadline. The loop head did not: it compared
  elapsed time with the bare `overall_solve_timeout_ms`, so a video solve that
  had been granted its recording budget still quit at round 5 once 45s had
  passed. JS always counted the grant there, so on a five-board video fixture
  the two ports gave different answers. The timeout message now says how much
  was granted, as JS's does.

- **The recording does not stop when the answer is sent.** Builds directly on
  "drop the ANSWER, keep the FRAMES": the frames now grow, because the camera
  keeps running. Re-asking the same frames puts the same question up and gets
  the same answer back, which cannot help a board whose answer sat on a screen
  the first window never caught. The
  recording of a cycling board now runs for the whole solve instead of stopping
  at the first answer, so each round asks against a strictly longer film. Before
  this, the stored answer was reused unchanged — greedy sampling over the same
  frames gives the same answer — and the no-progress fence ended the attempt at
  round 3 of 6 with half the budget unspent. Boards whose answer sat on a screen
  the first window missed could not be solved at all. New knob
  `videoFilmMaxMs` / `video_film_max_ms` (default 120000) bounds the recording;
  it is a safety net, not the working limit.

- **One film, one board.** A film that runs for the whole solve is only better
  while it is filming the same board, and a vendor that refuses an answer
  sometimes deals a fresh puzzle rather than the same one again. Keyframes cut
  across both states describe neither: the frame the model names is one the
  widget will never show again, so the click waits out the whole keyframe
  timeout for a picture that is gone. The film is now cut where the answer
  LANDED, and only on proof the board was replaced — it repeated a screen, and
  none of what it repeated was in the film. A board whose screens keep coming
  back is still re-asked over the whole film; a board that never repeats a
  screen has not been replaced, it has simply never repeated.

- **A refused animated answer is re-asked against the board that is there.**
  The JS port re-sliced the instant the widget refused, with the camera paused
  since before the click — so the "grown" film held not one frame of the board
  then on screen. It now waits for that board to show itself first: one frame
  when it is the same board, a window when it is not.

- **The burst no longer films the tail of its window flat out.** The frame that
  would land past the ceiling declined to SLEEP rather than ending the
  recording, so from there the loop ran at whatever rate the camera returned. A
  ceiling that is not a whole number of frame intervals always leaves such a
  tail; measured, that was 2487 frames in a 150 ms window, every one of them
  handed to the slicer. This was not only a video bug — it was corrupting the
  animated second look's clip on ordinary still boards too.

  Together these take an animated board from 66-73 verify-to-verify rounds
  across the fixture suite down to 53, with the same pass rate.

### Changed

- **Abyss is what the hosted API serves.** The client names an Abyss expert on
  every request to our endpoint and is answered by it; an older client, or a
  request that names no model, still gets Twilight v1.2. Nothing is gated on the
  account, so the `model_not_licensed` and `model_not_serving` error codes are
  gone from both ports. Licensing is about downloading weights, and Abyss has
  none to download.

### Removed

- **The debug-only CLI subcommands are gone:** `find-move`, `find-movable`,
  `is-empty-cell`, `is-cell-selected`, `is-cell-changing`, `wait-for-cell-loaded`
  and `check-movement-batch`. Nothing in either driver called them. The grid
  "Move" pill detector (`move_indicator.py`) went with them.
- **`trajectory.py` / `trajectory.ts` are gone.** Both humanizers call Cursory
  directly. The drag-overshoot redraw and the finger contact-wobble along a swipe
  were our own modelling on top of the recordings and are removed; the tap
  wobble stays.
- **The `CAPTCHA_DEBUG=1` image dumps are gone** (`latestDebugRun/`,
  `debug_runs/`, the reCAPTCHA grid trace). The flag still prints diagnostics to
  stderr. `ImageProcessor` keeps only the frame-diff primitives, `overlay.py`
  only the numbered-box overlay the model reads.

### Added

- **Every closed set of names is an enum, exported from both packages.**
  `captchakraken.kinds` (Python, `StrEnum`) and the `kinds` exports of the JS
  package (`as const` objects) carry `Vendor`, `ActionKind`, `RetryMode`,
  `PromptFamily`, `HumanizationMode`, `PauseKind`, `Outcome`, `ErrorCode` and
  the driver's verdicts and phases, mirrored one-for-one. The wire is unchanged:
  every member serialises as the string it always was, and a plain string still
  type-checks on the JS side. A value off the wire that is not a member now
  raises instead of passing through.

### Changed

- **The codebase is about half its former size** with the same public surface
  and the same behaviour: the five screenshot-poll loops in each driver share
  one, the two burst recorders share one, and the CLI is a dispatch table.
  Comments are one or two sentences that say why; every measured constant keeps
  its measurement beside it, and the longer stories moved to
  `TRIBAL_KNOWLEDGE.md`. `estimatedCost` on the JS `SolveResult` is now computed
  from the gateway's usage rows only; the stale per-model price table is gone.

- **Python 3.10 is no longer supported.** `requires-python` is now `>=3.11`.
  This is the breaking half of the mouse change rather than a pinning detail:
  `cursory` declares `Requires-Python >=3.11` and requires `numpy~=2.3.3`, which
  declares the same, so 3.10 could not be kept by choosing different pins —
  there is no version of either that runs there. 3.10 reaches end of life in
  October 2026. If you are on it, stay on 2.10.x until you can move; the two
  clients are otherwise unchanged in what they ask of you.

### Changed

- **The mouse now moves like a recording, not like a curve.** `mouse` device
  trajectories come from [Cursory](https://github.com/Vinyzu/cursory) (Python)
  and [cursory-js](https://github.com/JWriter20/cursory-js) (TypeScript), which
  search a database of thousands of movements recorded from real people, morph
  the closest match onto the requested endpoints and re-noise it. It replaces a
  Bezier arc with a Fitts's-law duration, an ease-in-out profile, speed-scaled
  jitter and an overshoot-and-correct — a closed form, and findable for being
  one whatever its constants are.

  **The two clients now share one mouse rather than resembling each other.**
  `cursory-js` is a port rather than a rewrite; both reduce to the same numpy
  PCG64 stream, so a seed produces the same trajectory in either language. The
  parity that used to be statistical is pinned exactly, timings included.

  Move durations track the old model at the median with a considerably longer
  tail, which is what people look like. The **touch** device is unchanged and
  stays ours: Cursory records mice, and a finger is not a slower mouse.

- **`numpy` moves from 2.2.6 to 2.3.5** in the Python client, because Cursory
  requires `numpy~=2.3.3`. The old pin was ours — OpenCV asks only for
  `numpy>=2`. This conflicts with `numba`, which arrives only under the
  `[serve]` extra for self-hosting vLLM and is never imported by the solver.

- **The JS client has a runtime dependency for the first time** (`cursory-js`).
  It previously had none.

- **Third-party notices now ship with both packages.** Cursory is
  LGPL-3.0-or-later and is used as an ordinary installed dependency — declared,
  resolved by your package manager, never vendored or bundled — which is the
  arrangement that licence is written for. See `NOTICE`.

### Added

- **GGUF builds — `CaptchaKraken/CaptchaKraken-v1.2-GGUF`.** The v1.2 merge for
  **Ollama**, **LM Studio** and **llama.cpp**, so the model runs without vLLM
  and without a GPU. One repo holds `Q4_K_M` (5.6 GB), `Q8_0` (9.5 GB) and `F16` (17.9 GB).
  Registered in `models.json`, so the client resolves generation-2 prompts and
  the right pixel budget for it like any other published model.

  **`mmproj-F16.gguf` is required.** It is the vision half of the model, and a
  runtime given only the weights loads a text-only model that does not error —
  it answers every puzzle without having seen the image. It stays full
  precision in every build: quantising the half that reads a small picture
  costs far more accuracy than the space it saves.

  **Thinking is off unconditionally, so a plain request just works** — in
  Ollama, LM Studio and llama.cpp alike. All three turn thinking on by default
  for any template that mentions it, and with it on the answer goes to
  `reasoning` while `content` comes back empty, on every puzzle, with no error.
  A better default would not have survived them, so the branch is gone: these
  weights carry the empty-think prefix on every training row.

  Ollama names a model after whatever you pulled it as, so that name can never
  match a registry entry. Set `CAPTCHA_LORA_NAME` to what `ollama list` shows
  and `CAPTCHA_LORA_ADAPTER` to the repo id — the first is what goes on the
  wire, the second is what decides the prompts and the resolution. See
  [Self-hosting → GGUF](./docs/self-hosting.md#gguf-for-ollama-lm-studio-and-llamacpp).

- **`examples/with_local_gguf.py`.** One image, no browser — the shortest way to
  prove a local Ollama or LM Studio server is wired up before pointing a real
  browser at it.

### Fixed

- **The JS mouse no longer guesses a 1920x1080 window under camoufox.** camoufox
  opens its context with `viewport: null`, so `viewportSize()` is null; the
  driver now asks the window for `innerWidth`/`innerHeight` and clamps the
  path only when it knows the edge, exactly as the Python port does. A
  coordinate pinned to a guessed edge is what deadlocked camoufox's mouse
  (upstream #225). `PlaywrightPage` gains an optional `evaluate`, forwarded by
  the Puppeteer adapter.

- **A burst now lasts `videoBurstDurationMs`, not that many frames.** Both
  clients decide "is this board animating?" by watching it for a window long
  enough to outlast one cycle's dwell — a window in milliseconds, which both
  spelled as a count of frames at `videoBurstFps`. The loop paces itself but
  never drops frames, so a camera slower than the interval stretched the window
  instead of thinning it, and a fast one reached the count before the window
  had passed.

  The gap is not small on a phone. One element screenshot costs 15.8 ms on a
  desktop browser and 183.5 ms under mobile emulation, which is the device
  pixel ratio alone — so a board that took 4.0 s to call still on a desktop
  took 8.3 s on a phone, holding an answer that had been ready for six of them,
  and the ceiling stretched the same way on boards that never settle.

  Both windows, both clients, are now milliseconds. Nothing about the verdict
  changes — the same evidence decides it, just inside the budget that was
  always written down.

- **A recording reports the frame rate it achieved.** It logged
  `videoBurstFps` regardless, and the keyframe slicer dates frames by that
  number, so a clip captured at 5.4 fps was timestamped as though it ran at 10.

- **Self-hosting said the merged builds were a prompt generation behind.** True
  when only the v1.1 merges existed; the v1.2 merges listed in the same table
  are generation 2.

## [2.8.0] - 2026-09-06

A model can now be a MIXTURE rather than a single adapter, and a model can now
say its weights are not yours to download. Both are facts about the model that
used to live in the caller's head.

### Added

- **Expert routing — `experts` in `models.json`.** A routed model is several
  LoRAs behind one endpoint, and the thing that picks between them is the
  **prompt family the request is about to send** (`grid`, `pixel`, `video`,
  `text`). That router already existed, so a request names its own expert with
  no DOM access, no image classifier and no cooperation from the caller. The
  family is a per-REQUEST argument, never solver state: a real solve changes
  family mid-solve, e.g. a board that reads as a grid and then a click round
  after the grid is rejected.

  **ABSENT MEANS NOT ROUTED, and that is the whole compatibility story.** Every
  model published to date declares no `experts`, so the client sends the single
  `lora_name` on every request exactly as it did before this field existed, and
  the bytes on the wire are identical.

- **Pin one arm — `expert=` on `CaptchaSolver` / `PageSolverConfig.expert` /
  `CaptchaKrakenConfig.expert`, `--expert`, `CAPTCHA_EXPERT`.** What a per-arm
  benchmark wants. Pinning against a single-adapter model **raises at
  construction** rather than being ignored: a run that quietly measured the
  generalist and reported it as the expert is a number nobody can catch.

- **`availability: "private"` — a third value, because the weights now exist.**
  `public` / `private` / `licensed` answer one question: can these weights be
  obtained, and by whom. `private` means the bytes are on the Hub and a token
  this account authorised opens them; `licensed` means there is no repo at all.
  So `fetch` refuses `licensed` and does **not** refuse `private` — an early
  refusal is a kindness for a model you could never download and a lie for one
  you can. `plan()` reports `needs_auth`, so `--dry-run` says "this needs a
  token" before the 401 rather than after it. An unrecognised value reads as
  `licensed`: both halves fail closed.

### Fixed

- **Grid detection estimates the pitch over gaps that could be a cell**, and
  refuses a shape no vendor ships. The previous pass needed every interior
  divider to be visible, so a board whose middle cells happened to be flat was
  read as no grid at all — the solver then saw nothing to click. Measured over
  the reCAPTCHA 3x3 corpus, this also lowers phantom selections on fresh boards
  (15 -> 12 over 1062 tiles); each phantom was a tile the solver would refuse
  to click.
- **Keyframe stills caught between two boards are dropped.** A frame sampled
  during the vendor's transition holds half of each board and is answerable as
  neither.

### Changed

- **The hosted `captcha` alias means the model we actually serve.** It had gone
  on naming the v1.1 weights that share the name as a local vLLM alias, so a
  hosted caller resolved prompts for a model the endpoint had stopped serving.
- **An unmapped or unrecognised prompt family degrades to the generalist,
  never a 400.** A caller prompting in their own words is the expected case for
  a shipped model; refusing one cost every distorted-text solve in production
  for a day.

## [2.7.0] - 2026-08-29

Humanisation stops being something the driver *is* and becomes something it
*has*. It used to be wired straight into the solver: every gesture was a
`page.mouse.*` call with a Bezier trajectory in front of it and a random sleep
behind it, and there was no way to ask for anything else — which meant no way to
drive a phone, and no way to turn it off when your stack already did it.

### Added

- **`humanization: 'mouse' | 'mobile' | 'none'`** (`humanization=` in Python),
  and **`humanizer`** for one of your own. Unset reads `CAPTCHA_HUMANIZATION`,
  then defaults to `mouse` — which is byte-for-byte what the driver did before,
  so nothing moves for an existing caller. The env var deliberately loses to
  anything set in code: which mode is right is a property of the page you are
  driving, not a deployment decision.

- **`'mobile'` — real touch events with finger kinematics.** It never touches
  `page.mouse`. A mousemove at a touch-only widget is the *wrong event*, not a
  weaker one: the page's touch handlers never fire and the solve fails for a
  reason nothing reports. What it does instead:
  - **no hover.** A move with nothing on the glass dispatches nothing at all,
    and the reCAPTCHA tile-hover and the idle drift during inference switch
    themselves off rather than emitting a cursor that does not exist.
  - **taps wobble.** A finger held for 90 ms does not report one unchanging
    coordinate — the contact centroid rolls a pixel or two under pressure. A tap
    with zero movement between `touchstart` and `touchend` is a synthetic tap.
  - **`generate_swipe`**, a separate motion model rather than the mouse one
    retuned. A finger leaves fast and brakes late (where a mouse hand is
    symmetric), bows far less, wanders low-frequency instead of jittering with
    speed, and **never overshoots** — that tell is a hand arriving past a target
    it cannot see under the cursor, and a finger occludes its own target.
  - Fitts's law with touch constants: a wider effective target (a fingertip is
    the 44 pt / 48 dp both platform guidelines are built around) and a slower
    intercept, so every gesture takes longer than its mouse equivalent.

- **Appium / WebdriverIO / Selenium support**, via `touchDriver`
  (`touch_driver=`). Gestures go out as **W3C pointer actions** with
  `pointerType: "touch"`, and a whole swipe is **one action chain with
  per-sample durations** — the kinematics are reproduced by the device rather
  than by a loop round-tripping over the wire, over which a 90 Hz path is not
  90 Hz at all. Press and release stay separate calls, because W3C input state
  persists per session and that is what lets the puzzle-slider driver press,
  screenshot, steer, screenshot and only then let go. Nothing imports Selenium:
  the payload is the raw protocol one.
  `touchTransform` / `touch_transform` maps CSS pixels onto screen pixels
  (`{scale, origin}`) — upstream is whatever `boundingBox()` returned, a handset
  wants device coordinates, and the difference is `devicePixelRatio` plus the
  chrome above the webview. Neither is guessable from inside the solver, so it
  is a parameter and not a heuristic.

- **`'none'`** — one move, one press, one release, and text in a single `fill()`.
  Roughly an order of magnitude faster on a slider, and detectable by anything
  scoring pointer telemetry. That is the trade, stated plainly: it is for your
  own fixtures, and for stacks that humanise elsewhere. Camoufox is the concrete
  case — its `humanize` juggler re-humanises every `mouse.move()` it is handed,
  and composing the two measured **82.1 s against 13.4 s** on one geetest slide.

- **`startingMousePosition` is now honoured on the first gesture too.** The
  camoufox origin-seeding step used to overwrite it with the window centre.

- **`SolveResult.phases`** — where a solve's wall clock went, in milliseconds
  per phase (`detect`, `settle`, `inference`, `mouse`, `await-verdict`, …), on
  both ports. The same partition `CAPTCHA_TIMINGS=1` prints to stderr, handed
  back to you instead: "the solve took 12s" is not actionable and "the settle
  monitor spent 4s of it" is. Phases nest, so one inside a differently-named one
  counts under both — the cursor drifting over the widget *while* the model
  generates is genuinely mouse time and inference time — and the totals can
  therefore exceed the elapsed time.

- **`stepScreenshotTimeoutMs`** (default 2000) — how long an `onStep`
  observer's snapshot may take. Separate from `elementScreenshotTimeoutMs`,
  which is sized for the picture the model reads. Ignored entirely when no
  `onStep` is set.
### Fixed

- **`captchakraken.__version__` said `2.6.0` while 2.6.1 was on PyPI and npm.**
  Nothing compared it against the manifest pip actually reads, so every caller
  branching on it — and every bug report quoting it — named a release that was
  not the one running. Now checked by a test.

- **The MCP server told every client it was `0.1.0`** while npm published
  `0.1.2`. `serverInfo.version` is what an MCP client logs and what a user
  quotes in a bug report, so the drift pointed every report at the wrong
  release. The CI handshake smoke now compares the advertised version against
  `package.json` and fails the build on a mismatch — the literal had nothing
  comparing it to anything, which is why it drifted twice without notice.

- **`CaptchaKrakenAPIError` is exported from the Python package root**, as it
  already was from the TypeScript one. `docs/hosted-api.md` tells every caller
  to branch on its `.code`, and that recipe did not work in one of the two
  languages the docs claim parity for: the type existed only at
  `captchakraken.errors`. Purely additive — the old import path still works, and
  `errors` imports nothing but `typing`, so this adds no dependency floor.

### Changed

- **The pointer position moved out of the solver** and into the humanizer, in
  both ports — a mode that dispatches no motion still has to answer where the
  next gesture starts. `SolveResult.finalMousePosition` /
  `final_mouse_position` are unchanged.

- **Every inter-gesture wait is named** (`tap`, `between`, `grab`, `drop`,
  `probe`, `settle`, `key`) and comes from the mode's own table, rather than
  from a literal at each call site. A finger dwells on a tap about four times as
  long as a mouse button is held, and neither number means anything to a caller
  who turned humanisation off. An unknown name yields no wait rather than
  raising, so a new pause site cannot break a humanizer written against an older
  release.

- **Solves are markedly faster, without moving any humanisation.** Nine waits
  came out of the driver, all of them found by asking `SolveResult.phases`
  where the time was going on solves that already *worked*. Across the full
  fixture suite, both ports: median solve 6.8s -> 5.7s, p95 33.6s -> 21.6s.
  No pause table, trajectory constant or gesture changed.

  - the reCAPTCHA grid driver now reports the Verify press as an interaction,
    so the caller polls for the vendor's verdict instead of taking the
    no-interaction wait — and can no longer abort a correctly submitted answer
    with "performed no interactions";
  - its round 1 no longer re-waits for a grid the caller has just waited for;
  - there is ONE wait after a round and it is polled, not slept: a round that
    finished the captcha now ends when the widget goes, not 1200ms later;
  - the widget's submit control is travelled to once, not twice;
  - the planner keeps ONE pooled connection instead of re-dialling the endpoint
    per inference (measured 258ms fresh vs 144ms pooled);
  - `ensure_server` decides an endpoint is remote before asking it for /health.

  Node-only, and the reason that port measured seconds slower per solve:
  `scrollIntoViewIfNeeded` and the `onStep` observer's snapshot are both now
  bounded (they inherited Playwright's 30s and the model's 8s budget, and both
  wait for the widget to stop animating — 8.0s of one measured 12.0s solve);
  the cursor drift during inference is interruptible; the interpreter and the
  adapter name are resolved once per solver rather than per inference; and the
  widget disappearing now ends the post-submit window for the eight vendors
  that ship no response token, as it already did in Python.

## [2.6.0] - 2026-08-19

A solve-timing release. Nothing here changes what the model answers; it changes
how much of a solve is spent waiting for things that cannot happen. The measured
end of it: a a reCAPTCHA 4x4 grid attempt that used to run 66.1s and fail now
gives up at round 4, and Tier 3 stops spending half its wall-clock on attempts
that had no way to succeed.

### Changed

- **The solve budget is 45s over 6 rounds**, down from 120s over 10
  (`overallSolveTimeoutMs` / `overall_solve_timeout_ms`, `maxSolveLoops` /
  `max_solve_loops`). A round costs ~4-7s once the waits below are paid, so six
  rounds is what fits; ten never did, and only ever expressed itself as a
  timeout. The cap is now a BACKSTOP — reaching it is a bug report, not a normal
  outcome.

- **The post-submit outcome window is 1000ms, polled every 75ms**
  (`postSolveOutcomeTimeoutMs` / `post_solve_outcome_timeout_ms`, and the new
  `postSolveOutcomePollMs` / `post_solve_outcome_poll_ms`). A WRONG answer spends
  the whole window by construction — the vendors emit nothing on a wrong answer,
  they just re-deal — so the only number that can size it is how late a real
  SUCCESS arrives: p50 360ms, max 528ms over 34 successful rounds across 20
  puzzle types. 2500ms was being spent in full on every unsuccessful round,
  25.5s of one 66.1s solve.

- **The image-select grid's image wait is bounded at 3s**, not 8 (`hcaptchaImagesTimeoutMs` /
  `hcaptcha_images_timeout_ms`). It is best-effort — the screenshot happens
  either way — so it should cost what a loading tile plausibly costs, not
  two-thirds of a whole solve.

### Added

- **A solve that repeats itself is abandoned** (`maxNoProgressRounds` /
  `max_no_progress_rounds`, default 2). At temperature 0 the model is a function
  of the picture, and every answer this driver produces is EXECUTED — so the same
  answer twice means the previous one already ran and the page is still asking
  the same question. Measured: nine identical click sets, each clicked, each
  rejected, ending at the round cap. 2 rather than 1 because the first repeat
  also escalates to a RECORDING, which is the one recovery still worth trying:
  a board that cycles reads as a still and answers the same way every round.

- **A per-solve phase budget**, printed to stderr under `CAPTCHA_TIMINGS=1`
  (Python). "The solve took 77s" is not actionable; "the settle monitor spent
  31s of it" is. Always accumulated, only printed under the flag, and printed on
  the way out of a FAILED solve too — that is the one whose time you want
  itemised.

### Fixed

- **A missing Appium `touchTransform` scale is now refused instead of
  dispatched.** The transform is the one part of the touch path that fails
  silently: hand it a wrong (or absent) `scale` and nothing raises anywhere —
  the W3C chain is valid, the device performs it, the finger lands somewhere
  else, and the solve fails looking exactly like a model that cannot read the
  puzzle. Same shape as the slider bug below, one seam over. A `touchDriver`
  with no `scale` on a page reporting `devicePixelRatio != 1` now raises on the
  first gesture and names the value to pass. An explicit `scale: 1` is taken as
  the caller's word that the coordinates are already mapped — unset and an
  explicit 1 are different facts, and only the first is checked. An unreadable
  ratio falls through to the identity: absent evidence is not evidence of a
  mismatch. `origin` cannot be measured from inside the page, so it is named in
  the refusal rather than guessed at.

- **The slider missed every attempt on a phone.** `executeSlide` closes a loop
  between two pixel spaces — it steers the handle in CSS pixels (`boundingBox`,
  the probe offsets, the slot the model named) and MEASURES the piece in the
  screenshot's pixels, where the CV masks the handle and reports what moved.
  Those are the same number on a 1x desktop, so the loop was right for a year
  and the two spaces were never told apart. At a device-pixel ratio of 2.625 the
  mask landed on a strip of empty card ABOVE the handle, leaving the handle the
  largest moving thing in frame; the widths came back 2.6x too wide;
  `solveSlideGeometry` threw them out as wider than the widget; and the drive
  fell back to open-loop guessing. Measured on the a GeeTest v3 slider fixture:
  0/2 ports on a Pixel 7 against 2/2 on the same three boards under a mouse,
  and 2/2 after. The scale is read off the shot rather than asked of the page —
  what the CV measures is the image, whatever the window thinks its ratio is.
  Both ports, same commit.

- **GeeTest's OK button was never pressed.** It ships as
  `<div class="geetest_submit geetest_disable">OK</div>` — invisible to both
  shapes the button finder knew, because a bare div carries no `role="button"`
  and "OK" is on none of the four word lists. A GeeTest board does not grade
  until you press it, so the loop re-read the same unchanged panel and
  re-answered it identically until the round cap: ordered icon-click scored
  0/31 and 0/13 while the model was answering CORRECTLY. Matched by CLASS, not
  by the word — `geetest_submit_tips` sits beside it, also reads "OK", and does
  nothing when pressed.

- **A readiness gate with nothing to check no longer reads as "not ready".**
  The last clause asked whether the challenge's example image had loaded and returned
  false when there was no example image at all, so a challenge with no tile
  grid, no canvas and no example polled out the full timeout and carried on
  regardless — 24.0s of a 45.2s solve, three times over. A gate can only report
  on what it can see; with nothing to check it has no opinion, and no opinion
  must not read as "not ready".

- **An `even` clip no longer waits 6s per click for a state that never
  recurs.** The slicer picks that mode precisely when the clip never revisits a
  picture it has already shown, so the keyframe gate can only run out its full
  window before clicking the coordinates it already had. It is also the normal
  case, not a corner: all 116 real clips are `even` and `cycle` has never fired
  on real footage. The gate stays for `cycle`/`static`, where a state does come
  back and waiting is the difference between the sprite and the background.

- **The Python port recorded CSS-animated widgets frozen.** Its burst took every
  frame with `animations="disabled"`, which fast-forwards finite animations and
  FREEZES infinite ones — right for a model-facing still, fatal for a recording.
  GeeTest's svg board came back as forty copies of one picture, the slicer
  honestly reported `mode=static`, and the solve went back to answering a single
  still. The TS port has passed `allow` since it hit this first; canvas-animated
  boards hid it there, because the flag does not touch canvas.

- **A widget that never renders reports "no captcha" again, not "still detected
  after N loops".** The render-wait cap was a flat 6 and a render wait consumes
  an attempt, so at `maxSolveLoops` 6 the loop ran out first and the branch never
  fired — turning the correct, benign answer for a reCAPTCHA v3 / invisible page
  into a hard error for anyone catching `NoCaptchaFoundError`. It is now tied to
  the loop count in both ports.

## [2.5.0] - 2026-08-18

### Added
- **Solve captchas as they appear.** `solver.watch(page)` (TS) and
  `PageSolver.watch(page)` (Python) install a watcher that probes the page and
  solves any challenge that becomes visible, so a script no longer has to know
  where a captcha might interrupt it. Exposed through camoufox as
  `watchCaptcha` / `watch_captcha`.

  It injects **nothing** into the page. The obvious build — a `MutationObserver`
  signalling out through an exposed binding — reacts faster and is the one
  design that cannot be stealthy everywhere, because a binding is a function on
  `window` and an observer is script a vendor can enumerate. Instead it drives
  the existing `detectCaptcha()` from the driver side on a timer, so there is no
  new detection surface on any launcher; under camoufox those DOM reads land in
  the sandboxed Juggler world for free, since that is camoufox's default for all
  Playwright evaluation. The cost is reaction time bounded by `interval_ms`
  rather than by the mutation.

  Python's blocks (`run()`) where TypeScript's returns a handle, and offers
  `poll_once()` for callers with their own loop: a sync Playwright handle cannot
  be driven from a worker thread, so a background watcher is not available to it.

### Fixed
- **Only a FADING reCAPTCHA is worth a second look.** The 3x3 driver re-solved
  every board until the model said `done`, so an ordinary "select all images
  with X" cost two inferences: one to answer it, and one to be told there was
  nothing left. Only the board that SWAPS a clicked tile out needs that, because
  only there does a click deal a photo nobody has read yet.

  The widget says which kind it is, in the reply it gives a click. A tile it
  KEEPS gets the small blue chip in its top-left corner; a tile it is REPLACING
  gets a large blue check across the middle and dissolves to white under it. A
  widget that swaps one clicked cell swaps them all, so the two are never on one
  board and one look at the tiles we just clicked settles it — and the chip is
  already what `detect_selected_cells` reports as `selected`, from the same
  per-poll CV call the driver was making anyway. Chip on every tile we clicked →
  press Verify, same as a 4x4.

  Ordering matters: a chip landing ZOOMS the photo out, which reads as
  `changing` on the very frame that shows the chip. Testing for the swap first —
  which is all the driver used to do — makes a chipped board look like a
  swapping one for as long as that animation runs, which is how the wasted round
  got spent. The verdict also needs EVERY clicked tile, because the two mistakes
  do not cost the same: calling a swapping board finished submits half an answer
  and burns the attempt, while calling a chipped board unfinished costs one
  inference, which is what the old code paid every time.

- **A photograph is not a selection badge.** `detect_selected_cells` runs BOTH
  badge tests on every tile, so the teal one — a small blue-teal disc
  with a white glyph, top-right — was applied to reCAPTCHA boards too, and it
  was two pixel COUNTS and nothing else: >=8 teal-ish pixels anywhere in the
  corner patch, >=2 near-white pixels anywhere in the same patch. Blue sky with
  a white pole in it satisfies both. The tile is then reported as already
  selected, `solver._solve_grid` drops it from the model's answer, and it is
  never clicked — a correct answer thrown away on a board where nothing was
  selected at all. On the synthetic corpus that cost a target tile on 9% of
  clean boards; on the real reCAPTCHA eval captures it fired on 3 boards of 39.

  What a badge has and a photograph does not is that the white BELONGS TO the
  teal mark — inside the disc, or hugging its rim. The counts stay as a cheap
  gate and the verdict now needs >=2 white pixels within 2px of the teal blob's
  convex hull. Phantom selections over 3051 tile corners of boards with nothing
  selected: 74 -> 15. Rendered badges found: 1200/1200, both the filled-disc and
  white-ringed renderings, 9-16px, colour-jittered and JPEG'd.

  Two pixels of slack, not zero, because the ringed rendering draws the white ON
  the rim and fragments the teal under it — a strict inside-the-hull test finds
  a quarter of those. Nor a delta-E on the badge's colour, which is the obvious
  tightening and the wrong one: pinning the hue drops recall to 40% under
  jitter, because we do not know that colour to a delta-E's precision. The
  reCAPTCHA corner chip was measured at the same time and is clean — 0 false
  positives on those same corners — and is unchanged.

- **The Puppeteer adapter was never actually verified.** Its header claimed it
  was "verified against Puppeteer 24.x" while nothing in the package touched it:
  there was no test for it, and Tier 3 drives camoufox on both ports. It is now
  covered by unit tests for every API delta it bridges, plus a live check that
  launches real Puppeteer and real Playwright and drives every member of the
  structural page surface through them (skipped when those libraries are not
  installed — this package still ships with zero browser dependencies).

  That verification found a real gap: `fromPuppeteer` did not forward
  `isClosed`, which the new watcher reads to end its loop. A Puppeteer-driven
  watcher would have polled a closed page forever.

- **Distorted-text captchas are typed, and puzzle-piece sliders are dragged.**
  Two answer families the model was already trained to produce and the driver
  silently threw away. `ActionPlanner._normalize_pixel` dropped both — a
  `{"action": "type", "text": …}` answer has no coordinate for any branch to key
  off, and the drag branch required BOTH ends, so the sourceless drag the
  "FOR PUZZLE PIECE SLIDER PUZZLES" clause explicitly asks for parsed to
  nothing. A perfectly correct answer became "unsupported".

  **Text.** The driver decides from the DOM, not the picture: a visible text box
  in the challenge selects the distorted-text prompt (`--text-mode` on the CLI)
  and skips grid detection, because BotDetect's boxed glyphs are exactly the
  lattice `find_grid` looks for. The answer is typed character by character with
  jittered gaps, after a real pointer move and click — `fill()` would set the
  value with no keystrokes at all, and these are the vendors that score cadence.
  A retry clears the box first, so round 2 cannot append to round 1.

  **Sliders.** Closed-loop, not a calculation. The model gives the centre of the
  gap — all the picture can tell it — but not how far the handle must travel to
  put the piece there, which is a ratio several vendors deliberately vary. So the
  driver presses the handle, nudges it twice by known amounts, and watches:
  `union(before, after)` spans the piece's original left edge to its current
  right edge, so its width is `piece_width + ratio x nudge`. Two nudges, two
  unknowns, solved; then it steers the remainder and re-measures. The mouse is
  not released until the piece is home, because on every one of these puzzles
  **releasing is the submit** — which is also why a completed slide is never
  followed by a Verify click.

  New surface: `TypeAction` (JS), a nullable `DragAction.source_bounding_box`
  (null = slider), `TEXT_INPUT_SELECTORS` / `SLIDER_HANDLE_SELECTORS` /
  `DRAGGABLE_PIECE_SELECTORS` (vendor-first, generic-last — the generic tail is
  what fires on most real pages), the `slide_*` knobs on `PageSolverConfig`,
  `tool_calls/track_piece.py`, and CLI `track-piece` (also a `serve` cmd, since
  it runs several times per drag with the button held). `prompts.py` gained the
  generation-2 `text` family, which the client had been missing since the
  training repo defined it.

  **Requires a generation-2 model.** Generation 1 — including the currently
  served `CaptchaKraken_v1.1` — has no text prompt and no slider clause, so a v1
  model is never asked for either answer. Text captchas now report
  `UnsupportedCaptchaError` naming that reason rather than clicking at random.
- **Animated challenges are solved instead of skipped.** Boards like "select the
  odd animal" (sprites cross-fading on independent cycles) and "unique motion
  pattern" (identical meshes, only the rotation differs) carry none of their
  answer in any single frame. The driver now records the widget for 4 s at 10 fps,
  reduces the recording to the few stills that carry the answer, and sends those
  as **one multi-image request**.

  The answer gains a `"frame"` naming which still it acted on, and the driver
  **holds the mouse until the widget looks like that frame again** before
  clicking — comparing only the neighbourhood of the click point, because
  everything else on these puzzles is moving too. Without that wait, a click on a
  fading sprite lands on background.

  New surface: `CaptchaSolver.solve_keyframes()`,
  `ActionPlanner.get_keyframe_actions()`, `keyframes.py` (a verbatim copy of the
  training repo's slicer — the two are checked byte-for-byte in CI, because the
  model answers with a frame NUMBER and a solver that sliced differently would
  wait for a picture that does not exist). Actions carry `await_keyframe` +
  `frame`. CLI: `solve-animated --frames-dir DIR` and `match-region` (also a
  `serve` cmd, since the wait gate polls it every ~120 ms).

  Config: `video_solve_enabled` / `videoSolveEnabled` (default on),
  `video_burst_duration_ms` / `video_burst_fps`, `keyframe_wait_timeout_ms` /
  `keyframe_wait_poll_ms`, and the camelCase equivalents on the TS side.

  **The clip is never sent to the model.** Every mp4 this project can write is
  MPEG-4 Part 2, whose decodability on the serving side was never verified, and a
  clip cannot carry a frame number in the first place. Frames stay in memory and
  are sliced there, so no encode happens on the solve path at all.

  Accuracy depends on the adapter: the pipeline is in place, and an adapter
  trained on the keyframe format is what makes the answers good.

### Changed
- **License bumped to CaptchaKraken Source-Available License v1.1.** One new
  restriction and one new clarification, both about stealth browsers.

  v1.0 listed "stealth / anti-detection browsers and browser automation
  frameworks" as an illustrative *permitted* commercial use. That gave away the
  thing worth keeping: any antidetect browser vendor could ship CaptchaKraken as
  a built-in feature and market the solve as theirs. **§3(d)** now requires a
  commercial license to embed, bundle, preinstall, fetch on demand, or advertise
  the Software as a captcha-solving capability of a stealth/antidetect browser,
  profile manager, or automation platform **distributed to third parties**.

  It is a restriction on **distribution, not use**, and **§2(c)** says so
  explicitly, because the ambiguity would otherwise land on exactly the people
  this project is for: pointing the solver at Camoufox, Puppeteer, Playwright, or
  any stealth browser to automate *your own* work stays unrestricted, commercial
  or not. If you are the one clicking "run", nothing changed for you.

  **Forward-only.** v1.1 governs releases distributed under it. Copies obtained
  under v1.0 — including the already-published `CaptchaKrakenV1_Lora`,
  `Sunlight-AWQ-4bit`, and `Twilight-FP8` weights — remain governed by v1.0; a
  grant already made cannot be revoked by editing a file. `docs/licensing.md`
  carries the plain-English version and a using-vs-shipping table.
- **`AnimatedChallengeError` / `.animated` narrowed.** It used to mean "the
  challenge never settles, give up". It now means "an animated challenge we could
  not RECORD" — the element refused to screenshot, or `video_solve_enabled` is
  off. A moving challenge is no longer a failure.
- The Python driver now runs the settle probe for `puzzle_source == "unknown"`
  (GeeTest, Tencent, …) as well as for the one vendor it already probed. It
  never did, so an animated widget from any other vendor was screenshotted mid-cycle and answered from whatever
  single moment happened to be caught. reCAPTCHA is deliberately excluded: it has
  its own readiness gate and its grids are never animated.
- `"unsupported"` mid-solve followed by a never-settling next round used to be
  terminal. It now retries into the recording path, still bounded by
  `max_unsupported_resolves`.
- The frame-freshness guard is skipped for animated challenges. It re-solves when
  the frame changes during inference, and these change by definition — every
  attempt would be judged stale and the whole re-solve budget would burn without
  ever acting. The `frame` in the answer is the guard that replaces it.
- `CaptchaSolver.solveVideo()` still aliases `solve()` (one still, one answer) and
  is NOT redirected to `solve_keyframes()`: callers of that name pass a single
  media path, and reinterpreting it as "record and slice" would change what an
  existing integration does. New code calls `solve_keyframes()` explicitly.

## [2.4.0] — 2026-07-29

The release that makes the **hosted** API usable by someone who has never heard
of vLLM. Nothing here changes self-hosting.

### Added
- **`captchakraken-mcp`, a new npm package**, published from this repo as a
  third workspace (`mcp/`). Signs you in with GitHub, mints a solving key, and
  reports balance, usage and a top-up link. `npx captchakraken-mcp`.

  It is a **separate install** from `captchakraken`, deliberately: `npx`
  resolves by package name, and the MCP's dependencies have no business on
  every browser-driver install. It also keeps its own version line — 0.1.0
  here — so a solver change does not force an MCP release.
- `CaptchaKrakenAPIError` is exported from the TypeScript port, carrying
  `code`, `resolutionUrl` and `retryAfterSeconds`. Branch on `code`; the prose
  is not a contract.
- The credentials file may now carry the **endpoint** alongside the key
  (`VLLM_BASE_URL=` or `CAPTCHA_KRAKEN_BASE_URL=`).

### Changed
- **Hosted-API refusals now explain themselves.** Running out of credits used
  to produce `vLLM 402 Payment Required at https://api.captchakraken.com/...`,
  naming infrastructure the user never installed. Out of credits, rate limited,
  account suspended, request too large, and abandoned attempts now each produce
  a sentence naming CaptchaKraken and the URL that resolves it, in both ports.
  429 honours `Retry-After`.

  An unrecognised code still produces a useful message — it carries the
  server's own text through — rather than falling back to something generic.
- **`create_api_key` no longer returns the secret.** It writes
  `~/.captchakraken/credentials` at 0600 and reports the path, so a live key
  cannot reach an agent transcript. It writes the endpoint at the same time.
- **A key from the MCP no longer needs `VLLM_BASE_URL` set.** `base_url()`
  reads the credentials file when the env var is absent, so a hosted user's
  first solve reaches `api.captchakraken.com` instead of dialling a local port
  with nothing behind it. An explicit `VLLM_BASE_URL` still wins, and a machine
  with no credentials file still defaults to localhost.

### Unchanged, on purpose
- Self-hosting. A local vLLM sends no error envelope, so it still produces the
  old message, bearer-token hint and all. A bare-token credentials file still
  yields no endpoint, so nobody who hand-wrote a local key into that file gets
  silently redirected at our servers.

## [2.3.0] — 2026-07-24

### Added
- **A Python page driver — you can now solve captchas from Python end to end.**
  Until now the Python port was image-in / actions-out: you handed it a PNG and
  got back click/drag actions, and something else had to own the browser.
  Everything that actually drives a page lived only in the TypeScript driver, so
  Python callers could not use the solver against a live site at all.

  ```python
  from playwright.sync_api import sync_playwright
  from captchakraken import PageSolver

  result = PageSolver().solve(page)   # detects, solves, clicks, submits
  ```

  `captchakraken.page_solver` mirrors `js/src/solver.ts`: the same detection
  order, the same freshness guard, the same multi-round driver for reCAPTCHA's
  dynamic 3×3, the same under-selection retry, and the same submit policy.
  Verified against live reCAPTCHA — on a real dynamic 3×3 it drives the rounds
  and submits on `done`, exactly as the TypeScript driver does.

  **The split is identical on both sides**: vision, CV and prompting stay in
  Python (`solver.py`, `planner.py`, `tool_calls/`); the driver only finds the
  challenge and clicks. The TypeScript driver reaches the Python half by
  spawning the CLI; this one calls the same functions in-process — no
  subprocess, no CV worker to leak. That is the *only* intended difference, so
  the two cannot drift on anything that decides accuracy.

  Imports no browser package: pass any Playwright-compatible page (`playwright`,
  `patchright`, camoufox) and it duck-types the slice it needs.

  **Synchronous only.** An async mirror is not yet written — a sync Playwright
  handle cannot be driven from inside an event loop, so `AsyncCamoufox` and
  `async_playwright` users are not covered by this release.
- **`camoufox` integration.** `pip install "camoufox[captcha]"` then
  `from camoufox.captcha import solve_captcha`. Requests are tagged
  `camoufox/<version>` for attribution.
- **Human mouse trajectories in Python** (`captchakraken.trajectory`). Same
  `(points, cumulative_timings)` contract as the TypeScript driver's cursory-ts
  call, so pacing is driver-independent: Fitts's-law duration, Bezier arc,
  ease-in-out velocity, speed-scaled jitter, and overshoot-and-correct on longer
  moves. An independent implementation, not a port — cursory-ts selects from a
  bundled corpus of recorded human traces, which is that package's own asset.

### Fixed
- `__version__` in the Python package said `2.0.0` through the entire 2.2.x
  line. It now tracks the real version.

Three more, all found by running the new driver against live reCAPTCHA rather
than against fixtures — none of them were visible in the hermetic tests:

- **An already-passed captcha raised instead of returning.** If the vendor had
  already cleared the widget, nothing was detectable to solve and we had not
  interacted, so the render-wait branch ran out and raised
  `NoCaptchaFoundError`. That is the *common* case behind a good stealth
  browser — camoufox frequently clears reCAPTCHA on the checkbox alone — so the
  best possible outcome was being reported as an error the caller had to catch.
- **`scroll_into_view_if_needed()` inherited Playwright's 30 s default** and runs
  once per action plus once per submit. On a challenge iframe that is
  mid-animation it waits for stability and burns the full 30 s each time, which
  turned a ~5 s solve loop into minutes. Now bounded to 2 s; the element has
  just been screenshotted, so there is nothing to lose.
- **`overall_solve_timeout_ms` was not actually a budget.** It was checked only
  at the top of each attempt, so a single slow attempt overran it without bound
  — nothing looked at the clock again until that attempt returned. A camoufox
  session was observed running past ten minutes against a nominal 120 s timeout.
  The deadline is now enforced inside the long-running loops (each action
  executed, each round of the dynamic grid driver), so the configured budget is
  the real ceiling. *The TypeScript driver has the same structural gap and has
  not been changed here.*
- **Mouse moves could wedge camoufox permanently.** camoufox humanises every
  `mousemove` into its own trajectory, guards the intermediate points against
  the window bounds, and then dispatches the requested destination *unguarded*
  ("always finish exactly on the requested destination"). A destination outside
  the window fires as an exit event rather than `eMouseMove`, so no
  hit-renderer ack returns; dispatch is serialised on a process-global
  activation chain, so that one missing ack hangs **every later input event
  forever**. The symptom is `page.mouse.move()` never returning — 0% CPU, no
  in-flight work, a solve that looks dead. Same failure family as camoufox #225.
  The driver now resolves the real window (`viewport_size`, falling back to
  asking the page for `innerWidth/innerHeight`, since camoufox reports
  `viewport_size = None`) and clamps a pixel inside it. With this, three
  consecutive live reCAPTCHA solves through camoufox returned real tokens.
- **Progress output was invisible when piped.** Python block-buffers stdout when
  it is not a TTY, so every line of a minutes-long solve appeared at once on
  exit — a working run looked exactly like a hung one in a log file or CI.

## [2.2.1] — 2026-07-24

Point release. No API breaks; every change below is either a fix for a puzzle
class that silently failed, or an opt-in header/credential path that is absent
unless you deliberately set it.

### Fixed
- **Drag puzzles failed as "unsupported" against the current adapter.** The
  LoRA was retrained on the content schema (`action: drag`, `drags[]`,
  lowercase) while `planner.py` still asked for the legacy output/PascalCase
  schema. The model answered in a hybrid, the parser dropped it, and every drag
  puzzle failed — with no test going red. The inference prompt is now synced to
  the trained schema, and the parser accepts every `simulate_drag` shape the
  model emits rather than one canonical form.
- **30-second stale-element hangs in the JS driver.** A handle captured before
  the frame re-rendered was awaited until the Playwright timeout; the solver now
  detects the detach and re-acquires instead of blocking the whole solve.

### Added
- **Pinned serving manifest** (`pinned_model.json`): the base model, the LoRA
  adapter and revision, and the SHA-256 of each serving prompt, asserted in CI
  (`tests/test_pinned_model.py`). Editing a serving prompt now fails CI until
  someone consciously re-pins, which forces the question "does the pinned
  adapter still expect this prompt?" — the check that would have caught the drag
  regression above on the day it landed.
- **Credentials file.** When neither `CAPTCHA_KRAKEN_API_KEY` nor `VLLM_API_KEY`
  is set in the environment, the key is read from
  `~/.captchakraken/credentials` (override the directory with
  `CAPTCHA_KRAKEN_STATE_DIR`). Env always wins, so nothing that works today
  changes; this only removes the need to keep a bearer token in your shell
  profile.
- **Hosted-API attribution headers**, both optional and absent unless set, so
  self-hosted users are unaffected:
  - `X-CK-Client` (from `CAPTCHA_KRAKEN_CLIENT`) — which integration issued the
    solve, e.g. `camoufox/0.4.11`. Attribution only: it is caller-supplied and
    is never priced on.
  - `X-CK-Session` (from `CAPTCHA_KRAKEN_SESSION`) — groups the 1..N inference
    rounds of one captcha into a single billable attempt. The JS driver mints a
    UUID per `solve()` and reuses it across every CLI invocation in that solve.
  Both values are sanitized before they reach the wire — a CR/LF in the
  environment would otherwise splice arbitrary headers into the request.
- **Fleet-routing priority header.** Setting `CAPTCHA_REQUEST_PRIORITY` to a
  positive int sends `X-JH-Priority: <n>`, which a fleet front-end can route on
  to keep throwaway traffic (e.g. a CI gate) off the production GPU.
  Deliberately a header, not vLLM's request-body `priority` field, which is
  lower-is-higher and would misorder against the server's own scheduling
  classes.

### CI
- The hermetic suite now runs in full on every PR; the dead v1-only tests are
  skipped **visibly** rather than silently collected. New coverage: solver
  contract, grid parse, routing headers, credentials file, pinned manifest.

## [2.2.0] — 2026-07-15

### Added
- **Freshness guard — never act on a stale frame.** Grid vendors fade
  fresh tiles in over ~1s; if the frame changed *while the model was
  generating*, its answer described an "undeveloped" frame whose tiles no longer
  lined up. The solver now re-screenshots after every model query and diffs it
  against the frame it sent (`check-movement`); on a change it discards the stale
  answer and re-solves on the developed frame. Covers both the one-shot path and
  the reCAPTCHA 3×3 dynamic driver. Tunable via `staleFrameReSolveEnabled` /
  `staleFrameDiffThreshold` / `maxStaleFrameReSolves`; `check-movement` was added
  to the persistent CV worker so the check runs on the warm process.
- **Unified `captchakraken fetch` updater.** One command pulls the latest model
  from the HuggingFace org (https://huggingface.co/CaptchaKraken) *and* upgrades
  the vLLM serving stack, then restarts a running local server. Flags:
  `--weights-only`, `--engine-only`, `--no-restart`, `--dry-run`. Shell
  equivalent: `./setup.sh --update`.
- **Documentation hub.** Most of the README moved into a browsable
  [`docs/`](docs/README.md) tree (self-hosting, usage, how-it-works, performance,
  roadmap, licensing); the README is now a slim overview + quickstart.

### Fixed
- **License metadata corrected.** Both ports previously declared `GPL-3.0`, which
  contradicted (and would have *overridden* with a permissive license) the
  source-available `LICENSE` that prohibits selling the solve. The npm and PyPI
  packages now declare the CaptchaKraken Source-Available License and ship the
  `LICENSE` file.

### CI
- The Python job is now a **no-regression gate**: grid detection + the freshness
  check + the fetch command, run on every PR (still hermetic — no GPU/network).

## [2.0.0] — 2026-06-07

### ⚠️ Breaking
- **Complete solver rewrite.** v2 replaces the v1 architecture (SAM3 grounding +
  general multi-provider LLMs: Gemini / OpenRouter / Ollama) with a single
  purpose-built **Qwen3.5-9B grid LoRA** served on a local **vLLM** server.
- **Solver API / config changed.** `apiProvider`, multi-provider `model`, and
  provider `apiKey` options are gone. The solver now reads just two env vars —
  `VLLM_BASE_URL` and `CAPTCHA_KRAKEN_API_KEY` — and defaults to the published
  grid LoRA, so `new CaptchaKrakenSolver()` needs no model/provider.
- v1's `transformers` / `torch` / SAM3 dependencies are removed from the solver
  venv (available on the `v1-old-architecture` branch).

### Added
- **Bring-your-own browser — zero browser dependency.** The package no longer
  depends on any browser library in any form: the vendored `camoufox-js`,
  `patchright`, and `patchright-core` are gone (not even devDependencies). The
  public API types `solve(page)` against an implementation-neutral, self-contained
  structural Playwright `Page` interface defined by the package itself (not
  imported from `playwright-core`), so any Playwright-compatible launcher works —
  vanilla `playwright`, `patchright`, `camoufox-js`, etc. Install whichever one
  you want yourself and hand the solver its `Page`. (The live solve-and-record
  tests moved to the training repo, which owns the launcher.)
- **Puppeteer support via `fromPuppeteer()` adapter.** Puppeteer isn't
  Playwright-API-compatible, so the package exports a thin `fromPuppeteer(page)`
  wrapper that bridges the few differing methods (`viewport`/`viewportSize`,
  `waitForTimeout`, `getAttribute`/`textContent`/`scrollIntoView` via `evaluate`,
  selector-state options). Wrap a Puppeteer page once and pass it to `solve()`.
  All four launchers (Playwright, Patchright, camoufox-js, Puppeteer) are tested
  end-to-end against the live reCAPTCHA demo.
- **`install.sh`** — one-command, hardware-gated setup. Detects NVIDIA VRAM or
  Apple-silicon unified memory, picks FP8 8-bit (≥22 GB) vs AWQ 4-bit (11–22 GB),
  refuses to install below the serve floor (with download-anyway / get-notified
  options), pulls base + grid LoRA, and writes `captchakraken.env`.
- **Source-available LICENSE** — build *with* the model (scrapers, stealth
  browsers, data collection); don't sell captcha-solving as a service or ship
  thin wrappers. See [LICENSE](LICENSE).
- **CONTRIBUTING.md** and a **CI workflow** (`.github/workflows/ci.yml`) running
  hermetic grid-detection tests + a TypeScript build on every PR (no GPU/network).
- **Hermetic grid-detection tests** (`test_grid_detection_ci.py`) that synthesize
  grids in memory — the CI guard for the core `find_grid` invariant.
- **Demo recorder** (`tests/record_demos.spec.ts`) — drives a real browser
  against the live model, tags reCAPTCHA attempts 3×3 vs 4×4, skips/retries
  out-of-scope puzzles, and records videos of successful solves plus a
  per-type solve-rate summary.

### Solver / model
- Grid LoRA (CaptchaKraken's grid adapter) exact-tile accuracy on held-out
  real data: reCAPTCHA 3×3 **94.7%**, 3×3 property grids **86.7%**,
  reCAPTCHA 4×4 **76.2%** (overall **85.8%**).
- reCAPTCHA dynamic 3×3 (multi-round in-place refresh) and 4×4 one-shot grids,
  3×3 property grids, and the checkbox / Turnstile flows are solved
  end-to-end. Non-grid puzzles are detected and safely skipped.

### Coming soon
- Hosted cloud API (no GPU required), smaller quantizations, and non-grid
  puzzle support. See the README roadmap.
