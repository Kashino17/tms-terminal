#!/usr/bin/env python3
"""Entwirft Kandidaten für Rems neue Stimme (Qwen3-TTS VoiceDesign) und lässt sie per Klon
(Base-Modell, gleiche Referenz) Deutsch + Russisch sprechen. → <id>_ref.wav, <id>_de.mp3, <id>_ru.mp3"""
import os, subprocess, pathlib, json, sys
os.environ.setdefault("HF_HUB_OFFLINE", "1")
import numpy as np
from mlx_audio.tts.utils import load_model
here = pathlib.Path(__file__).parent
CANDS = json.loads((here / "candidates.json").read_text())
only = set(sys.argv[1:])
REF_RU = "Привет! Я Рем. Я буду рядом, пока ты работаешь, и помогу тебе выучить русский. Давай начнём!"
DE = ["Na, da bist du ja endlich. Ich hab schon auf dich gewartet.", "Fünf Terminals laufen, eins wartet auf dich, und ich auch ein bisschen."]
RU = ["Привет! Это значит Hallo.", "Скажи за мной: привет!"]
def pcm(a): return (np.clip(a, -1, 1) * 32767).astype("<i2").tobytes()
def save(a, path, rate=24000):
    fmt = ["-b:a", "64k"] if str(path).endswith(".mp3") else []
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "s16le", "-ar", str(rate), "-ac", "1", "-i", "-", *fmt, str(path)], input=pcm(a), check=True)
def gen(model, text, **kw): return np.concatenate([np.array(r.audio) for r in model.generate(text=text, **kw)])
design = load_model("mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-bf16")
for c in CANDS:
    if only and c["id"] not in only: continue
    ref_text = c.get("ref", REF_RU)
    (here / f"{c['id']}_ref.txt").write_text(ref_text)
    if "from" in c:  # same recording, pitched up: keeps the breathing/texture of the source voice
        r = 2 ** (c["semitones"] / 12)
        for out, fmt in ((f"{c['id']}_ref.wav", []), (f"{c['id']}_design.mp3", ["-b:a", "64k"])):
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(here / f"{c['from']}_ref.wav"), "-af", f"asetrate={24000 * r:.0f},aresample=24000,atempo={1 / r:.5f}", *fmt, str(here / out)], check=True)
        print(c["id"], "shift", c["semitones"], flush=True); continue
    a = gen(design, ref_text, instruct=c["instruct"], lang_code="russian")
    save(a, here / f"{c['id']}_ref.wav"); save(a, here / f"{c['id']}_design.mp3")
    print(c["id"], "design", round(len(a) / 24000, 1), "s", flush=True)
del design
clone = load_model("mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit")
gap = np.zeros(int(24000 * .25))
for c in CANDS:
    if only and c["id"] not in only: continue
    ref = str(here / f"{c['id']}_ref.wav"); ref_text = c.get("ref", REF_RU)
    for lang, lines, code in (("de", DE, "german"), ("ru", RU, "russian")):
        parts = []
        for s in lines: parts += [gen(clone, s, ref_audio=ref, ref_text=ref_text, lang_code=code), gap]
        save(np.concatenate(parts), here / f"{c['id']}_{lang}.mp3")
    print(c["id"], "clone ok", flush=True)
