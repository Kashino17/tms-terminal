#!/usr/bin/env python3
"""Nimmt die Demo-Sätze in Rems Stimme auf (Qwen3-TTS-Klon einer entworfenen russischen Stimme).
Aufruf: …/.venv-tts/bin/python3 render.py a b c d   → <stimme>/<id>.mp3 + <stimme>/timing.json
lines.json: id → [[sprache, text], …]  (de/ru je Abschnitt, damit russische Wörter russisch klingen)"""
import json, os, re, subprocess, sys, pathlib
os.environ.setdefault("HF_HUB_OFFLINE", "1")
import numpy as np
from mlx_audio.tts.utils import load_model
here = pathlib.Path(__file__).parent
voices = here.parent / "voices"
lines = json.loads((here / "lines.json").read_text())
REF_RU = "Привет! Я Рем. Я буду рядом, пока ты работаешь, и помогу тебе выучить русский. Давай начнём!"
LANG = {"de": "german", "ru": "russian"}
model = load_model("mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit")
rate = 24000
for vid in sys.argv[1:]:
    out = here / vid; out.mkdir(exist_ok=True)
    ref = str(voices / f"{vid}_ref.wav")
    rt = voices / f"{vid}_ref.txt"; ref_text = rt.read_text() if rt.exists() else REF_RU
    timing = {}
    for lid, segs in lines.items():
        chunks, marks, t = [], [], 0.0
        for lang, text in segs:
            for s in [x for x in re.split(r'(?<=[.!?:])\s+', text) if x]:
                a = np.concatenate([np.array(r.audio) for r in model.generate(text=s, ref_audio=ref, ref_text=ref_text, lang_code=LANG[lang])])
                marks.append({"text": s, "start": round(t, 3), "end": round(t + len(a) / rate, 3)})
                chunks += [a, np.zeros(int(rate * 0.14))]
                t += len(a) / rate + 0.14
        pcm = (np.clip(np.concatenate(chunks), -1, 1) * 32767).astype("<i2").tobytes()
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "s16le", "-ar", str(rate), "-ac", "1", "-i", "-", "-b:a", "64k", str(out / f"{lid}.mp3")], input=pcm, check=True)
        timing[lid] = {"secs": round(t, 2), "sentences": marks}
    (out / "timing.json").write_text(json.dumps(timing, ensure_ascii=False, indent=1))
    print(vid, "fertig", flush=True)
