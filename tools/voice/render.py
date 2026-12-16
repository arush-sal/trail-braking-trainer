"""Render the Built-in voice clips (ADR 0015). Dev-only: run through `make voice`, never in CI.

usage: python -I render.py <lines.json> <out dir> <cache dir>

lines.json is the FIXED_LINES list from apps/web/src/audio/speech/fixed.ts (bundled and printed by
tools/voice/lines.ts). Each line is synthesised with Piper en_GB-cori-high, cleaned per sentence
(breath tail cut, lead trimmed, 180 ms gaps, 70 Hz high-pass, -16 LUFS capped at -1.5 dBTP) and
encoded to MP3. The model is downloaded from a pinned revision and checked against a pinned sha256.
Piper's sampling is random, so renders differ run to run: the clips are committed, not rebuilt in CI.
"""
import hashlib, json, os, re, subprocess, sys, tempfile, urllib.request, wave

import imageio_ffmpeg
import numpy as np
from piper import PiperVoice, SynthesisConfig

MODEL_ID = "en_GB-cori-high"
REVISION = "58a8b9408e89ae616f72cdef2df05ebce43aa58d"  # rhasspy/piper-voices
BASE = f"https://huggingface.co/rhasspy/piper-voices/resolve/{REVISION}/en/en_GB/cori/high/"
FILES = {
    f"{MODEL_ID}.onnx": "470b4dd634c98f8a4850d7626ffc3dfc90774628eeef6605a6dd8f88f30a5903",
    f"{MODEL_ID}.onnx.json": "9e7fb5b5671612c22f3c81cbe46c1ae87b031a4632bcb509e499dad6f1e2adec",
}
SYNTH = {"length_scale": 1.0, "noise_scale": 0.667, "noise_w_scale": 0.8}
CLEAN = {"keep_ms": 30, "fade_out_ms": 20, "lead_ms": 5, "fade_in_ms": 3, "gap_ms": 180, "highpass_hz": 70, "lufs": -16.0, "true_peak_db": -1.5}
MP3 = {"bitrate_kbps": 48, "channels": 1}
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
FRAME = 0.01


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def fetch_model(cache):
    os.makedirs(cache, exist_ok=True)
    for name, want in FILES.items():
        p = os.path.join(cache, name)
        if not os.path.exists(p) or sha256(p) != want:
            urllib.request.urlretrieve(BASE + name, p + ".part")
            os.replace(p + ".part", p)
        if sha256(p) != want:
            os.remove(p)
            sys.exit(f"{name}: sha256 mismatch (want {want})")
    return os.path.join(cache, f"{MODEL_ID}.onnx")


def frames(x, sr):
    n = int(sr * FRAME)
    fr = x[: len(x) // n * n].reshape(-1, n)
    return n, fr, 20 * np.log10(np.sqrt((fr ** 2).mean(1)) + 1e-9)


def voicing(a, sr):
    a = a - a.mean()
    c = np.correlate(a, a, "full")[len(a) - 1:]
    return 0.0 if c[0] <= 1e-12 else float(c[int(sr / 400): int(sr / 70)].max() / c[0])


def clean(x, sr):
    """Cut the exhaled tail: keep 30 ms after the last loud (> -20 dB re peak) or voiced (> 0.5,
    > -32 dB) frame with a 20 ms fade-out; start 5 ms before onset (> -40 dB) with a 3 ms fade-in."""
    n, fr, db = frames(x, sr)
    rel = db - db.max()
    v = np.array([voicing(np.concatenate([a, b]), sr) for a, b in zip(fr, np.vstack([fr[1:], fr[-1:]]))])
    ok = np.nonzero((rel > -20) | ((v > 0.5) & (rel > -32)))[0]
    end = ok[-1] + 1 if len(ok) else len(db)
    on = np.nonzero(rel > -40)[0]
    s = max(0, (on[0] if len(on) else 0) * n - int(sr * CLEAN["lead_ms"] / 1000))
    e = min(len(x), end * n + int(sr * CLEAN["keep_ms"] / 1000))
    y = x[s:e].copy()
    f = min(len(y), int(sr * CLEAN["fade_out_ms"] / 1000))
    if f:
        y[-f:] *= np.cos(np.linspace(0, np.pi / 2, f)) ** 2
    fi = min(len(y), int(sr * CLEAN["fade_in_ms"] / 1000))
    y[:fi] *= np.linspace(0, 1, fi)
    return y


def ff(*a):
    return subprocess.run([FFMPEG, "-hide_banner", "-nostats", "-y", *a], check=True, capture_output=True, text=True)


def write_wav(p, x, sr):
    with wave.open(p, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes())


def finish(x, sr, out):
    """High-pass, then one static gain to -16 LUFS (measured on a silence-padded copy: EBU R128
    gating needs >= 400 ms), capped so the true peak stays <= -1.5 dBTP; then MP3 with a LAME tag
    (browsers use it to drop the encoder delay, so the clip starts on time)."""
    with tempfile.TemporaryDirectory() as td:
        a, hp = f"{td}/a.wav", f"{td}/hp.wav"
        write_wav(a, x, sr)
        ff("-i", a, "-af", f"highpass=f={CLEAN['highpass_hz']}", hp)
        r = ff("-i", hp, "-af", f"adelay=500,apad=pad_dur=0.5,loudnorm=I={CLEAN['lufs']}:TP={CLEAN['true_peak_db']}:print_format=json", "-f", "null", "-")
        js = json.loads(r.stderr[r.stderr.rindex("{"): r.stderr.rindex("}") + 1])
        g = min(CLEAN["lufs"] - float(js["input_i"]), CLEAN["true_peak_db"] - float(js["input_tp"]))
        ff("-i", hp, "-af", f"volume={g:.2f}dB", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact",
           "-c:a", "libmp3lame", "-b:a", f"{MP3['bitrate_kbps']}k", "-ac", "1", out)


def slug(text, used):
    base = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48] or "line"
    s, i = base, 2
    while s in used:
        s, i = f"{base}-{i}", i + 1
    used.add(s)
    return s


def main():
    lines, out, cache = json.load(open(sys.argv[1])), sys.argv[2], sys.argv[3]
    model = fetch_model(cache)
    voice = PiperVoice.load(model)
    sr = voice.config.sample_rate
    cfg = SynthesisConfig(**SYNTH)
    os.makedirs(out, exist_ok=True)
    for f in os.listdir(out):
        if f.endswith(".mp3"):
            os.remove(os.path.join(out, f))
    used, clips = set(), []
    for text in lines:
        chunks = [clean(c.audio_float_array.astype(np.float64), sr) for c in voice.synthesize(text, syn_config=cfg)]
        gap = np.zeros(int(sr * CLEAN["gap_ms"] / 1000))
        x = np.concatenate(sum([[c, gap] for c in chunks], [])[:-1])
        name = slug(text, used) + ".mp3"
        p = os.path.join(out, name)
        finish(x, sr, p)
        clips.append({"text": text, "file": name, "durationMs": round(1000 * len(x) / sr), "bytes": os.path.getsize(p), "sha256": sha256(p)})
        print(f"{name} {clips[-1]['durationMs']} ms {clips[-1]['bytes']} B", flush=True)
    ver = ff("-version").stdout.splitlines()[0]
    manifest = {
        "voice": {"model": MODEL_ID, "source": "https://huggingface.co/rhasspy/piper-voices", "revision": REVISION,
                  "sha256": FILES, "license": "Public domain (LibriVox dataset; Piper model card)", "sampleRate": sr},
        "render": {"engine": "piper-tts 1.9.2 (piper1-gpl, GPL-3.0-or-later; build machine only)", "ffmpeg": ver,
                   "synth": SYNTH, "clean": CLEAN, "mp3": MP3},
        "clips": clips,
    }
    with open(os.path.join(out, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=1, ensure_ascii=False)
        f.write("\n")
    write_index(out, clips)


def write_index(out, clips):
    """The runtime part of the manifest (text -> file), so the JS bundle does not carry hashes."""
    with open(os.path.join(out, "index.json"), "w") as f:
        json.dump({c["text"]: c["file"] for c in clips}, f, indent=0, ensure_ascii=False)
        f.write("\n")


if __name__ == "__main__":
    main()
