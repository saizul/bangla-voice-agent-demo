#!/usr/bin/env python3
"""Tiny free Bangla text-to-speech fallback for browsers that have no Bangla voice (e.g. Chrome on Windows).

Open-source stack, no paid API:  sherpa-onnx (Apache-2.0) + the VITS Bangla voice "vits-coqui-bn-custom_female"
from the sherpa-onnx tts-models release. Runs on CPU in ~200 MB RAM.

GET /tts?lang=bn&text=...   ->  audio/wav     (only Bangla; English uses the browser voice)
Listens on 127.0.0.1 only; nginx proxies /voice-demo/tts to it.
Env: TTS_MODEL_DIR (default ./vits-coqui-bn-custom_female), TTS_PORT (8795), TTS_CACHE (./cache)
"""
import hashlib, io, os, threading, time, wave
from collections import defaultdict, deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

import numpy as np
import sherpa_onnx

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_DIR = os.environ.get("TTS_MODEL_DIR", os.path.join(HERE, "vits-coqui-bn-custom_female"))
PORT = int(os.environ.get("TTS_PORT", "8795"))
CACHE = os.environ.get("TTS_CACHE", os.path.join(HERE, "cache"))
MAX_CHARS, PER_IP_HOUR, CACHE_FILES = 400, 120, 400
os.makedirs(CACHE, exist_ok=True)

cfg = sherpa_onnx.OfflineTtsConfig(
    model=sherpa_onnx.OfflineTtsModelConfig(
        vits=sherpa_onnx.OfflineTtsVitsModelConfig(
            model=os.path.join(MODEL_DIR, "model.onnx"), tokens=os.path.join(MODEL_DIR, "tokens.txt")),
        num_threads=3, provider="cpu"),
    max_num_sentences=2)
TTS = sherpa_onnx.OfflineTts(cfg)
LOCK = threading.Lock()
HITS = defaultdict(deque)


def to_wav(samples, rate):
    pcm = (np.clip(np.asarray(samples), -1, 1) * 32767).astype("<i2").tobytes()
    b = io.BytesIO()
    with wave.open(b, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate); w.writeframes(pcm)
    return b.getvalue()


def synth(text):
    key = hashlib.sha1(text.encode()).hexdigest()
    path = os.path.join(CACHE, key + ".wav")
    if os.path.exists(path):
        return open(path, "rb").read()
    with LOCK:
        audio = TTS.generate(text, sid=0, speed=1.0)
    data = to_wav(audio.samples, audio.sample_rate)
    with open(path, "wb") as f:
        f.write(data)
    files = sorted((os.path.join(CACHE, x) for x in os.listdir(CACHE)), key=os.path.getmtime)
    for old in files[:-CACHE_FILES]:
        try: os.remove(old)
        except OSError: pass
    return data


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def _send(self, code, body=b"", ctype="text/plain; charset=utf-8"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=86400" if code == 200 else "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path.rstrip("/") not in ("/tts", "/voice-demo/tts"):
            return self._send(404, b"not found")
        q = parse_qs(u.query)
        text = (q.get("text") or [""])[0].strip()[:MAX_CHARS]
        if (q.get("lang") or ["bn"])[0] != "bn" or not text:
            return self._send(400, b"Bangla text only")
        ip = self.headers.get("X-Real-IP") or self.client_address[0]
        dq, now = HITS[ip], time.time()
        while dq and now - dq[0] > 3600: dq.popleft()
        if len(dq) >= PER_IP_HOUR:
            return self._send(429, b"rate limited")
        dq.append(now)
        try:
            self._send(200, synth(text), "audio/wav")
        except Exception as e:  # never crash the server on odd input
            self._send(500, str(e)[:200].encode())


if __name__ == "__main__":
    print("Bangla TTS on 127.0.0.1:%d" % PORT, flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
