// The final hidden state of every prompt token, from stock llama.cpp (libllama +
// libmtmd): what the CaptchaKraken pointer heads read. One process serves many
// requests, one JSON line each way.
//
//   pointer_states MODEL.gguf MMPROJ.gguf [--lora ADAPTER.gguf] [--experts-in-ram] [--threads N] [--ctx N] [--batch N]
//                  [--device PCI | --cpu]
//   pointer_states --list-devices
//
// --device runs on the GPU at that PCI address (0000:01:00.0), the one key that
// nvidia-smi and Vulkan agree on; their indexes differ. Without it, every GPU is used.
// --experts-in-ram keeps a mixture-of-experts model's experts off the GPU, for a card that cannot hold them.
//
//   stdin:  {"parts": [{"ids": [...]}, {"media": [{"rgb": PATH, "w": W, "h": H, "video": false}]}, ...], "out": PATH}
//   stdout: {"ok": true, "n_embd": D, "ms": T, "chunks": [{"text": [ids]}, {"media": N, "grid": [W, H]}, ...]}
//           {"ok": false, "error": "..."}
//
// The text comes as token ids: decoded and tokenized again, a prompt can split differently from the one the model
// was trained on. A media part is one vision span: a picture, or the two frames of a video's temporal patch.
//
// {"write": [ids], "max": N, "stop": ID} goes on from the last prompt: the ids are appended and up to N tokens
// are written greedily. {"ok": true, "ids": [...], "alts": [[ID, GAP], ...]}: each token's runner-up, and how
// far behind it was in log probability.
//
// Each "rgb" file is raw RGB bytes, W*H*3, so no image codec sits between the
// caller's pixels and the vision encoder. Two adjacent video frames are one
// temporal patch, as Qwen merges them. OUT gets float32 [n_tokens, D] in prompt
// order; "chunks" is the token layout behind it, so the caller can check it
// against the processor the model was trained with.
#include "llama.h"
#include "mtmd.h"
#include "mtmd-helper.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <iterator>
#include <memory>
#include <string>
#include <vector>

using json = nlohmann::ordered_json;

struct bitmap_deleter { void operator()(mtmd_bitmap * b) const { mtmd_bitmap_free(b); } };
struct chunks_deleter { void operator()(mtmd_input_chunks * c) const { mtmd_input_chunks_free(c); } };
using bitmap_ptr = std::unique_ptr<mtmd_bitmap, bitmap_deleter>;
using chunks_ptr = std::unique_ptr<mtmd_input_chunks, chunks_deleter>;

static bitmap_ptr load_bitmap(const json & m) {
    const int w = m.at("w"), h = m.at("h");
    std::ifstream f(m.at("rgb").get<std::string>(), std::ios::binary);
    const std::vector<unsigned char> rgb((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
    if (rgb.size() != (size_t) w * h * 3) {
        throw std::runtime_error("media is " + std::to_string(rgb.size()) + " bytes, not " + std::to_string(w) + "x" +
                                 std::to_string(h) + "x3");
    }
    bitmap_ptr b(mtmd_bitmap_init(w, h, rgb.data()));
    if (m.value("video", false)) {
        mtmd_bitmap_set_mergeable(b.get(), true);
        mtmd_bitmap_set_is_video(b.get(), true);
    }
    return b;
}

static json media_chunk(const mtmd_input_chunk * chunk) {
    const mtmd_image_tokens * img = mtmd_input_chunk_get_tokens_image(chunk);
    const size_t n = mtmd_image_tokens_get_n_tokens(img);
    std::vector<mtmd_decoder_pos> pos(n);
    mtmd_helper_image_get_decoder_pos(img, 0, pos.data());
    uint32_t gx = 0, gy = 0;
    for (const auto & p : pos) {
        gx = std::max(gx, p.x + 1);
        gy = std::max(gy, p.y + 1);
    }
    return {{"media", n}, {"grid", {gx, gy}}};
}

// Text at its own position. llama.cpp's default is one past the last token's, but a picture takes up as many
// positions as its longer side, not one.
static void decode_text(llama_context * lctx, const llama_token * ids, int n, llama_pos & n_past, bool every_state) {
    llama_batch batch = llama_batch_init(n, 0, 1);
    batch.n_tokens = n;
    for (int i = 0; i < n; i++) {
        batch.token[i] = ids[i];
        batch.pos[i] = n_past + i;
        batch.n_seq_id[i] = 1;
        batch.seq_id[i][0] = 0;
        batch.logits[i] = every_state || i == n - 1;
    }
    const int failed = llama_decode(lctx, batch);
    llama_batch_free(batch);
    if (failed) throw std::runtime_error("decode failed");
    n_past += n;
}

static void keep_states(llama_context * lctx, int n_tok, int n_embd, std::vector<float> & states) {
    for (int i = 0; i < n_tok; i++) {
        const float * e = llama_get_embeddings_ith(lctx, i);
        if (!e) throw std::runtime_error("no state for token " + std::to_string(i));
        states.insert(states.end(), e, e + n_embd);
    }
}

static json solve(mtmd_context * mctx, llama_context * lctx, int n_embd, int n_batch, llama_pos & n_past, const json & req) {
    llama_memory_clear(llama_get_memory(lctx), true);
    std::vector<float> states;
    json layout = json::array();
    n_past = 0;
    for (const auto & part : req.at("parts")) {
        if (part.contains("ids")) {
            std::vector<llama_token> ids = part.at("ids");
            for (size_t at = 0; at < ids.size(); at += n_batch) {
                const int n = (int) std::min(ids.size() - at, (size_t) n_batch);
                decode_text(lctx, ids.data() + at, n, n_past, true);
                keep_states(lctx, n, n_embd, states);
            }
            layout.push_back({{"text", ids}});
            continue;
        }
        std::vector<bitmap_ptr> owned;
        std::vector<const mtmd_bitmap *> bitmaps;
        std::string markers;
        for (const auto & m : part.at("media")) {
            owned.push_back(load_bitmap(m));
            bitmaps.push_back(owned.back().get());
            markers += mtmd_default_marker();
        }
        const mtmd_input_text text = {markers.c_str(), markers.size(), /*add_special*/ false, /*parse_special*/ true};
        chunks_ptr chunks(mtmd_input_chunks_init());
        if (mtmd_tokenize(mctx, chunks.get(), &text, bitmaps.data(), bitmaps.size()) != 0) {
            throw std::runtime_error("cannot prepare the media of one part");
        }
        for (size_t c = 0; c < mtmd_input_chunks_size(chunks.get()); c++) {
            const mtmd_input_chunk * chunk = mtmd_input_chunks_get(chunks.get(), c);
            const int n_tok = (int) mtmd_input_chunk_get_n_tokens(chunk);
            // A chunk decoded in two batches would leave only the second batch's states readable.
            if (n_tok > n_batch) throw std::runtime_error("a chunk of " + std::to_string(n_tok) + " tokens exceeds --batch");
            if (mtmd_helper_eval_chunk_single(mctx, lctx, chunk, n_past, 0, n_batch, false, &n_past) != 0) {
                throw std::runtime_error("decode failed");
            }
            keep_states(lctx, n_tok, n_embd, states);
            if (mtmd_input_chunk_get_type(chunk) == MTMD_INPUT_CHUNK_TYPE_TEXT) {
                size_t n = 0;
                const llama_token * ids = mtmd_input_chunk_get_tokens_text(chunk, &n);
                layout.push_back({{"text", std::vector<llama_token>(ids, ids + n)}});
            } else {
                layout.push_back(media_chunk(chunk));
            }
        }
    }

    std::ofstream out(req.at("out").get<std::string>(), std::ios::binary);
    out.write((const char *) states.data(), states.size() * sizeof(float));
    if (!out) throw std::runtime_error("cannot write the states");
    return {{"ok", true}, {"n_embd", n_embd}, {"chunks", layout}};
}

static json write(llama_context * lctx, const llama_vocab * vocab, llama_pos n_past, const json & req) {
    std::vector<llama_token> feed = req.at("write");
    const llama_token stop = req.at("stop");
    const int n_vocab = llama_vocab_n_tokens(vocab);
    json ids = json::array(), alts = json::array();
    for (int left = req.at("max"); left > 0; left--) {
        decode_text(lctx, feed.data(), feed.size(), n_past, false);
        const float * logits = llama_get_logits_ith(lctx, -1);
        llama_token best = 0, second = 1;
        if (logits[second] > logits[best]) std::swap(best, second);
        for (llama_token t = 2; t < n_vocab; t++) {
            if (logits[t] > logits[best]) { second = best; best = t; }
            else if (logits[t] > logits[second]) second = t;
        }
        ids.push_back(best);
        alts.push_back({second, logits[best] - logits[second]});
        if (best == stop) break;
        feed = {best};
    }
    return {{"ok", true}, {"ids", ids}, {"alts", alts}};
}

static std::string lower(std::string s) {
    for (auto & c : s) c = (char) std::tolower((unsigned char) c);
    return s;
}

// The GPUs this machine's drivers expose, as one JSON line: what `fetch` checks before it installs.
static json gpu_devices() {
    json out = json::array();
    for (size_t i = 0; i < ggml_backend_dev_count(); i++) {
        ggml_backend_dev_t dev = ggml_backend_dev_get(i);
        ggml_backend_dev_props p;
        ggml_backend_dev_get_props(dev, &p);
        if (p.type != GGML_BACKEND_DEVICE_TYPE_GPU && p.type != GGML_BACKEND_DEVICE_TYPE_IGPU) continue;
        out.push_back({{"integrated", p.type == GGML_BACKEND_DEVICE_TYPE_IGPU},
                       {"name", p.description ? p.description : p.name}, {"pci", p.device_id ? p.device_id : ""},
                       {"total_mib", p.memory_total >> 20}, {"free_mib", p.memory_free >> 20}});
    }
    return out;
}

static ggml_backend_dev_t find_device(const std::string & pci) {
    for (size_t i = 0; i < ggml_backend_dev_count(); i++) {
        ggml_backend_dev_t dev = ggml_backend_dev_get(i);
        ggml_backend_dev_props p;
        ggml_backend_dev_get_props(dev, &p);
        if (p.device_id && lower(p.device_id) == lower(pci)) return dev;
    }
    return nullptr;
}

int main(int argc, char ** argv) {
    if (argc == 2 && std::string(argv[1]) == "--list-devices") {
        llama_backend_init();
        std::cout << json{{"gpus", gpu_devices()}}.dump() << std::endl;
        return 0;
    }
    if (argc < 3) {
        fprintf(stderr, "usage: %s MODEL.gguf MMPROJ.gguf [--lora ADAPTER.gguf] [--experts-in-ram] [--threads N] [--ctx N] "
                        "[--batch N] [--device PCI | --cpu]\n"
                        "       %s --list-devices\n", argv[0], argv[0]);
        return 2;
    }
    // The batch bounds one chunk (an image, a frame pair, a run of text), not the prompt.
    // It costs a vocabulary-wide logits row per token, which per-token states cannot skip.
    int n_threads = 4, n_ctx = 16384, n_batch = 1024;
    bool gpu = true, experts_in_ram = false;
    std::string pci, lora;
    for (int i = 3; i < argc; i++) {
        const std::string a = argv[i];
        if (a == "--threads" && i + 1 < argc) n_threads = std::stoi(argv[++i]);
        else if (a == "--ctx" && i + 1 < argc) n_ctx = std::stoi(argv[++i]);
        else if (a == "--batch" && i + 1 < argc) n_batch = std::stoi(argv[++i]);
        else if (a == "--device" && i + 1 < argc) pci = argv[++i];
        else if (a == "--lora" && i + 1 < argc) lora = argv[++i];
        else if (a == "--experts-in-ram") experts_in_ram = true;
        else if (a == "--cpu") gpu = false;
        else { fprintf(stderr, "unknown argument %s\n", a.c_str()); return 2; }
    }

    llama_backend_init();
    llama_model_params mp = llama_model_default_params();
    mp.n_gpu_layers = gpu ? 999 : 0;
    ggml_backend_dev_t devices[2] = {nullptr, nullptr};
    if (gpu && !pci.empty()) {
        devices[0] = find_device(pci);
        if (!devices[0]) {
            fprintf(stderr, "no GPU at PCI %s; these are: %s\n", pci.c_str(), gpu_devices().dump().c_str());
            return 1;
        }
        mp.devices = devices;
    }
    const llama_model_tensor_buft_override experts[2] = {{"\\.ffn_(up|down|gate|gate_up)_exps", ggml_backend_cpu_buffer_type()},
                                                         {nullptr, nullptr}};
    if (experts_in_ram) mp.tensor_buft_overrides = experts;
    llama_model * model = llama_model_load_from_file(argv[1], mp);
    if (!model) { fprintf(stderr, "failed to load %s\n", argv[1]); return 1; }
    llama_adapter_lora * adapter = lora.empty() ? nullptr : llama_adapter_lora_init(model, lora.c_str());
    if (!lora.empty() && !adapter) { fprintf(stderr, "failed to load %s\n", lora.c_str()); return 1; }

    llama_context_params cp = llama_context_default_params();
    cp.n_ctx = n_ctx;
    cp.n_batch = n_batch;
    cp.n_ubatch = n_batch;
    cp.n_threads = n_threads;
    cp.n_threads_batch = n_threads;
    cp.embeddings = true;
    cp.pooling_type = LLAMA_POOLING_TYPE_NONE;
    llama_context * lctx = llama_init_from_model(model, cp);
    if (!lctx) { fprintf(stderr, "failed to create a %d-token context\n", n_ctx); return 1; }
    float scale = 1.0f;
    if (adapter && llama_set_adapters_lora(lctx, &adapter, 1, &scale) != 0) { fprintf(stderr, "failed to apply the adapter\n"); return 1; }

    mtmd_context_params mcp = mtmd_context_params_default();
    mcp.use_gpu = gpu;
    mcp.device = devices[0];
    mcp.n_threads = n_threads;
    mcp.print_timings = false;
    mcp.media_marker = mtmd_default_marker();
    mtmd_context * mctx = mtmd_init_from_file(argv[2], model, mcp);
    if (!mctx) { fprintf(stderr, "failed to load %s\n", argv[2]); return 1; }

    const int n_embd = llama_model_n_embd(model);
    std::cout << json{{"ready", true}, {"n_embd", n_embd}}.dump() << std::endl;
    std::string line;
    llama_pos n_past = 0;  // where the last prompt ended, for "write"
    while (std::getline(std::cin, line)) {
        if (line.empty()) continue;
        const auto t0 = std::chrono::steady_clock::now();
        json reply;
        try {
            const json req = json::parse(line);
            reply = req.contains("write") ? write(lctx, llama_model_get_vocab(model), n_past, req) : solve(mctx, lctx, n_embd, n_batch, n_past, req);
        } catch (const std::exception & e) {
            reply = {{"ok", false}, {"error", e.what()}};
        }
        reply["ms"] = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
        std::cout << reply.dump() << std::endl;
    }
    mtmd_free(mctx);
    llama_free(lctx);
    llama_model_free(model);
    return 0;
}
