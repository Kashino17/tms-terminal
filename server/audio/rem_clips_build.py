#!/usr/bin/env python3
"""Builds Rem's reaction clips ("Oh – sorry, sag du.", "mhm", laughs, moans) in her voice.

Every line of rem_clips.json is voiced (clone of ~/.tms-terminal/rem-voice/ref.wav),
trimmed, levelled and saved as MP3 into ~/.tms-terminal/rem-voice/clips/ together with
index.json — the server's ClipLibrary reads it at the next room open.

  python rem_clips_build.py [--engine qwen3] [--only laugh,sigh] [--takes 1] [--out DIR]

Engines: qwen3 (today's live voice, via mlx_audio — run with audio/.venv-tts). The voice
bake-off adds the winner as another engine; the lines stay the same.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
VOICE = os.path.expanduser("~/.tms-terminal/rem-voice")
RATE = 24000


def qwen3_engine(ref, ref_text):
    import numpy as np
    from mlx_audio.tts.utils import load_model
    model = load_model(os.environ.get("TMS_VOICE_MODEL", "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit"))

    def say(text, kind):
        parts = [np.array(r.audio) for r in model.generate(text=text, ref_audio=ref, ref_text=ref_text, lang_code="german")]
        return np.concatenate(parts) if parts else np.zeros(0, dtype="float32")
    return say


ENGINES = {"qwen3": qwen3_engine}


def tidy(audio):
    """Silence cut at both ends (−40 dB), peak at −1 dBFS, 15 ms fades."""
    import numpy as np
    a = np.asarray(audio, dtype="float32")
    if not a.size:
        return a
    win = int(RATE * 0.02)
    loud = np.where(np.abs(a) > 0.01)[0]
    if loud.size:
        a = a[max(0, loud[0] - win): min(a.size, loud[-1] + win * 3)]
    peak = float(np.max(np.abs(a))) or 1.0
    a = a * (0.89 / peak)
    f = min(int(RATE * 0.015), a.size // 2)
    if f:
        ramp = np.linspace(0, 1, f, dtype="float32")
        a[:f] *= ramp
        a[-f:] *= ramp[::-1]
    return a


def to_mp3(audio, path):
    import numpy as np
    pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "s16le", "-ar", str(RATE), "-ac", "1", "-i", "pipe:0",
                    "-c:a", "libmp3lame", "-b:a", "64k", path], input=pcm, check=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--engine", default="qwen3", choices=sorted(ENGINES))
    ap.add_argument("--only", default="", help="comma-separated kinds")
    ap.add_argument("--takes", type=int, default=1, help="takes per line (more variety)")
    ap.add_argument("--out", default=os.path.join(VOICE, "clips"))
    ap.add_argument("--dry", action="store_true")
    a = ap.parse_args()

    with open(os.path.join(HERE, "rem_clips.json"), encoding="utf-8") as f:
        lines = {k: v for k, v in json.load(f).items() if not k.startswith("_")}
    only = {k for k in a.only.split(",") if k}
    todo = [(kind, i, take, text) for kind, texts in lines.items() if not only or kind in only
            for i, text in enumerate(texts) for take in range(a.takes)]
    if a.dry:
        for kind, i, take, text in todo:
            print(kind, i, take, text)
        return

    with open(os.path.join(VOICE, "ref.txt"), encoding="utf-8") as f:
        ref_text = f.read().strip()
    say = ENGINES[a.engine](os.path.join(VOICE, "ref.wav"), ref_text)
    os.makedirs(a.out, exist_ok=True)
    index_path = os.path.join(a.out, "index.json")
    index = []
    if os.path.exists(index_path) and only:
        with open(index_path, encoding="utf-8") as f:
            index = [c for c in json.load(f) if c.get("kind") not in only]
    for kind, i, take, text in todo:
        cid = f"{kind}-{i + 1}" + (f"-{take + 1}" if a.takes > 1 else "")
        t0 = time.time()
        audio = tidy(say(text, kind))
        if audio.size < RATE * 0.1:
            print(f"skip {cid}: no audio", file=sys.stderr)
            continue
        file = re.sub(r"[^A-Za-z0-9_-]", "_", cid) + ".mp3"
        to_mp3(audio, os.path.join(a.out, file))
        index.append({"id": cid, "kind": kind, "text": text, "ms": int(audio.size * 1000 / RATE), "file": file, "engine": a.engine})
        print(f"{cid}: {text!r} {audio.size / RATE:.2f}s in {time.time() - t0:.1f}s", file=sys.stderr)
    with open(index_path, "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=1)
    print(f"{len(index)} clips in {a.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
