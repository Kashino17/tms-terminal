"""His voice for Rem: how much an utterance sounds like him (speaker embedding, local).

Field 05.12.: the phone hears the whole room — colleagues, TV, her own echo. Words
alone cannot tell who spoke; the voice can. WeSpeaker ResNet34 (VoxCeleb) through
sherpa-onnx gives a 256-number print of a voice; minus the mean of a cohort of
other voices (voiceid_cohort.npy, built from macOS voices) the cosine to his
profile separates: him ≥ 0.45 (median 0.73), her voice ≤ 0.40, strangers ≈ −0.15.

His profile starts from his dictation captures (his own deliberate speech) and
learns from utterances that clearly were his.

One JSON object per line on stdin:
  {"id": n, "op": "score", "pcm": "<base64 int16 LE, 16 kHz mono>"}  ->  {"id": n, "score": x | null}
  {"id": n, "op": "learn", "pcm": "..."}                             ->  {"id": n, "ok": true}
  {"id": n, "op": "info"}                                            ->  {"id": n, "count": k}
score is null while there is no profile yet (nothing to compare with).
"""
import base64
import glob
import json
import os
import sys
import wave

import numpy as np
import sherpa_onnx

RATE = 16000
HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser("~/.tms-terminal")
MODEL = os.path.join(HOME, "models", "wespeaker_en_voxceleb_resnet34_LM.onnx")
PROFILE = os.path.join(HOME, "voice-profile.npz")
CAPTURES = os.path.join(HOME, "dictation-captures")
# The profile follows his voice slowly: the newest ~300 prints weigh, older fade.
KEEP = 300.0
PIECE = 4 * RATE

extractor = sherpa_onnx.SpeakerEmbeddingExtractor(
    sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=MODEL, num_threads=2))
cohort = np.load(os.path.join(HERE, "voiceid_cohort.npy")).astype(np.float32)


def embed(x):
    """Cohort-normalised print of a voice, or None when the audio is too short."""
    s = extractor.create_stream()
    s.accept_waveform(RATE, x)
    s.input_finished()
    if not extractor.is_ready(s):
        return None
    e = np.asarray(extractor.compute(s), dtype=np.float32)
    e = e / (np.linalg.norm(e) + 1e-9) - cohort
    return e / (np.linalg.norm(e) + 1e-9)


def load_wav(p):
    with wave.open(p) as w:
        if w.getframerate() != RATE or w.getsampwidth() != 2:
            return None
        x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
        return x.reshape(-1, w.getnchannels()).mean(1) if w.getnchannels() > 1 else x


total = np.zeros(256, dtype=np.float32)
count = 0.0


def save():
    tmp = PROFILE + ".tmp.npz"
    np.savez(tmp, total=total, count=np.float32(count))
    os.replace(tmp, PROFILE)


def add(e):
    global total, count
    if count >= KEEP:
        total *= (KEEP - 1) / count
        count = KEEP - 1
    total += e
    count += 1


def start():
    global total, count
    if os.path.exists(PROFILE):
        d = np.load(PROFILE)
        total, count = d["total"].astype(np.float32), float(d["count"])
        return
    # First start: his dictation captures (not Rem's room captures — those hold whoever spoke).
    for p in sorted(glob.glob(os.path.join(CAPTURES, "*.wav"))):
        if os.path.basename(p).split("-")[1:2] == ["rem"]:
            continue
        x = load_wav(p)
        if x is None:
            continue
        for i in range(0, max(1, len(x) - RATE), PIECE):
            e = embed(x[i:i + PIECE])
            if e is not None:
                add(e)
    if count:
        save()


def pcm(req):
    return np.frombuffer(base64.b64decode(req.get("pcm", "")), dtype=np.int16).astype(np.float32) / 32768


def handle(req):
    op = req.get("op")
    if op == "info":
        return {"count": int(count)}
    x = pcm(req)
    e = embed(x)
    if op == "learn":
        if e is not None:
            add(e)
            save()
        return {"ok": True}
    if e is None or not count:
        return {"score": None}
    c = total / (np.linalg.norm(total) + 1e-9)
    return {"score": round(float(e @ c), 3)}


def main():
    start()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        try:
            res = handle(req)
        except Exception as ex:  # one bad request must not end the sidecar
            res = {"error": str(ex)}
        res["id"] = req.get("id")
        sys.stdout.write(json.dumps(res) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
