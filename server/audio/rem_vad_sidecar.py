"""Silero VAD for Rem: speech probability per 32 ms frame (512 samples at 16 kHz).

One JSON object per line on stdin:
  {"id": n, "stream": "s", "pcm": "<base64 int16 LE, 16 kHz mono>"}  ->  {"id": n, "probs": [...]}
  {"op": "reset", "stream": "s"}                                     ->  (no answer)
Samples that do not fill a frame wait for the stream's next call. Each stream has
its own model (the model carries state from frame to frame; loading one takes 20 ms).
"""
import base64
import json
import sys

import numpy as np
import torch
from silero_vad import load_silero_vad

FRAME = 512
RATE = 16000
MAX_STREAMS = 8

torch.set_num_threads(1)
models = {}
rest = {}


def model_for(stream):
    m = models.get(stream)
    if m is None:
        if len(models) >= MAX_STREAMS:
            old = next(iter(models))
            models.pop(old, None)
            rest.pop(old, None)
        m = load_silero_vad()
        models[stream] = m
    return m


def handle(req):
    stream = str(req.get("stream", ""))
    if req.get("op") == "reset":
        models.pop(stream, None)
        rest.pop(stream, None)
        return None
    pcm = np.frombuffer(base64.b64decode(req["pcm"]), dtype="<i2").astype(np.float32) / 32768.0
    buf = np.concatenate([rest.get(stream, np.zeros(0, np.float32)), pcm])
    n = len(buf) // FRAME
    m = model_for(stream)
    with torch.no_grad():
        probs = [float(m(torch.from_numpy(buf[i * FRAME:(i + 1) * FRAME].copy()), RATE).item()) for i in range(n)]
    rest[stream] = buf[n * FRAME:]
    return {"id": req["id"], "probs": [round(p, 3) for p in probs]}


def main():
    while True:
        line = sys.stdin.readline()
        if not line:
            return
        try:
            req = json.loads(line)
        except ValueError:
            continue
        try:
            out = handle(req)
        except Exception as e:  # one bad request must not end the sidecar
            out = {"id": req.get("id"), "error": str(e)}
        if out is not None:
            sys.stdout.write(json.dumps(out) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
