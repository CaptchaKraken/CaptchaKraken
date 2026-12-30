# TRIBAL_KNOWLEDGE.md

Decisions taken in this repository, and why. Not a changelog and not a design
doc — the things a new contributor would otherwise learn by breaking something.

---

## Layout and publishing

**One repository, three published packages.** `js/` is the browser driver on
npm, `python/` is the engine and CLI on PyPI, and `mcp/` is the account server on
npm. They ship together because the two solver ports must behave identically:
`contract.json` records both public surfaces and a new divergence fails the
build.

**The JS driver bundles the Python engine instead of reimplementing it.**
`js/scripts/copy-python.mjs` copies repo-root `python/` into `js/python/` at
build time, and the driver shells out to that CLI for grid detection and
prompting. npm can only pack files inside the package root, so the copy exists
purely to satisfy packing — the single source of truth is the repo-root
directory, and `js/python/` is gitignored.

**The MCP server is deliberately not a dependency of the solver, and has its own
version line.** Signing in and minting a key is a one-time onboarding path; the
solver client has a handful of runtime dependencies and should not pull the MCP
SDK and a schema library on every browser-driver install. Tying the version
numbers together would also mean cutting an MCP release every time the solver
changed.

**Each published package carries its own `AGENTS.md`.** Whoever runs `npm i`
gets `js/` and nothing above it; whoever runs `pip install` gets the package
directory. `js/package.json` lists the file under `files`; the wheel
force-includes `python/AGENTS.md` because it sits beside `pyproject.toml` rather
than inside `src/captchakraken/`, and a wheel carries only the package.

**`AGENTS.md` is the product's documentation; `CONTRIBUTING.md` is the
contributor's.** Other people install this repo, so a consumer's agent loads
`AGENTS.md` from inside *their* project, where "branch off `dev`" and "delete
dead code when you find it" read as instructions about code that is not ours.
`CLAUDE.md`, `.cursorrules` and `GEMINI.md` therefore point at
`CONTRIBUTING.md`, which is also where the ecosystem already looks and where
GitHub surfaces it on every PR.

## Branches, gates and releases

**`main` only ever takes a merge from `dev`, enforced by a workflow rather than a
setting.** Branch protection can require a PR and require checks, but it has no
rule for which branch may be the *source* of a merge — so the one property that
describes this project's release flow is the one GitHub cannot express, and a
required check is the only place to put it. There is no bypass inside
`promote.yml` on purpose: a check with its own escape hatch is a check that gets
escaped.

**The version number does not identify the build, so the release is tagged by
the job that publishes it.** Manifests are bumped when a release is OPENED, not
when its content lands, so every commit from the bump to the merge reports the
version that eventually ships. Measured across 3.1.0: the pre-fix commit and the
published one both read `3.1.0` in `js/package.json` AND `python/pyproject.toml`,
six commits apart. "What version am I on" is the first question anyone asks and
it returns the hoped-for number either way, so it cannot be the answer. The tag
is created in `publish.yml`, beside the publish, which is the only place that
knows which commit actually shipped. It is idempotent and asks the REMOTE
whether the tag exists, because that job's checkout is shallow and carries no
tags of its own.

**A push to `main` publishes, so `main` is the most irreversible branch here.**
`publish.yml` fires on push and puts both ports on npm and PyPI within minutes,
at a version number that can never be reused. There is no rollback for a
publish, only a higher version.

**Publishing is tokenless, via OIDC trusted publishing, and idempotent.** No
registry secret lives in this repo to leak or rotate, and a version already on
the registry is skipped rather than failed, so re-running a half-finished release
is safe. The one exception is a brand-new npm package: trusted-publisher settings
live on the package page, so the very first publish of a new name needs a one-off
manual push before the automated path works.

**CI runs on pull requests into `dev` as well as into `main`.** It did not, and
work therefore landed on the integration branch ungated and first met CI at the
`dev → main` promotion — where a failure blocks the *release* instead of the
change that caused it. The jobs are hermetic and Actions minutes are free on a
public repo, so there was never a cost argument for the narrower trigger.

**The Python suite runs whole, not from an allowlist.** A hand-picked list of
four files silently skipped tests that existed, passed locally and gated nothing.
If a test is too slow or not hermetic for CI, mark it skipped so the skip appears
in the run output rather than being invisible in a workflow file.

**A pull request here is gated on driving, not on solve rate.** This repo ships
the driver, so a PR cannot change the model; what it *can* break is a selector, a
click landing off-widget, or one port asking for something the other does not.
The fixtures are not in this repo, so `tier3-request.yml` asks the repository
named by the `GATE_REPO` variable to run that gate against the PR's exact commit
and post back a redacted result — a commit status and per-port, per-vendor pass
rates, and nothing else.

**That dispatch uses the REST endpoint directly, and the gate repository's
address lives in a variable.** `gh workflow run` looks a repository's default
branch up first, purely to pick a ref for you, which costs a metadata permission
the dispatch itself does not need. A public workflow file is also not the place
to write down where a private repository lives.

**A fork's PR cannot run that gate, and that is the design.** `pull_request`
never exposes secrets to a fork's own workflow run, so no dispatch token can
reach untrusted code; the check simply sits pending, and a maintainer re-runs it
by pushing the branch into this repo.

## The model contract

**Prompts belong to the model, not to a client release.** A model answers in the
schema it was trained on, and when the shipped prompt drifts from it nothing
errors — puzzles just fail silently. So `models.json` records which prompt
generation every published model was trained on, and `prompts.py` ships the
built-ins for every generation still in service; hardcoding one generation makes
drift inevitable, because updating the constants breaks already-published models
and not updating them breaks the new one.

**`keyframes.py` must slice exactly as the training-side extractor does, and
must not be improved here.** The model is trained on keyframes cut by that
extractor and answers with a frame *number* indexing into them, so if this copy
sliced a recording differently the number would name a picture that does not
exist and the driver would wait for a state the page never reaches. Its
region-diff metric is reused as the driver's wait-for-state gate, so the two
agree by construction. Until the 2026-09 code cut the two files were
byte-identical and the training repo's parity gate compared them byte for byte;
this copy is now comment-free and enum-typed, so that gate has to be re-synced
on the training side to compare behaviour (the fixtures in
`test_keyframes*.py`) rather than bytes. Every threshold in the file was
measured, not guessed, and the measurement now sits beside each constant.

**Grid screenshots are sent with cell numbers drawn on them** (chat models). The
client reads each cell from the reCAPTCHA challenge frame's tiles
(`td.rc-imageselect-tile`, scaled onto the screenshot), has `overlay.py` render
the numbered labels, and sends that image,
because the model reads those labels and was never trained to invent a numbering.
Skip the overlay and reCAPTCHA 4×4 scores zero without raising anything — it
looks exactly like a broken model.

**`find_grid` reads the element detector, not the pixels.** Every grid solve
rested on the CNN's grid and cell boxes (`pointer/detector.py`); a board it
misread was fixed by training the detector, not by a geometry rule here.
*Superseded in 5.0.0:* the client has no detector and no `find_grid()`; a
reCAPTCHA grid's cells come from the DOM tiles, and the pointer model reads the
bare board.

**One page carries every published number.** `docs/benchmarks.md` holds the
end-to-end browser counts and the static-image rates, deliberately as counts
rather than percentages, because the two measurements answer different questions
and a single blended percentage answers neither. Nothing anywhere else in the
repo may derive, round or convert one of them.

**The version is one number in three places.** `python/pyproject.toml`,
`js/package.json` and `captchakraken.__version__` are compared by a test because
they drifted once: the runtime attribute said one release while the wheel on PyPI
said another, so every caller branching on it — and every bug report quoting it —
named a version that had not been current for weeks.

**Re-asks are greedy, by measurement.** Heating repeated answers to
`(0.0, 0.35, 0.7)` scored 0/5 against 4/5, and the median failed attempt cost
24.0 s against 13.9 s: making each re-ask differ resets the no-progress counter,
so the attempt stops bailing at round 3. A repeated answer instead turns on
`avoid_refused`, and the pointer answers with its likeliest other answer.

**A second click on one element is usually a second answer.** The detector
(removed in 5.0.0) outlined a whole line as one `item`, so one click per element turned both ends of
a line into one click, on 2 of 3 gauntlet seeds of the board that asks for them.
Only a cell deselects on a second press, so only a repeat in one cell or one place
is dropped.

**A repeat ends the solve unless the next round can differ.** At temperature 0
the same board and question return the same answer, and a repeat presses
nothing, so a further round needs an untried plan, an unspent recording or a
retry mode. Measured on a drag board dealt identically after each miss, a solve
ran answer, repeat, plan 2, plan 3, refresh, refresh and then blamed round 2's
repeat: every plan reset the counter, so `max_no_progress_rounds` never tripped.
Two rules close that. An answer already pressed on a picture counts as a repeat
even when another plan ran in between. A refresh that brings the same picture
back ends the solve. Both key on the picture, so a paged puzzle's next arrow and
a vendor's genuinely new board are untouched.

**`BUILTIN_PROMPTS`, `AVAILABILITIES` and `PROMPT_FAMILIES` are pure literals,
and stay strings even though `kinds.py` has the enums.** The training repo's
release parity gate reads them by AST without importing the package. An
f-string, a `.join()`, a constant reference or an enum member reads as "unset"
to that gate, and the gate going quiet is how prompt drift shipped on
2026-07-18: every drag failed as "unsupported" with CI green.

**Prompt generation 3 is one model asked one prompt.** Its `BUILTIN_PROMPTS`
entry is the single `general` prompt: the puzzle's type is never named, and a
generation-3 model is never routed by family, even if its registry entry
declares `experts`. The driver still decides how the board is SHOWN — a grid
that `find_grid` and `_grid_dims` accept is sent with its
cells numbered, anything else as the plain picture — because the model was
trained on exactly what those two would number. Its `ids` name cells; when
they name none, the cells its points land in do. *Since 5.0.0* both are gone:
only a reCAPTCHA grid, whose cells the DOM tiles give, is numbered; every other
board goes as the plain picture.

**An animated board on generation 3 is a video, and the answer names WHEN in
seconds.** `clipvideo.py` sends the recorded frames as one
`data:video/jpeg` sequence; vLLM labels each frame pair with its time
(`<1.3 seconds>`) exactly as training did, the model copies one into `"t"`, and
`time_to_index` maps it back to the recorded frame the wait gate matches. Two
other designs were dropped: numbered keyframe stills (generation 2) throw away
the motion the vision tower compares frame to frame, and frame numbers drawn
into the picture taught the model our overlay. Keyframes still exist on
generation 3, but only for the driver's wait gate; a generation-3 model is never
shown them. `VIDEO_GENERATIONS` is per generation and a prompts file cannot
change it: a template can be overridden, the way it is asked cannot.

**`refresh` is an answer, not a failure.** Some boards a person would not
solve, and solving them instantly is itself a tell, so generation 3 may ask for
a new puzzle. The driver presses the vendor's own control (`refresh` in the
selector table), else the model's point on it, else ends the round. Nothing
after it — Verify included — belongs to the replaced board, and a second
refresh is a second board, never counted as a repeated answer, unless the
picture came back the same, which ends the solve.

**The pin decides the registry entry.** Reading `base_model` and `lora_name`
off `latest` while `CAPTCHA_LORA_ADAPTER` named Abyss-27B downloaded a 9B base,
tried to load a 27B adapter onto it, and errored deep inside vLLM as a shape
mismatch. An unregistered pin still falls back to `latest`, for self-hosters.

**The hosted default is the routing alias, never an arm, and only against an
exact host list.** `abyss-general` is a lone expert that declares no `experts`,
so sending it pins every family to the generalist silently. "Is it remote" is
the wrong test: a self-hoster's vLLM across the network is remote too, and
asking it for the hosted-only model is a 404 on every request. A missing or
broken registry falls through to `pinned_model.json`; it never throws.

**An unknown prompt family degrades to the generalist; an unknown pin raises.**
The day the generation-2 `text` family reached ckgate without a marker,
refusing it cost every distorted-text solve in production for a day. The other
way round, a benchmark that silently measured the generalist under a bad pin is
a number nobody can catch.

**`fetch` never refuses a licensed model up front; the Hub decides.** Licensed
weights sit in a gated repo, and only the Hub knows whether this token's
account holds a licence today, so a client-side refusal would stop a paying
holder. A licensed download runs in-process rather than through `hf download`
so the Hub's refusal arrives as an exception, not an exit code: a 401, a 403 or
a `RepositoryNotFoundError` (which `GatedRepoError` is) becomes
`LicensedModelError` naming the plans page, because "repository not found"
reads as "you are not logged in". `snapshot_download` wraps a 403 on its repo
lookup in `LocalEntryNotFoundError`, so the check walks `__cause__`. Anything
else, an outage included, is re-raised untouched rather than blamed on the
licence.

**`DEFAULT_PIXEL_BUDGET` is a floor on area, not a resize.** On a 277x285 GeeTest board,
predictions landed 80-105 px from the hand label at native size and 1-4 px once
upscaled. The area is clamped rather than the dimensions because squashing the
aspect moves every tile centre.

**`X-JH-Priority` is a header, not vLLM's body `priority`.** The body field is
lower-is-higher and already means captcha=0 / apply=100 / label=200 on the
priority-scheduled primary, so a 10 there would misorder. The gateway routes
values above 5 to backup GPUs; tier-2 CI sets 10. Every routing header is
derived independently so a malformed priority cannot suppress the attribution
headers and understate a partner's revenue share, CR/LF is stripped so nothing
can splice a header, and caller-supplied headers can never rewrite
`X-CK-Session`: pinning one session id forever would escape the per-attempt
billing cap.

**Thinking is switched off with both spellings.** Ollama ignores
`chat_template_kwargs.enable_thinking` and defaults thinking on; vLLM derives it
from `reasoning_effort` only when the kwarg is unset. Sending both is the only
way one request is right on every runtime.

**`--enable-tower-connector-lora` is required on `vllm serve`.** Without it
vLLM silently drops the vision-tower half of the LoRA and grid accuracy
collapses, with nothing in the logs.

## Client details that cost a real diagnosis

**`python3` is tried before `python`.** On Debian-family systems there is no
`python` on `PATH` at all, so every JS solve died with "python: not found" before
it ever reached the model — and because the Python client obviously ran, it
looked like an endpoint or model problem rather than a missing binary.

**The package defines its own structural `Page` type instead of importing a
browser's.** That is what lets the driver accept any Playwright-compatible
launcher and install no browser of its own; a real dependency would pick the
launcher for the user.

**Tests are selected by a tsconfig, not by a list of filenames.** The old `npm
test` named every test and every module it imported, so adding a test meant
editing that list and a test left out of it silently never ran — which had
already happened.

**GeeTest deals two decoy holes, and only the picture tells them apart.** Each
slide board has the true slot, a turned hole on the same row, and a level one on
another row, and an answer can name either decoy. Comparing outlines is not enough, because a
star or a triangle fits its decoy. `find_slot` compares what the piece shows with
what each hole shows under its shade, along the piece's own row. Two readings are
multiplied: the best-fitting 60% of the inner pixels, because the mask holds some
of the piece's shadow and scoring every pixel got most boards wrong; and a capped
error nearer the edge, because on one board only a handlebar in the corner told
two hearts apart. The outline is still needed: on a dot screen, plain ground
fitted the piece better than its slot did.

**`find_slot` is a stopgap for the model: remove it once every supported model
is retrained.** Telling the holes apart is the model's job. The open models need
the check as much as the hosted one, so it goes only when every model this
client supports names the true slot by itself, the open ones included. Then
delete `find_slot` with its helpers and `_SLOT_*` constants, the `decoys`
argument, the `goal` and `seed` in a slide reply, the `decoy_holes` key in both
ports, and their tests. The overshoot limit and the cached segmentation are the
driver's own and stay.

**GeeTest submits a slide that reaches the end of its track.** The verdict came
back while the mouse was still moving, so an overshoot is not taken back. The
overshoot is scaled to the room the track has left, not removed: a hand that
never once passes its target is no hand.

**A slider is steered by what the handle visibly moves, not by selectors or a
ratio.** Generation 3 answers a slide with three points: the handle, a point on
the part it moves, and where that point belongs. The driver presses the handle,
nudges it 8px, and `slide_tracker.py` segments the part from optical flow
between those two shots: the part under the model's point, cut to the pixels
its own motion carries onto the probe. The handle, the filled track and any
animated badge are parts of their own and drop out without a mask. The probe
also decides once whether the handle SLIDES the part or TURNS it. Fitting both
from a short probe let half a degree of noise grow into a ten-degree turn by the
far end of the track. Each look is then masked template matching near the
prediction, polished on the exact warp to a tenth of a pixel. Masked ECC drifted
along edges by a third of a pixel per step, so it is not used. The handle travel
is planned on a line fitted through every look, so the vendor's
handle-to-piece ratio is measured, never assumed, and one correction after the
probe seats it.

What this replaced, and why: an x-only diff of two shots read the piece as
"the right-hand mark" and needed the handle's band masked out, `PIECE_SELECTORS`
for its precise position, and a sweep aimed by arithmetic. It could not follow a
turn at all, and a rotate slider had to be answered as a handle stop computed
from one vendor's 260px-per-turn ratio, which the model had to memorise. A part
that cannot be followed (it never moved, the model's point is nowhere near
anything that did, or the match falls below 0.6 correlation) is released where
the handle is, never swept by a guess.

**Generation 2 still slides with selectors, until its last model retires.** A
generation-2 answer names only the slot, so the handle comes from
`SLIDER_HANDLE_SELECTORS` (else a track-less piece from `PIECE_SELECTORS`, which
is then the handle AND what is tracked), and the tracker follows whatever moved
most that is not the handle. It is the same loop. Only the source of the press
point differs.

**A restore slider is steered by the DOM, because its pixels cannot be.**
DingXiang's restore cuts one picture into two strips, and the handle rolls one
of them by its background. Measured live on 2026-11-14: which strip rolls is
dealt per board (the lower one on some, the upper one on others), and so is the
roll per handle pixel (0.52 to 1.77 seen). The strips wrap at the picture width.
The answer's point sits on one strip and its target on the other, so when the
target's strip rolls the point never moves ("nothing moved within 20px"), and a
wrapping strip has no single part for the tracker to follow ("lost the
object"). Baseline was 2 of 6 solved, with 19 tracker messages across those six.
So the vendor's `band` selectors name the strips. The slide reads each strip's
background offset at the press and after the probe, takes the one that moved as
the one that rolls, works out how far it must roll for the two points to meet
(the point's own strip carries the point to the target; the other strip carries
the target back to the point, within one turn of the picture), and steers on a
roll-per-pixel line fitted through every reading. A probe that moved no strip,
read twice, falls back to the pixel tracker.

**Nothing may be written to stdout by the MCP server.** On the stdio transport
stdout *is* the protocol channel, so one stray `console.log` — a banner, a
deprecation notice — corrupts the stream and the client reports the server as
broken rather than as chatty. Diagnostics go to stderr, which clients surface in
their logs.

**A minted API key is written straight to a `0600` file and never returned
through the conversation.** The obvious move for an agent is to echo the key it
just created, and a transcript is not a secret store. `create_api_key` reports
only the path, and the solver reads that file with no environment variable set.

**Tencent moved its widget in-host on 2026-08-11 and the client said "no
captcha" for twelve days.** It left the iframe and renamed every class while
`captcha.gtimg.com` never left the wire. `VENDOR_URL_MARKERS` is the tripwire
that came out of it: a vendor host loaded with no selector match is reported as
"the markup moved", not as "no captcha". Both the in-page and the iframe
selector shapes are kept, and `iframe[id^="tcaptcha"]` is prefix-anchored
because the substring form also matched MTCaptcha's `mtcaptcha-iframe-1`, which
made Tencent's entry silently the only thing detecting MTCaptcha and hid that
`.mtcap` matched nothing. BotDetect is absent from the markers on purpose: it
is self-hosted and has no vendor host.

**Host-page selectors also read inside a visible enclave.** On 2026-10-15 a
live page was found loading a vendor's enclave loader, which draws no frame on
the host page: each render gets a full-viewport enclave iframe, and the
challenge and checkbox frames live inside it. Every host-page selector still matched inside its frame, so the
table was not stale; it was being read in the wrong document. Only a visible frame
is read: Playwright judges an element's visibility within its own document, so
a frame inside a hidden enclave measures as visible unless the enclave's own
document hides it too. Playwright's
`boundingBox()` is relative to the top frame through any depth of nesting,
which is what lets the crop and the clicks work unchanged; that was checked on
the recorded page in Chromium and in a Firefox-based browser. The enclave itself is `passive`,
or a page showing nothing but an idle enclave would be reported as markup the
table no longer matches.

**A widget inside another site's frame is found too.** Imperva's block page is
one same-origin iframe and nothing else, and the captcha is drawn inside that
iframe's document, so reading the page plus the vendor's enclaves found nothing
while a challenge was open on screen. Detection now walks every visible frame
that no vendor serves, up to `FRAME_DEPTH` (4) levels. A vendor's own frame is
never entered: it is the widget, read through the probes. The walk was first
ruled out because it also enters every ad and login frame on the page. It is
affordable because a frame holding none of the table's `markers` (any probe,
response, enclave, passive or vendor-host frame) is walked through but no probe
is read in it. Detection with ten ad frames costs ~110 ms instead of ~380 ms,
against ~17 ms with none.

**A modal opened by a box on the page is a `challenge`, not a `widget`.**
CaptchaFox's "I am human" box stays on screen under the puzzle it opens, and
detection reads challenges, then checkboxes, then widgets. Listed as a widget,
the open modal would be outranked by the box, and the next round would click
the box again. An inline element in `challenge` is fine: the role decides the order and
the checkbox flow, not whether the row is a frame. Dingxiang's trigger bar is
left out on purpose: `find-checkbox` finds no box in it, so as a checkbox it
would fail every round; its popup is a plain widget. Four of the five rows
added to the table have no `response`: AWS WAF, Dingxiang and Proton hand the
token to a callback or a `postMessage`, and Arkose writes `fc-token` inside its
own frame, out of the host page's reach. Their done signal is the widget
leaving the page.

**Yandex and MTCaptcha are iframed.** `.CheckboxCaptcha` and `.mtcap` live
inside the frame document and `querySelector` does not cross a frame boundary,
so on the host page those entries matched nothing, ever. Iframe selectors go
first; the class entries remain only for inline embeds. The same login-form
hazard orders every selector table vendor-first and scopes the answer-box
search to the widget's fieldset or form: a generic `input[type=text]` outside
the widget is exactly how a captcha's answer ends up in a username box.
`VENDORS_WITH_BESPOKE_HANDLING` is spelled as a set rather than `== "unknown"`
because naming a new vendor would otherwise silently switch off typed-challenge
detection for MTCaptcha, Yandex and BotDetect and the animated probe for
GeeTest and Tencent, and neither failure throws.

**GeeTest's acceptance is inside the panel, and the panel closes.** Success
paints inside the open panel with no token, and `geetest_popup_wrap` carries
the same class at zero height while shut, ahead of the real banner in document
order; 20 drags cost 34 model calls before visibility became part of the test.
`done` must need no bounding box, since the widget is gone on accept: 22 of 22
across four puzzles died there and were banked as model errors. The OK control
is `<div class="geetest_submit geetest_disable">OK</div>` beside tooltip decoys
that also say OK; it scored 0/31 and then 0/13, which reads exactly like a
puzzle the model cannot do. Pin the finder, not a rate.

**The eight inline vendors are part of the "is there a widget" DOM probe.**
Without them the JS port failed fast in under a second on every GeeTest, Yidun
and Tencent page and the two ports disagreed in Tier 3. A drag starts on the
HANDLE, never the piece, which is inert decoration, and `[draggable=true]` is
deliberately absent from the handle list because HTML5 drag-and-drop fires
`dragstart`, not `pointermove`.

**The API key rides in the environment, never argv.** Argv is world-readable
on Linux: any local user can read `/proc/<pid>/cmdline` or run `ps` while a
solve runs. Arguments go to `execFile` as an array, never a shell string. The
CLI's `model` and provider positionals are passed both-or-neither, because the
provider alone binds to `model`.

**Credentials precedence is env, then file, then localhost, and a bare token
carries no endpoint.** A camoufox user who signed up through the MCP had a
valid key and no endpoint, so every solve dialled a local port. The bare-token
file format stays because dropping it breaks every existing credentials file;
it yields no endpoint because that would silently redirect a self-hoster who
hand-wrote a local key.

**`errors.py` owns the wording; the JS port repeats it verbatim.** Before it
existed, a camoufox user out of credits read `vLLM 402 Payment Required at
https://api.captchakraken.com/...`. Branch on the code, never the message.
Unknown codes carry the server's message through so a new code is never
reported worse than the known ones; a `Retry-After` HTTP-date is dropped rather
than guessed. The JS
`parseApiError` scans stderr line by line because timing records share the
stream, and returns null for anything unrecognised: an unparseable stderr must
not become a confident but wrong billing message.

**The watcher injects nothing.** An exposed binding is a function on `window`
and a `MutationObserver` is script the page can enumerate; under Camoufox both
are sandboxed and invisible, under vanilla Playwright, patchright or Puppeteer
they are not, and a captcha vendor is exactly the party that looks. Polling
`detectCaptcha()` lands in Camoufox's isolated Juggler world for free because
it never opts into the main world. Detection reuses `detectCaptcha` because an
earlier copied selector union drifted from `SELECTORS` the first
time a vendor was added. The Python watcher blocks because a sync Playwright
handle is bound to the greenlet that created it. After a raise it backs off
(5 s) so a permanently unsupported challenge does not re-attempt and re-bill
every tick forever, and "no captcha" is never a failure or the first tick would
sleep.

**Humanisation is an interface because two humanisers compose badly.**
camoufox's `humanize` juggler re-humanises every `mouse.move()` it is handed,
and running ours on top measured 82.1 s against 13.4 s on one GeeTest v4
slider solve. `mouse` mode detects such a browser itself rather than asking the
user to pick `none`, because nobody did: one 3 px step is timed against a
zero-length move, which pays the same round trip, so a remote browser's latency
is not read as humanisation. There is no page-visible probe to use instead, and
a zero-length move alone does not tell (camoufox passes it straight through).
A touch widget needs touch events: dispatching mousemove there is
the wrong event type, the page's touch handlers never fire, and the report
reads as a model that cannot solve mobile puzzles. Mode precedence is code,
then env, then mouse, the opposite of the model-identity settings, because an
env var flipping a desktop solve to touch dispatch would break every one
silently. Both mouse humanizers clamp the path to the window only when they
know the window: camoufox opens its context with `viewport: null`, so
`viewportSize()` is null and the window is asked for `innerWidth`/`innerHeight`
instead; a coordinate pinned to the edge of a guessed 1920x1080 is what
deadlocked its juggler (upstream #225), and the JS port carried that guess until
2026-09-14. Typing is per character with a drawn delay, never `type(text,
{delay})` or `fill()`: a constant inter-key delay is itself a signal and these
are the vendors that score typing cadence.

**`PhaseBudget` is always collected and printed only under
`CAPTCHA_TIMINGS=1`.** A budget you have to opt into is one nobody has when
the slow solve happens. Phases attribute rather than partition: a nested phase
counts under both names and re-entry counts once.

**A solve gives up for two reasons only: the vendor refuses to serve us, or the
loops are spent.** Every other early exit — a stale handle past its own cap, a
board that would not film, an unusable answer, the same answer twice, a second
under-selection banner, a round that pressed nothing — used to end the solve
with loops still in hand, and each had been added for a real incident. Now each
of those failures counts one loop, pauses `stale_element_backoff_ms`, and goes again;
`max_solve_loops` is the one bound, which is why the three per-failure caps are
deprecated rather than kept. What still ends a solve at once is what no further
round can change: a vendor refusal (HTTP 429 on its answer endpoint, or its
try-again-later screen), a closed page, the time budget, and our own API's
refusals. An animated board that will not film keeps its animated verdict, so
the next round films it again; answering it as a still is what once took two
video types from 3 solved to 0.

**The vendor's verdict is read off the wire, and it outranks the DOM.** The DOM
signals say something changed; the answer-check response says whether the round
was taken, and a widget that closes right after a refusal is not a solve. Every
shape the parsers read was recorded on the vendor's own demo page, a deliberate
wrong answer for the refusal and a real solve for the acceptance; the sanitised
bodies in `python/tests/fixtures/vendor_verdicts.json` are what both ports test
against. One vendor encrypts its deal endpoint, so only its URL is read there.
The listener is page-level, which sees the vendors' cross-origin frames, and
optional: a page object with no `on` is judged by the DOM as before.

**A page that has not drawn its widget is waited for, and the wait is not the
solve's.** `solve()` right after `domcontentloaded` failed 3/3 on a vendor demo
whose frames arrived a moment later, and the error blamed the selector table.
Detection now polls for `detection_timeout_ms` before believing "no captcha",
and the solve budget starts when there is something to solve. The "markup has
changed" message is kept for what proves it: a vendor frame on screen that no
selector matches, minus the frames the table marks `passive` (an invisible
badge). Code on the wire with no frame is reported as that, not as a broken
table.

**A 404 on `/solve-outcome` means different things by host.** A self-hosted vLLM
has no such route, so the first 404 there switches reporting off for the
process (and the JS port remembers it across solves). From the hosted API the
same 404 is a broken route: switching reporting off on it once hid every later
solve in a process from the ledger, so it is warned about every time instead.

**The npm package bundles the engine by allow-list.** The JS driver runs the
Python engine it ships, so `python/` cannot leave the tarball, but 3.1.0 also
shipped the engine's examples and Dockerfile because the bundler copied the
directory and only knew what to skip. `copy-python.mjs` now names what `pip
install` reads, and a test reads the real `npm pack` list.

## Grid detection

Since 5.0.0 the client finds no grid in the picture: the CNN element detector
and `find_grid()` are gone, and a reCAPTCHA grid's cells are the challenge frame's
`td.rc-imageselect-tile` rectangles scaled onto the screenshot (`_dom_grid` /
`domGrid`; fewer than four tiles, or no frame, is no grid). The selection marks
below are still pixel tests on those cells (`tool_calls/find_grid.py`).

**The teal selected-badge detector requires white within 2 px of the teal
hull.** Sky with a white pole in it satisfied the old test: 74 phantom
selections over 3051 corners. Zero slack fragments ringed renderings; 4 px
doubles the phantoms back to 32 for 1.2 points of recall. The phantom budget in
the test (0.012) is a ratchet set so the previous release fails it: on
2026-09-06 over 118 boards this tree measured 1.13% and origin/main 1.41%, and
the old 0.005 was against a corpus a third the size. Re-record both arms on the
same corpus in one commit, only ever downward. The residue is all one class,
blue sky plus something white.

## Rounds, bursts and gates

**Every capture is the whole viewport, cropped locally — never a clip.** An
element screenshot, `page.screenshot({ clip })` and a raw CDP capture with any
`clip` all make a headed Chromium paint frames at the clip's size: measured with
`Page.startScreencast` on a static page, 1-38 off-size frames per twelve to thirty
captures, which a user watches as the page flashing. An unclipped viewport
capture painted 0 changed frames, with `animations: 'disabled'` as with
`'allow'`, so `disabled` keeps its meaning (freeze CSS animation for a still) at
no visual cost. The crop reproduces the element screenshot exactly — Playwright
clips to the enclosing whole-pixel rect at the device pixel ratio, and so does
`crop_png` / `cropPng`; `test_browser_compat` compares the two on a real page at
DPR 1 and 2. It is also faster (no actionability wait): 35 ms against 69 ms on a
small widget. JS decodes the PNG with `node:zlib` rather than take an image
dependency. The one element screenshot left is a widget larger than the
viewport, which no viewport capture can hold; an element merely off screen is
scrolled in once, not per shot.

**A board's identity leaves out the vendor's verdict.** The board hash decides two
things: whether an answer is a repeat (it is part of the answer's signature), and
whether armed fallback plans still belong to the board up. It was the sha1 of the
whole widget photograph, so a "Please try again" toast drawn over the same board
was a different board. Measured on an hCaptcha-style line fixture (unhumanized JS,
round timing varied): one unchanged board read `5fe699bd`, `80c5b1fd`, `80c5b1fd`,
`5fe699bd` over four rounds. The toast is up for about two seconds after a miss, so
whether a round's shot caught it was down to timing. Round 2's new hash let the
same wrong answer be pressed again; round 4's return to the first hash threw away
three armed plans. The cursor was ruled out: round 4 matched round 1 pixel for pixel
with the pointer elsewhere. The identity now takes its own photograph with every
`feedback` selector (each vendor's `banners`, then the generic `[role="alert"]` and
toast names) set to `display: none` through the capture's `style`, so the layout is
the no-message layout. Waiting the toast out was rejected: its length is the
vendor's, and a fade caught midway is a third hash. The model's photograph keeps the
message. It costs one extra capture per round on a board that was not filmed.
Puppeteer has no `style` option, so its adapter puts a `<style>` into each frame
for the capture and removes it after. Python passes `style` only on
Playwright 1.41 or later; an older one raises TypeError, and `_shot` retakes
the capture without it, so the solve goes on and only the mask is lost.

**A checkbox is never a board.** It used to take the board round: the paint
poll, the classifier's film and — when the detector missed the box on a half-drawn
frame — an inference on the checkbox picture, which the model answered with a
drag. The box is clicked through the DOM (`SELECTORS[v].box`), and found by
`find_checkbox` on ONE capture only where the DOM cannot reach it (Turnstile's
closed shadow root, a frame that refuses access); the model is never asked.
After the click the round waits, on DOM signals, for the challenge frame or the
checked state — without that wait the next round found the checkbox still up and
clicked it again.

**Turnstile draws its checkbox frame in a closed shadow root.** Measured 2026-12-30 in Chrome
and Camoucat: `iframe[src*="challenges.cloudflare.com"]` matched none of them, and
a widget was found only by its `.cf-turnstile` container, which a full-page
Cloudflare check does not have. The browser still lists the frame, so when no
selector finds a widget `detect_captcha` tests each listed vendor frame against the
same table. The frame's size is tested too (`checkbox_sizes`, `offsetWidth` and
`offsetHeight`, so a CSS transform does not change it): an invisible reCAPTCHA's
badge is a visible 256x60 frame. Drawn sizes: Turnstile 300x65, 150x140 and as wide
as its container x65; reCAPTCHA 304x78 and 164x144; hCaptcha 302x76 and 158x138.

**Our own gesture is not the board moving.** A hovered tile or button repaints,
and a film that catches the highlight arrive and leave sees "a screen came back"
and calls a still board a cycle — measured, a still board filmed as animated
after a refused answer, because the cursor was left on Verify. Before a board is
judged the pointer leaves it past the nearest edge, and any frame taken within
`INPUT_SETTLE_MS` (400 ms, longer than a CSS hover transition) of our last
gesture is dropped. The JS idle wander hovers the board during inference, so a
change seen across it is not counted as evidence the board cycles.

**The board paints before the round asks anything about it.** A round opens on
two questions — which expert answers it, read out of the DOM as "is there a text
box in here", and whether the board cycles, read off its motion — and both were
asked at the top of the round, before the widget had necessarily drawn. A
resolved vendor frame holding nothing answers both wrongly in the same way: no
box to find, and no motion but its own arrival. The paint wait is not new and
was not added for this; it already ran a few lines further down, and it moved
ahead of the two decisions that depend on it. Anything that wants to know what
the board IS goes after it.

A reCAPTCHA round is the exception, and it is not a special case so much as the
same rule read the other way: it is asked neither question — never typed, never
filmed — and it waits for its board at the grid gate, on the cells themselves.
Waiting for the paint in front of that gate measured 0.8-1.8s a round on the
family with the tightest per-board budget, and covered a board the gate below
already covers.

**A verdict is read off the film, not off the clock the film ran on.** The
speculative round films the widget while the model reads one screen of it, then
asks the film whether the board moved. The ask is what takes the time, so on a
slow round the recording is over before it is questioned — and a verdict that
only ever read a film still rolling called every finished one a still. The
Python port never had this: its burst is synchronous, so it computes its verdict
at the end of its own window. The JS recorder now answers the same way.

**The blank-board gate exists because the settle gate cannot see a blank
rebuild.** Measured on gt4.geetest.com's slide demo on 2026-09-12 over ten live
attempts: six of fifty-two requests carried a board with under 5% ink and every
one answered dead centre. A blank panel is perfectly still, so stillness cannot
catch it. The gate measures structure (share of centre pixels off the modal
grey), not ink, because geetest_v4_svg is line art on white; from the centre
box, because caption and icon chrome paint early; floor 0.015 against 0.000 to
0.004 blank and 0.19 to 0.56 painted. A `False` means wait, never give up: a
gate that can refuse to ever take a picture is worse than the blank picture.

**Bursts are filmed with `animations: 'allow'`.** Playwright's `'disabled'`
freezes infinite CSS animation, so bursts sliced GeeTest svg to `mode=static`
forty identical frames at a time; canvas-animated boards hid the bug, because
the flag does not touch canvas. `shot()` defaults to `'disabled'` and exactly three sites pass
`'allow'`: the burst, the keyframe wait and the freshness anchor.

**`MOVED_DURING_INFERENCE_DIFF = 0.002` is a separate, tighter number than
`staleFrameDiffThreshold` (0.02).** At 0.02 the guard was blind to GeeTest svg;
0.001 is the noise floor. Third time this file applied a coarse threshold to a
fine question.

**`BURST_ANIMATED_SCREENS = 6`.** The odd-animal board measured 38 distinct
screens in 4 s with no repeat; past 6 (which equals `DEFAULT_MAX_KEYFRAMES`)
there is already more motion than a keyframe answer can describe. The read is
safe only because the speculative burst does not wander the cursor: one live
burst reported a dozen screens that were the mouse. reCAPTCHA is never
speculated because its dynamic 3x3 replaces tiles in place and a burst there
films a fade and calls it a cycle.

**The keyframe wait moved from 6 s to 9 s, and the animated budget hangs off
it.** GeeTest svg dwells up to 2.7 s per screen, so a three-screen cycle is
8.1 s worst case and 6 s gave up one screen short however well aimed.
`videoBudgetMs` is derived from it on both ports, and a JS test once pinned a
local `6_000` that kept passing after the default moved. The budget is granted
once per solve (per burst would be unbounded), sized from the burst ceiling (a
4 s window cannot contain a 5.3 s cycle), never abandoned partway (stopping at
frame 27 of 40 gives a recording that may not contain the screen), and refused
before recording with the knobs named. The burst hang detector must be slack
against the work it supervises: 16 of the Python port's 69 failed attempts in
one run were it firing on a still board. There is no "enough screens, stop
filming" exit: both spellings were measured on number_with_highest_value_video
and failed every seed either way.

**The second look is a question, and the clip it records answers it.** A board
that failed a round buys one recording, because "settled" is not proof of
static. That probe used to declare the board animated *before* filming it, so an
ordinary miss on a still board — a slide landing 3% wide, a grid read wrong —
went to the video expert, which can only answer a still with a frame number no
widget will take. The answer then repeated until the no-progress fence tripped:
three rounds and twenty-three seconds where one re-ask would have done, and a
board that needs a second drag never got one. The clip decides now, and it may
only PROMOTE: an animation the settle classifier already measured is never
demoted by a film that ends on a settled screen, which is exactly what a board
that plays once and stops films like.

**The camera does not stop when the answer is sent.** A burst can only show the
model the screens that fell inside its window, and the answer it produces is
identical next round by construction: sampling is greedy, so the same frames give the same answer. A board whose answer lived
on a screen the window missed therefore had no second chance — the stored plan
was re-pressed until the no-progress fence tripped at round 3 of 6, with half
the budget unspent. Measured live on 2026-09-15 against the vendors' own pages,
one animated board read **2/15 and 6/12** on the two served models, where
the driver that still re-filmed every round had recorded **36/36**. Re-filming
had been retired as a defect — it did exhaust the budget — without anyone
noticing it was also the only retry an animated board had.

So the film now runs for the whole solve and every round slices a **strictly
longer** one. This works because a keyframe is a distinct SCREEN, not a frame:
`_detect_cycle` returns one representative per screen in the cycle, so a longer
film converges on the cycle instead of growing the request, and on a board that
never repeats `_even_indices` spreads its six picks across the whole solve
rather than across four seconds. A refused answer drops the PLAN and keeps the
film; only a board that is gone stops the camera.

**The two ports accumulate differently, and that is not a divergence to fix.**
The JS recorder is an async loop on the solver's own event loop, so it films
continuously — through inference, through the verdict wait — and pauses only
while we click, because a frame of the board wearing our own answer is not a
screen the board ever showed. Sync Playwright is thread-affine, so the Python
port cannot run a camera on another thread at all; it films another chunk each
round and slices the accumulation. Same contract — a refused animated answer is
re-asked against strictly more of the board — at a sparser sample.

**`DEFAULT_RECAPTCHA_MAX_DYNAMIC_ROUNDS = 8` sits inside the gateway's comped
band.** Rounds 1-5 are billed, 6-10 served and comped, 11 refused with 409; 8
keeps a margin on both sides. If the billable cap moves, re-derive it and move
`limits.test.ts` in the same commit.

**The `[answer]` stdout line is graded by Tier 3 with Tier 2's grader.** That
separates driver bugs from model misses, and it is how a 2.5% drag undershoot
hid behind an 87% held-out score.

## The MCP server

**Nothing charges a card without a human.** `get_topup_link` returns a URL. It
does not charge a card, and there is no tool that can. `solve_captcha` spends
credits already bought, which is what the key is for.

**`solve_captcha` runs the solver as a child process, never in the server.**
Three reasons, each sufficient. The solver logs to stdout, and stdout is this
server's MCP transport. Installing the client runs a Python bootstrap, and the
account tools are the onboarding path, which must stay light (see the first
section). And a solve that crashes, or a browser that hangs the CDP connection,
takes down a child, not every tool. The child is `captchakraken attach` from the
npm client, at `SOLVER_VERSION`, run through `npx -p` beside a pinned
`playwright-core`: the MCP package keeps its two dependencies and npm caches the
solver after the first call. `SOLVER_VERSION` must equal `js/package.json`'s
version (a test holds it there), and `publish-mcp` waits for `publish-npm`, so
the server never points at a client npm does not have yet. A solve outlives
`TOOL_WAIT_MS` routinely on its first run, so it is kept by browser endpoint and
the same call resumes it, as `sign_in` does; a finished answer is forgotten only
once a call has collected it. A second request for a browser with a solve
running is refused, whatever its `url_contains`: two hints can name the same tab,
and two solvers in one tab click over each other.

**Errors list tabs by scheme, host and path only.** An agent attached to a
person's own Chrome (Hermes's `/browser connect`) sees tabs it never opened, and
their query strings and fragments carry session ids and tokens into the agent's
transcript. Matching still runs on the whole URL.

**On Windows the MCP runs npm's `npx-cli.js` with its own Node, not `npx`.**
`npx` is a `.cmd` shim there, which `spawn` cannot start without a shell, and a
shell would parse the agent-supplied CDP URL as shell syntax.

**Attaching picks a tab by rule, and ambiguity is an error.** `pickTab` /
`pick_tab` solve the only tab, or the one tab whose URL contains `urlContains`.
Several tabs and no hint, or a hint that matches none or several, raise an error
listing the open tabs. Guessing — the newest tab, the one with a captcha — would
mean the solver clicking on a page the agent did not mean, in a browser that
belongs to someone else. Detaching is `browser.close()` on the CDP connection,
which only disconnects: verified against a live Chromium, whose tab and process
both survived it from each port.

**`attach` lives in the TypeScript driver's bin, not the Python CLI's table,
for the npm package.** Every other `npx captchakraken` command forwards to the
engine, but attaching is driving a browser, which is the driver's job; the
Python CLI has its own `attach` on Playwright for pip users. Both print one JSON
line on stdout with the solver's log moved to stderr, and use the CLI's exit
codes, so `solve_captcha` reads either. The bin's first-run Python bootstrap
prints to stderr for the same reason: on a first `npx` run its pip output once
came out ahead of the JSON answer.

**The skill pins exact versions, and the MCP tests hold them.** ClawHub refuses
"remote `npx @latest` execution without clear reviewability", and a skill that
names an unpinned package runs whatever was published last. Every `npx` line in
`skills/captchakraken/SKILL.md` names the version this repository releases;
`mcp/test/skill.test.mjs` fails when one drifts. It also keeps the skill installable
in Hermes, whose installer scans every community skill and refuses a
"dangerous" verdict even with `--force`: one mention of Hermes's own config-file
path is a critical "persistence" finding, and it blocked this skill until it was
reworded. Medium findings (a loopback URL, an `npx` line) are informational.

**There is no n8n node, because n8n's own toolchain cannot ship one that drives
a browser.** n8n 3.0 (November 2026) loads only verified community nodes by
default, and its lint rules — which `n8n-node release` runs — forbid runtime
dependencies, child processes, `process` and file access in every community
node, verified or not. A node can make HTTP calls and nothing else, so an n8n
integration is a node calling a hosted endpoint that drives the customer's
remote browser, which does not exist yet.

**Two credentials in two files, nothing encrypted, keyed by base URL.** `ckm_`
can mint and `ck_live_` can only spend; one file holding both is a strictly
worse blast radius for no gain. Encryption at rest on a developer machine is
ceremony, not protection. The store is keyed by base URL so a dev token is never
silently presented to production. It is written to a 0600 temp file, renamed
into place, then `chmod`ed again because an existing file's mode wins on some
filesystems. XDG then `~/.config` on every platform, not `%APPDATA%`: one path
is easier to tell a person to delete than three. The endpoint is written beside
the key, since a key without one authenticates flawlessly against a local port
with nothing behind it. `CAPTCHA_KRAKEN_STATE_DIR` is honoured because the
Python client honours it.

**`TOOL_WAIT_MS = 25_000`, and the device flow resumes.** Sixty seconds is a
common MCP client timeout and a sign-in that blocks for two minutes gets killed
with the device code stranded, so the tool returns `waiting`, persists the
pending code, and the next call resumes it. `slow_down` doubles the interval
permanently per RFC 8628 §3.5; an implementation that ignores it hammers an
unauthenticated endpoint. A 401 on an authenticated call drops the stored token
so the next `sign_in` is clean; device endpoints are exempt because they answer
400/401 for reasons that have nothing to do with a stored token. `sign_out`
revokes server-side first and keeps the file on failure, because the file is
the only copy.

**`get_models` reads each flag for what it says.** `hosted` and downloadable
are separate; deriving one from the other misreported Twilight and Abyss both
ways. There is no video line, on purpose: animated support is a generation
property, and on 2026-09-06 the control plane had Sunlight flagged false.
`AccountResponse` fields are optional for a control plane older than migration
0008; absent reads as "a normal account", which is the safe way to be wrong.


## Navigation, coverage and pins

**There are two maps, and only one of them is committed.**
`FILE_PURPOSES.md` answers "where does X live?" and is tracked, reviewed and
gated. `repomix-output.md` answers "does a helper for this already exist?", is
generated by `npm run repomix` in well under a second, and is gitignored — a
generated map that is committed goes stale and still gets trusted, which is worse
than not having one.

**The map is uncompressed, against the letter of the spec.** repomix's
`compress` mode keeps classes, functions and interfaces but drops plain
declarations: with it on, `js/src/limits.ts` came out as an empty code block, and
`grep -nE "const foo ="` — the search the rule actually tells you to run — found
nothing. Comments are still stripped. The map is 519 KB instead of 171 KB, which
costs nothing for a file nobody commits.

**The root `package.json` is tooling, and says so loudly.** repomix and the
codebase-map gate need a manifest, and putting them in `js/` would ship a
contributor's tools to every consumer of the published package. So the root
manifest is `private: true`, is published nowhere, is named in
`FILE_PURPOSES.md` as tooling-only, and is the first thing `CONTRIBUTING.md`
explains about the layout — because three manifests in one repo is already
enough ambiguity about which one `pip install` and `npm i` actually use.

**`FILE_PURPOSES.md` is now gated, in both directions, before any test runs.**
`.github/scripts/check-file-purposes.mjs` compares `git ls-files` to the table
rows and fails on a tracked file with no entry, an entry naming a path that is
gone, and a path listed twice. It has no dependencies so it can run before
anything is installed, and every test job waits on it: a missing row is one line
to fix, and discovering that twenty minutes into a test run is a waste nobody
chose.

**Coverage floors are set at what the suites measure, not at what the spec
asks.** A gate that is red the day it lands blocks every pull request and
teaches the team to bypass gates, which costs more than the gap it advertises.
The floors are the measured values rounded down (Python 69%, TypeScript 73%
lines / 80% branches after the 2026-09 code cut); they go up, never down.

**The Python floor is measured on the interpreters CI actually runs.** 3.10
reports 58.33% and 3.12 reports 58.31% — 0.02 of a point apart — so the
threshold runs on both legs rather than on one measured leg and one guess. The
first version of this was measured on 3.14, the only interpreter on the machine
at the time, and that habit is what produced the numpy break below; a real 3.10
environment (`uv python install 3.10`) costs two seconds.

**c8 and `node:test`, not Vitest and `@vitest/coverage-v8`.** The spec names
Vitest, and switching would mean rewriting 30 test files that currently import
`node:test` — a change to the tests themselves, which is not something a
coverage gate is allowed to smuggle in. c8 reads the same V8 coverage Vitest
would and emits the same lcov. The `sourceMap` flag in `tsconfig.test.json`
exists only so those numbers land on `src/*.ts` rather than on compiled output;
`dist/` is built by `tsconfig.json` and carries no maps.

**c8 runs without `--all`, and the new tests did not change that.** With `--all`
pointed at a TypeScript source tree every file still reports 0% — the synthesised
entries collide with the source-mapped ones, which is a c8 limitation rather than
a function of how much is tested. Without it a module no test imports would be
invisible, and the reason that is survivable is checkable rather than assumed:
comparing the report's file list against `src/*.ts` leaves exactly one file out,
`playwright-types.ts`, which is types only and emits no executable line. Re-run
that comparison when adding a module; do not reach for `--all`.

**`mcp/` has no coverage number because it has almost no test suite.** Its gates
are a type-check, a build, a real MCP handshake against the built binary, and a
few unit tests on the built output: `get_pricing`'s text against both rate-card
shapes, the `solve_captcha` child process, and the version pins in `server.json`
and the skill. A
percentage measured over a smoke test would describe nothing, and inventing one
to fill the column is worse than leaving the column empty.

**Codecov uploads are gated on the token; the thresholds are not.**
`CODECOV_TOKEN` does not exist in this repo yet, and on a fork PR it never will —
`pull_request` does not expose secrets to a fork's own run, the same reason the
driver gate cannot run there. So the upload step skips when the token is empty
while `fail_under` and `check-coverage` run unconditionally. A required check
that passes by not running is worse than no check at all.

**Every version is exact, including CI actions.** All four manifests pin `==` /
no-caret versions taken from what actually resolves and passes, and every GitHub
Action is pinned to a commit SHA with its release tag in a trailing comment —
`actions/checkout@…` was `@v4`, a moving tag that silently changes what runs on
every PR. A version changes through a reviewed PR or not at all.

**A pin must install on the floor the package promises, not on the interpreter
that pinned it.** `numpy==2.5.3` was chosen from a 3.14 environment and turned
the 3.10 leg red on arrival: numpy 2.5.x declares `Requires-Python >=3.12`, so
pip could not find any candidate at all. The fix is 2.2.6, the newest numpy that
still covers 3.10 — not raising `requires-python`, which would drop a platform
installed users are already promised and is a breaking change, not a pinning
detail. Every other pin was re-checked against 3.10 the same way, and the full
suite now runs green on real 3.10.20 and 3.12.13 interpreters before the pins
are believed.

REVERSED IN 3.0.0, and the reasoning above is why it took a major version to do
it. The floor is now 3.11. `cursory` — the recorded-trajectory mouse — declares
`Requires-Python >=3.11` and requires `numpy~=2.3.3`, which declares the same,
so 3.10 could not be kept by choosing a different pin: there is no version of
either that runs there. Dropping a promised platform is a breaking change, which
is exactly what a major version is for, and 3.10 reaches end of life in October
2026. The rule itself is unchanged and still the one that matters — resolve
against the floor `requires-python` promises, whatever that floor currently is.
CI's legs moved to 3.11 and 3.12 in the same commit, because a floor nothing
tests is not a floor.

**The map tool is pinned above the repo's own Node floor, deliberately.** The
packages and CI run Node 20; `repomix` needs 22 from 1.14.1 onward. Every
repomix that runs on Node 20 is covered by an unpatched command-injection
advisory, so the root tooling manifest declares `engines.node: ">=22"` and keeps
the patched version. It is a contributor tool, published nowhere and never run
in CI, so the cost is a clear `EBADENGINE` warning rather than a broken build —
and that is a better trade than shipping a known RCE to save a Node upgrade.

**The Python matrix does not fail fast.** A 3.10 failure used to cancel the 3.12
leg mid-install, so a run that should have reported "3.10 cannot resolve this
pin, 3.12 is fine" reported only the first half and left the second unknown. The
legs are minutes long and Actions minutes are free on a public repo; the
information is worth more than the cancelled runner time.

**The `serve` extra is pinned to vllm's own numbers, and cannot be verified
here.** `vllm==0.29.0` declares `torch==2.13.0`, so that pair cannot disagree.
Neither the pins nor the ranges they replaced resolve on a CPU-only box running
Python 3.14 — checked both ways — because the CUDA kernel packages have no wheel
for it, so this pin is no more fragile than what it replaced. Confirm it on a
machine with a GPU before the next release: `pip install --dry-run
"captchakraken[serve]"`.

## Residual, and deliberately not fixed here

**`python/Dockerfile` bases on a torch 2.7.0 image while the `serve` extra
installs 2.13.0 over it.** The old range did the same thing, so this is not new,
but pinning made it legible. Aligning them is an image change with a real GPU
test behind it, not a docs pass.

**The two v1-architecture test files are gone, not skipped.** They imported a
module that is not in this repo, so they could never run under any condition; a
visible `importorskip` was an improvement on silence but it was still a green
check over nothing. Deleted rather than ported: the v1 planner they exercise no
longer exists here.

**The grid-detection corpus of real captures is not in this repo.** The tests
that measure detection rates over it skip when the directory is absent, which is
the case in every clean checkout, so the hermetic gate covers the geometry rules
rather than the rates. It is also part of why the Python floor is where it is.
*Superseded in 5.0.0:* those tests went with the detector; grids come from the
DOM tiles.

**Dead code was carrying part of the coverage gap.** Removing four unreferenced
`find_grid` tracer helpers, three unreferenced overlay drawing functions, a
prompt builder that duplicated `prompts.py` while hardcoding the newest
generation, a leftover `promisify(exec)` in the TypeScript solver, and nine
unused imports moved Python coverage from 53.45% to 54.74% without a single new
test — those lines were uncovered because nothing called them. Two rules made it
safe: an exported symbol is published API and was never a candidate, and every
deletion had to be unreferenced across `git ls-files` AND across the installed
consumers on this machine.

**Test output is kept out of the published package by the bundler, not by the
test.** `python/tests/test_solver.py` writes debug PNGs to `latestDebugRun/`
relative to the working directory, and `js/scripts/copy-python.mjs` whitelists
`python/` wholesale into the npm tarball — so before this was fixed, running the
suite and then building would have published a coverage dump and a folder of
debug images. Both are now skipped by the bundler and gitignored; the test still
writes into the tree, which is where it should be fixed.

**Three advisories against the MCP SDK's transitives are left open, because the
vulnerable code is never loaded.** `fast-uri`, `hono` and `qs` arrive under
`@modelcontextprotocol/sdk@1.30.0`, which is the latest release, so there is no
upgrade to take. They reach us only through the SDK's HTTP transport; `mcp/src`
imports `StdioServerTransport` and nothing else, so that transport is never
constructed and those packages are never on a code path this server executes.
We deliberately did not add npm `overrides`: forcing a transitive to a version
its parent did not choose is an upgrade rather than a pin, and this is the one
package with no test suite to catch what it breaks. Re-check when the SDK
releases.

**Filming while the model is asked is only free if the camera stops first.**
The speculative burst reads the still and records the widget at once, and the
claim that makes that free is that the recording happens inside a wait the solve
was making anyway. It did not: the settled exit waited on the inference as well
as on the board, so once a board had shown one screen and held it for a full
floor window — nothing further to learn — the loop went on screenshotting at
10 fps for as long as the model took. Measured on a still GeeTest 3x3 photo grid
that broke the 20 s board ceiling: one distinct frame in 120, and the burst
still ran its whole 12 000 ms because that one model call took 22.6 s. The JS
port never had this — its burst breaks on the settled window alone — so the same
board reported `burst 1.5s` + `inference 1.8s` there and `burst 12.1s` plus a
10.4 s hole here. The hole was the second half of the bug: the post-burst wait
for the answer sat outside every phase, so the largest cost on a slow board was
attributed to nothing at all and the report read as "the burst is slow".

**The burst's windows are milliseconds, and were counted in frames.** "A burst
must outlast one full cycle" is a claim about SECONDS: the floor is what makes
the still verdict sound, because it is longer than the longest dwell a cycling
board holds a screen for (max 2.7 s measured on the GeeTest svg board). Both
loops expressed it as `video_burst_duration_ms / (1000 / fps)` frames instead,
and the two only mean the same thing while the loop reaches `video_burst_fps` —
which it does not when a screenshot costs more than the interval. There is no
frame-dropping: the loop sleeps `interval - elapsed`, so a slow camera simply
runs long, and the window stretches by exactly the ratio.

Measured on one element screenshot, same fixture, same box: 15.8 ms through the
desktop browser against 183.5 ms through Chromium at a phone's device pixel
ratio of 2.625. It is the DPR and nothing else — the same viewport and touch
emulation at DPR 1 costs 66.6 ms — so a 40-frame floor meant 4.02 s on one
driver and 8.25 s on the other, for identical evidence, while the inference it
overlapped had finished at 2.15 s. The same ratio scaled the 12 000 ms ceiling
to 20-31 s, which is a whole solve budget on a board that never moved.

The frame count was wrong in both directions, and the regression tests pin
both: a fast camera reached the floor's frame count in 400 ms of a 500 ms
window, so it also cut the clip SHORT of the dwell the window exists to
outlast.

`burst_hang_deadline_ms` keeps its 3x margin. It stopped being a budget for a
slow loop the moment the loop bounded itself in wall-clock, and is now only
what it says it is: headroom for a single screenshot that never returns.

**The rate a burst reports is the rate it achieved.** The slicer dates frames
by it, and a clip logged as "40 frames at 10fps" that actually ran at 5.4 is
what kept the stretched window out of every log and every phase report. It
moves no frames — the slicer picks by index and uses the rate only for
timestamps — so this is honesty in the manifest, not a change of behaviour.

**Re-asking the same pictures is arithmetic, not a retry.** A refused animated
answer drops the ANSWER and keeps the FRAMES, which is right for a cycling
board: the frames do not change, the answer merely landed on the wrong screen.
It is wrong for a clip the slicer could not find a steady screen in.
`steady_screens` counts the screens the clip can be PROVEN to come back to, and
zero means a continuous animation — the keyframes are arbitrary slices of
something that never holds still, the frame number refers to nothing, and the
same question about the same pictures returns the same answer until the solve
dies on `max_no_progress_rounds`. Resampling does not rescue it: a temperature
moves the coordinate a little, not the reading. Those clips are now thrown away
on refusal, which is what lets the next round re-classify a board that has
stopped moving as the still it now is.

**`PIECE_SELECTORS` is a second vendor surface, and it fails silently.**
(Generation 2 only, and since the slide tracker only for a piece with no track.)
The widget selectors failing is loud — nothing is detected. The piece list
failing is not: the driver solved anyway by measuring what moved, so the pass
rate did not move and no gate could see it. Re-measured against the live vendor demos 2026-09-13 and it had two
defects. Tencent's piece carries a real, stable, vendor-named class that matches
none of the generic patterns, so every live Tencent slide had been taking the
fallback. And on Yidun the generic `[class*="jigsaw"]` matches TWO elements, the
first in document order being the widget's own container — five times too wide
and never moving — so "first visible match" would have handed the correction
loop a number that cannot change. The lookup now takes EVERY match of each
selector and keeps the first that could BE a piece, using the same size bound
the geometry path already throws a measurement out on. GeeTest has also started
stamping a per-build hash alongside the plain class; the plain one still matches
today, and the day it stops is the day the list goes blind, which is what the
live check is for.

**Every selector lives in one typed table, and the driver speaks locators.**
`SELECTORS` (loaded from `captchakraken.config.json` by `selectors.ts` / `selectors.py`) is a
`Record<Vendor, VendorSelectors>` with one row per vendor: hosts on the wire, challenge and checkbox iframes,
inline widget shapes, the response field, the accepted and checked markers,
submit controls, text inputs, slider handles and pieces. Detection, the solved
test, the fresh-round test and the banner read are each one generic pass over
that table, in table order, so a vendor is added by adding a row and the type
checker refuses a vendor with no row. Before this the same selectors were
scattered across a dozen per-vendor branches in each port, the two ports had
already diverged (Python's "widget in the DOM" test did not count the inline
vendors; Python's fresh-round test skipped the frame-hash check for reCAPTCHA),
and the vendor hint was sniffed off the iframe `src` by a second copy of the
same substrings. The vendor and frame role are now whichever row matched. The
driver queries with `locator(sel).filter({ visible: true }).all()`, every
selector of a pass at once, never `page.$()`: the visibility filter is
Playwright 1.51+, and a stale locator is resolved to a handle with a 1 s timeout
because `elementHandle()` otherwise waits the default 30 s for a widget that
has just closed, which blows the solve budget instead of reading as stale.

**The mouse path is not ours and should not be.** It was a Bezier arc with a
Fitts's-law duration, an ease-in-out velocity profile, speed-scaled jitter and
an overshoot-and-correct. Every one of those is a MODEL of what a hand does,
tuned by hand, and every one is a closed form — which is exactly what makes it
findable. A detector does not need to know our constants; it needs to know that
the path is drawn from a two-parameter family at all. `cursory` models nothing:
it searches a database of thousands of trajectories recorded from real people
for the closest match to the requested movement, morphs that recording onto the
endpoints, and re-noises it. The realism is measured rather than asserted, and
the worst case is a bad recording rather than a recognisable curve.

IT ALSO SETTLES THE DUAL-PORT PROBLEM FOR GOOD. Every other shared surface is
two implementations and a test that they agree. The mouse was one algorithm
written twice and pinned STATISTICALLY, because that is the best two
independent implementations can do: a curve written twice differs in the last
bits and then diverges over a thousand samples. `cursory-js` is a port rather
than a rewrite — both reduce to the same numpy PCG64 stream — so a seed gives
the same trajectory in both, and the parity is now pinned exactly, timings
included. Measured: seed 42 over (120, 80) -> (940, 560) is 48 identical points
in both, coordinates agreeing to about 2e-12 px (V8 and CPython rounding `exp`,
`atan2`, `sin`, `cos` differently) and timings equal outright.

WHAT IT COST, AND WHAT IT DID NOT. Move durations track the old model at the
median (193 vs 197 ms over 30 px, 681 vs 708 over 1000) with a much longer tail
— max 1354 ms against 819 — which is what real people look like and is the
thing to watch against the per-board clock. Import is ~60 ms and the first call
5 ms, against a numpy the client already loads, so the per-solve cost
is noise. Touch uses the same recordings at 90 Hz; a tap adds a one-pixel contact
wobble, because a motionless tap is a synthetic one.

TWO PIECES OF OUR OWN MODELLING ON TOP OF THE RECORDINGS WERE REMOVED in the
2026-09 code cut, and this reverses what an earlier entry here said. A drag used
to be redrawn until the recording did not overshoot the drop point, because a
pointer carrying a piece drags it past the notch and back (6 to 25% of raw draws
ran more than 2 px past, with a tail reaching 200 px past a 150 px move). A
swipe used to add an AR(1) contact-patch wobble at a 0.85 directness, measured
23% faster than the mouse recordings at 150 px, with cursory arcing about twice
as far as the finger model it replaced (11.4 px vs 23.7 px of bow at 150 px).
Both were our own closed forms layered on someone else's measurement, which is
the thing the mouse model was replaced for; the tap wobble stays because a
motionless tap is the one thing no digitizer produces. If drags start failing
on the drop or a vendor starts scoring swipe spectra, this is where to look
first, and the numbers above are the baseline.

THE LICENCE IS THE PART TO BE CAREFUL WITH. CaptchaKraken and all its models are
LGPL-3.0-only; Cursory's packages remain LGPL-3.0-or-later. They are ordinary
installed dependencies: declared in `pyproject.toml` and `package.json`, resolved
by the user's package manager, never vendored, inlined, or bundled. `tsc` leaves
`require('@jwriter20/myuri')` (which brings `cursory-js`) as a runtime import
rather than inlining it, and `copy-python.mjs` copies only our own tree.
Vendoring any of them would change the distribution and notice obligations, so
do not, and see NOTICE.

**Since 5.2.0 the driver reaches cursory through myuri**, which mirrors what
camoufox did. myuri plays a recording at the mouse's own report rate instead of
at a fixed `frequency`. It draws one person per seed (speed factor, overshoot,
wpm, typo rate, each inside its `variation`), and it plans keystrokes as timed
down/up pairs with rollover and corrected typos. Three things stayed ours.
First, `_tame`: the recordings still swing up to 300 px off a 140 px line, and a
drag carrying a piece cannot afford that. Second, `_densify`: myuri's samples
can still be 70 ms and 230 px apart. Third, the pause table between gestures.
`speed` is the only new knob. `fast` lays `mouse.speed_factor 2.5` and
`typing.wpm 110` under the caller's `humanize_settings` and scales the pause
table by 0.5. It exists because a customer's Yidun click-in-order board had a
5 s budget and the mouse alone took 2 to 3.6 s of it. The settings passthrough
refuses unknown keys at construction, as camoufox's does. A typo in a speed
knob that silently did nothing is the failure this guards against. myuri's JS
package is ESM-only and our client is CommonJS, so `require()` of it needs
Node 20.19 or newer (require(esm)); `engines` says so.

TWO PACKAGING CONSEQUENCES, both deliberate and both part of the major bump.
The Python client's `numpy` pin moves from 2.2.6 to 2.3.5, because Cursory
requires `numpy~=2.3.3` and the old pin was OURS — opencv asks only for
`numpy>=2`. That conflicts with `numba`, which arrives only under the `[serve]`
extra (vLLM self-hosting) and is never imported by the solver. And the JS client
gains its FIRST runtime dependency; it had none, which was a real property of a
package meant to be embedded, and it is worth knowing that it is gone.
