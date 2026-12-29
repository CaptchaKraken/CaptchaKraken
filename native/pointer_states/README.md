# pointer_states

The CaptchaKraken pointer models on llama.cpp, for everything the vLLM build has
no kernels for: any GPU with a Vulkan driver on Linux, and Apple silicon through
Metal. Stock `libllama` and `libmtmd` run the language model and
the vision encoder over the board's prompt, and this program returns the final
hidden state of every token. The pointer heads read those states in Python
(`captchakraken.pointer.llamacpp_engine`).

`captchakraken fetch` downloads the release binary and checks its sha256, so
users never build it.

## Building

The release build, in Docker, so the binary runs on glibc 2.35 and newer:

```bash
docker build --output native/pointer_states/dist native/pointer_states
```

On the machine itself (cmake, a C++17 compiler, glslc and the Vulkan headers;
on Ubuntu 24.04 `build-essential cmake patch python3 glslc libvulkan-dev`):

```bash
native/pointer_states/build.sh
```

Both download the llama.cpp release pinned in `build.sh` and link it in
statically. On Linux the result needs only `libvulkan.so.1` and glibc at run
time, on a Mac only what macOS ships. There, `build.sh` needs cmake and the Xcode
command line tools.

## Publishing a new build

1. Change `LLAMA_CPP_TAG` in `build.sh` and `POINTER_STATES_RELEASE` in
   `python/src/captchakraken/selfhost.py` together (a test checks they match).
2. Run the `pointer_states binary` workflow. It attaches the Linux and Mac builds
   to a draft of the GitHub release `pointer-states-<tag>`.
3. Put the sha256 of each, from the job summaries, in `POINTER_STATES`.
4. Score the GGUF models through it against the full-precision reference
   before it ships: llama.cpp's vision path has cost accuracy before.

## Protocol

```text
pointer_states MODEL.gguf MMPROJ.gguf [--lora ADAPTER.gguf] [--experts-in-ram] [--threads N] [--ctx N]
               [--batch N] [--device PCI | --cpu]
pointer_states --list-devices
```

It prints `{"ready": true, "n_embd": D}`, then answers one JSON line per
request line:

```text
{"parts": [{"ids": [...]}, {"media": [{"rgb": PATH, "w": W, "h": H, "video": false}]}, ...], "out": PATH}
{"ok": true, "n_embd": D, "ms": T, "chunks": [{"text": [ids]}, {"media": N, "grid": [W, H]}, ...]}

{"write": [ids], "max": N, "stop": ID}
{"ok": true, "ms": T, "ids": [...], "alts": [[ID, GAP], ...]}
```

Text comes as token ids, so nothing is tokenized twice. A media part is one
vision span: a picture, or two adjacent video frames (`"video": true`), which
are one temporal patch, as Qwen merges them. Each `rgb` file is raw RGB bytes,
`W*H*3`. `out` receives float32 `[n_tokens, D]` in prompt order, and `chunks`
is the token layout behind it, which the caller checks against the model's own
processor. `write` goes on from the last prompt, once per prompt, and writes greedily; `alts` is
each token's runner-up and how far behind it was in log probability.

`--lora` adds an adapter to the model. `--experts-in-ram` keeps the experts of a
mixture-of-experts model in the machine's RAM, for a card that cannot hold them.
