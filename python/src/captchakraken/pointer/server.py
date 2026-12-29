"""The /pointer HTTP endpoint: one board per request, generation 3's answer back.

    python -m captchakraken.pointer.server --model /models/pointer-0.8b --port 8001

POST /v1/pointer
    {"image": "<base64 PNG/JPEG>"}                    a still, as captured
    {"frames": ["<base64 JPEG>", ...], "fps": 5.0}    a video, `clipvideo`-cut
    {"avoid": [answer, ...]}                          optional: answers already refused on this
                                                      board; the likeliest other ones come back
-> {"actions": [{...}, {...}, {...}],                 the three likeliest distinct answers, best first
    "answer": {...},                                 the first action, kept for older callers
    "elements": [], "size": [W, H]}

`size` is the board in pixels as the model saw it. `elements` is always empty and
`marked` in a request is ignored: both are left from the element detector, which
the client no longer has, so older callers keep working. The client sends no
prompt: the server owns it.
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Dict

import numpy as np
from PIL import Image

from . import layout as L

PATH = "/v1/pointer"
#: Refused answers one request may name: more than a solve's loops ever perform on one board.
MAX_AVOID = 32


def _image(b64: str) -> Image.Image:
    return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")


def parse(body: Dict) -> Dict:
    """A request body -> PointerService.solve's arguments. Raises ValueError on a bad one."""
    if ("image" in body) == ("frames" in body):
        raise ValueError("send exactly one of image or frames")
    avoid = body.get("avoid") or []
    if not isinstance(avoid, list) or not all(isinstance(a, dict) for a in avoid):
        raise ValueError("avoid is a list of earlier answers")
    if len(avoid) > MAX_AVOID:
        raise ValueError(f"{len(avoid)} answers to avoid; at most {MAX_AVOID}")
    history = body.get("history") or []
    if "image" in body:
        if len(history) > L.MAX_HISTORY:
            raise ValueError(f"{len(history)} earlier screens; at most {L.MAX_HISTORY}")
        return {"image": _image(body["image"]), "avoid": avoid,
                "history": [_image(h) for h in history]}
    if history:
        raise ValueError("a video board carries no earlier screens")
    from .. import clipvideo as CV
    if abs(float(body.get("fps", CV.FPS)) - CV.FPS) > 1e-6:
        raise ValueError(f"frames must be cut at {CV.FPS} fps by clipvideo, got {body.get('fps')}")
    frames = [np.asarray(Image.open(io.BytesIO(base64.b64decode(f))).convert("RGB")) for f in body["frames"]]
    if len(frames) < 2:
        raise ValueError("a video needs at least two frames")
    return {"frames": frames, "avoid": avoid}


def reply(result: Dict) -> Dict:
    return {"actions": result.get("answers") or [result["answer"]],
            "answer": result["answer"], "size": list(result["size"]), "elements": []}


def make_handler(service):
    lock = threading.Lock()   # one engine; vLLM batches inside a call, not across threads

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def _send(self, code: int, obj: Dict) -> None:
            raw = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _authorized(self) -> bool:
            key = os.getenv("VLLM_API_KEY", "")
            return not key or self.headers.get("Authorization") == f"Bearer {key}"

        def do_GET(self):  # noqa: N802 — http.server's name
            path = self.path.rstrip("/")
            if path == "/health":
                return self._send(200, {})
            if not self._authorized():
                return self._send(401, {"error": "Unauthorized"})
            if path == "/v1/models":
                model = os.getenv("CAPTCHA_LORA_NAME", "captcha-pointer")
                return self._send(200, {"object": "list", "data": [
                    {"id": model, "object": "model", "created": 0, "owned_by": "captchakraken"},
                ]})
            return self._send(404, {"error": {"message": f"no route {self.path}"}})

        def do_POST(self):  # noqa: N802 — http.server's name
            if self.path.rstrip("/") != PATH:
                return self._send(404, {"error": {"message": f"no route {self.path}"}})
            if not self._authorized():
                return self._send(401, {"error": "Unauthorized"})
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
                args = parse(body)
            except (ValueError, KeyError, OSError) as e:
                return self._send(400, {"error": {"message": str(e), "type": "invalid_request"}})
            with lock:
                result = service.solve(**args)
            return self._send(200, reply(result))

        def log_message(self, fmt, *args):  # quiet: one line per request is the caller's to log
            pass

    return Handler


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, help="an exported pointer checkpoint")
    # Left from the element and letter detectors; a unit file that still passes them starts the same server.
    ap.add_argument("--detector", default=None, help=argparse.SUPPRESS)
    ap.add_argument("--letters", default=None, help=argparse.SUPPRESS)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8001)
    ap.add_argument("--engine", choices=("vllm", "llamacpp"), default="vllm",
                    help="llamacpp runs a GGUF build on any GPU with a Vulkan driver, for cards vLLM has no kernels for")
    ap.add_argument("--processor", default=None, help="llamacpp: the folder with the tokenizer and processor files")
    ap.add_argument("--pointer-states", default=None, help="llamacpp: the pointer_states binary")
    ap.add_argument("--quant", default="Q4_K_M", help="llamacpp: which GGUF in --model to load")
    ap.add_argument("--device", default="", help="llamacpp: the GPU's PCI address, as 0000:01:00.0")
    ap.add_argument("--base", default=None, help="llamacpp: the weights file a package in --model asks for")
    ap.add_argument("--part-in-ram", action="store_true", help="llamacpp: keep a part of a package off the GPU, for a card that cannot hold it")
    ap.add_argument("--gpu-memory-utilization", type=float, default=0.45)
    ap.add_argument("--max-cudagraph-capture-size", type=int, default=None,
                    help="largest batch vLLM compiles a graph for; each one holds GPU memory (small cards need this)")
    a = ap.parse_args()
    if a.base and a.engine != "llamacpp":
        ap.error("--base needs --engine llamacpp")
    if a.part_in_ram and not a.base:
        ap.error("--part-in-ram needs --base")
    if a.base:
        # A package brings the code that reads its own answers.
        sys.path.insert(0, a.model)
        from abyss_package import Service
        svc = Service(a.model, a.base, a.pointer_states, a.device, a.part_in_ram)
    elif a.engine == "llamacpp":
        from .llamacpp_engine import LlamaCppPointerService
        svc = LlamaCppPointerService(a.model, a.pointer_states, quant=a.quant, processor=a.processor, device=a.device)
    else:
        from .service import PointerService
        capture = a.max_cudagraph_capture_size
        svc = PointerService(a.model, gpu_memory_utilization=a.gpu_memory_utilization,
                             **({"compilation_config": {"max_cudagraph_capture_size": capture}} if capture else {}))
    ThreadingHTTPServer((a.host, a.port), make_handler(svc)).serve_forever()


if __name__ == "__main__":
    main()
