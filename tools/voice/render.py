"""Render the Built-in voice clips (ADR 0015). Dev-only: run through `make voice`, never in CI.

usage: python -I render.py <lines.json> <out dir> <cache dir>
       python -I render.py --self-test        (text normaliser checks, no dependencies)

lines.json is the FIXED_LINES list from apps/web/src/audio/speech/fixed.ts (bundled and printed by
tools/voice/lines.ts). Piper sampling is random and some takes are misheard ("Go!" as "boho"), so
each line is rendered VOICE_TAKES times (default 8) with Piper en_GB-cori-high, cleaned per sentence
(breath tail cut, lead trimmed, 180 ms gaps, 70 Hz high-pass, -16 LUFS capped at -1.5 dBTP) and
encoded to MP3. A local Whisper model (faster-whisper, small.en) transcribes every encoded take; a
take passes only if its transcript equals the line after normalisation (case, punctuation, number
words). Of the passing takes the one closest to the median duration ships. No passing take: another
VOICE_RETRY_TAKES (default 16) are tried, then the build fails and names the line. Lines in
pins.json ship an owner-approved recording instead (encoded the same way; transcript still stored).
Models are downloaded from pinned revisions and checked against pinned sha256s. The clips are
committed, not rebuilt in CI. Every take and its transcript go to <cache>/takes.json.
"""
import hashlib, json, math, os, re, shutil, statistics, subprocess, sys, tempfile, urllib.request, wave

# --- text normalisation for the ASR check (mirrored in apps/web/src/audio/voice/manifest.test.ts) ---
ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
# Applied to EVERY line, both the expected text and the transcript (never per line): "to" == "two" and
# "break" == "brake" everywhere. Only exact homophones and spelling variants belong here.
SAME = {"too": "two", "to": "two", "break": "brake", "checkered": "chequered"}
TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split()


def number_words(n):
    return ONES[n] if n < 20 else TENS[n // 10] + ("" if n % 10 == 0 else " " + ONES[n % 10])


def norm(text):
    """Lower case, digits as words (0-99), no punctuation or apostrophes, single spaces. Spelling
    variants ("can not" = "cannot", "in to" = "into", US "checkered", "%" = "percent") and exact homophones (two/too/to, brake/break)
    count as equal: a transcript cannot tell them apart and neither can a listener. Nothing that
    sounds different is ever equated."""
    t = text.lower().replace("\u2019", "'").replace("%", " percent ")
    t = re.sub(r"\d+", lambda m: f" {number_words(int(m.group()))} " if int(m.group()) < 100 else m.group(), t)
    t = re.sub(r"[^a-z0-9 ]+", " ", t.replace("'", ""))
    t = " ".join(t.split())
    t = re.sub(r"\bcan not\b", "cannot", t)
    t = re.sub(r"\bin to\b", "into", t)
    return " ".join(SAME.get(w, w) for w in t.split())


def speak_text(text, words, lines=None):
    """The TTS input for a line: a whole-line input from pronounce.json "lines" if any, then the
    "words" overrides (whole words, any case) replaced by Piper phoneme input ([[...]], eSpeak IPA)
    or a respelling. Only Piper sees this; the manifest text, and so the app's match key, stays the
    original line."""
    text = (lines or {}).get(text, text)
    for w, sub in words.items():
        text = re.sub(rf"\b{re.escape(w)}\b", lambda _: sub, text, flags=re.IGNORECASE)
    return text


def self_test():
    assert norm("3") == norm("Three.") == "three"
    assert norm("57") == norm("Fifty-seven") == "fifty seven"
    assert norm("Go!") == norm("go") == "go"
    assert norm("Go, go!") == "go go"
    assert norm("Session stopped. That's it for now.") == norm("Session stopped, that\u2019s it for now") == "session stopped thats it for now"
    assert norm("Cannot pause now.") == norm("Can not pause now") == "cannot pause now"
    assert norm("Steer in to 50 percent.") == norm("steer into 50%") == "steer into fifty percent"
    assert norm("Input source lost.") != norm("Input source last.")
    assert norm("Go!") != norm("Boho")
    assert norm("2") == norm("Too.") == norm("to")  # homophones: the ear cannot tell them apart either
    assert norm("Brake input lost.") == norm("break input lost")
    assert norm("Chequered flag.") == norm("Checkered flag")
    assert norm("Hold the brake at 60%.") == norm("Hold the brake at sixty percent") == "hold the brake at sixty percent"
    assert norm("Chequered flag.") != norm("Checked flag")
    assert norm("Brake input lost.") != norm("Brake input last.")
    words = {"lost": "[[lˈɔːst]] "}
    assert speak_text("Input source lost.", words) == "Input source [[lˈɔːst]] ."
    assert speak_text("Brake input lost. Lost!", words) == "Brake input [[lˈɔːst]] . [[lˈɔːst]] !"
    assert speak_text("Lostock almost", words) == "Lostock almost"
    assert speak_text("Go!", words, {"Go!": "Go."}) == "Go." and speak_text("Go, go!", words, {"Go!": "Go."}) == "Go, go!"
    cache_self_test()
    print("self-test ok")


def cache_self_test():
    """Take cache: keyed by the ASR settings too; a cached transcript is reused only for the exact take
    bytes and ASR it was made with. Downloads are verified before they replace anything."""
    global transcribe
    k = lambda: os.path.basename(take_dir(td, "Go"))
    with tempfile.TemporaryDirectory() as td:
        before = k()
        saved = dict(ASR["decode"]); ASR["decode"]["beam_size"] += 1
        assert k() != before, "ASR decode settings must change the take cache key"
        ASR["decode"].clear(); ASR["decode"].update(saved)
        assert k() == before
        calls, real = [], transcribe
        transcribe = lambda asr, path: (calls.append(path), ("go", 0.9, 0.1))[1]
        try:
            d = take_dir(td, "Go")
            with open(os.path.join(d, "00.mp3"), "wb") as f:
                f.write(b"take-0")
            save_take(os.path.join(d, "00.mp3"), 400, None)
            calls.clear()
            assert load_takes(d, None)[0]["asr"]["text"] == "go" and calls == [], "an intact take reuses its transcript"
            with open(os.path.join(d, "00.mp3"), "ab") as f:
                f.write(b"!")
            load_takes(d, None)
            assert len(calls) == 1, "a take whose bytes changed is transcribed again"
            calls.clear()
            assert load_takes(d, None) and calls == [], "...and its new hash is stored"
        finally:
            transcribe = real
        src = os.path.join(td, "src"); os.makedirs(src)
        with open(os.path.join(src, "m.bin"), "wb") as f:
            f.write(b"tampered")
        dst = os.path.join(td, "dst"); os.makedirs(dst)
        with open(os.path.join(dst, "m.bin"), "wb") as f:
            f.write(b"good")
        good = sha256(os.path.join(dst, "m.bin"))
        try:
            fetch(f"file://{src}/", {"m.bin": hashlib.sha256(b"other").hexdigest()}, dst)
            raise AssertionError("a download with the wrong hash must fail")
        except SystemExit:
            pass
        assert sorted(os.listdir(dst)) == ["m.bin"] and sha256(os.path.join(dst, "m.bin")) == good, "a bad download never replaces the file"


MODEL_ID = "en_GB-cori-high"
REVISION = "58a8b9408e89ae616f72cdef2df05ebce43aa58d"  # rhasspy/piper-voices
BASE = f"https://huggingface.co/rhasspy/piper-voices/resolve/{REVISION}/en/en_GB/cori/high/"
FILES = {
    f"{MODEL_ID}.onnx": "470b4dd634c98f8a4850d7626ffc3dfc90774628eeef6605a6dd8f88f30a5903",
    f"{MODEL_ID}.onnx.json": "9e7fb5b5671612c22f3c81cbe46c1ae87b031a4632bcb509e499dad6f1e2adec",
}
SYNTH = {"length_scale": 1.0, "noise_scale": 0.667, "noise_w_scale": 0.8}
CLEAN = {"keep_ms": 30, "fade_out_ms": 20, "lead_ms": 5, "fade_in_ms": 3, "gap_ms": 180, "highpass_hz": 70, "lufs": -16.0, "true_peak_db": -1.5}
MP3 = {"bitrate_kbps": 64, "channels": 1}
ASR = {"engine": "faster-whisper 1.2.1 (MIT)", "repo": "Systran/faster-whisper-small.en", "revision": "d1d751a5f8271d482d14ca55d9e2deeebbae577f",
       "license": "MIT (faster-whisper and CTranslate2 code; Systran conversion card; OpenAI Whisper code and weights)",
       "sha256": {"model.bin": "62b2a45b05ee59acb4a5341b33ee35e041395d378d418a18acfe4c9e768ee37a", "config.json": "666a9605530ac1f61fa8177f3702b4dacec9966749e42610839fcc32661d5fae",
                  "tokenizer.json": "929c5252409436dce1b38a75d1abbcb5e132d170d8e324e4e04ed915fa2d22df", "vocabulary.txt": "ff77588746d3a2595d32ab5b69ffd7b95ce2441ac57533cb66fc3eb575a115cf"},
       "decode": {"language": "en", "beam_size": 5, "temperature": 0.0, "condition_on_previous_text": False, "vad_filter": False}}
TAKES = int(os.environ.get("VOICE_TAKES", "8"))
RETRY_TAKES = int(os.environ.get("VOICE_RETRY_TAKES", "16"))
COUNTDOWN_MAX_MS = 900
GO_LINES = {"go", "go go", "go now"}  # the Go call: more takes (onset is often heard as "though"/"bye")
GO_TAKES = int(os.environ.get("VOICE_GO_TAKES", "16"))
SHORT_WORDS = 2  # lines this short (countdown, Go) also need a confident "speech present" verdict
NO_SPEECH_MAX = 0.6  # Whisper's own default no-speech threshold; short clips read 0.2-0.5 when correct
FFMPEG = None  # set in main() (imageio-ffmpeg's pinned build)
np = None  # numpy, imported in main() so --self-test needs no dependencies
HERE = os.path.dirname(os.path.abspath(__file__))
FRAME = 0.01


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def fetch(base, files, cache):
    os.makedirs(cache, exist_ok=True)
    for name, want in files.items():
        p = os.path.join(cache, name)
        if not os.path.exists(p) or sha256(p) != want:
            part = p + ".part"
            urllib.request.urlretrieve(base + name, part)
            if sha256(part) != want:  # verify before it replaces anything
                os.remove(part)
                sys.exit(f"{name}: sha256 mismatch (want {want})")
            os.replace(part, p)
    return cache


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
        encode(hp, out, f"volume={g:.2f}dB")


def encode(wav, out, af="anull"):
    ff("-i", wav, "-af", af, "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact",
       "-c:a", "libmp3lame", "-b:a", f"{MP3['bitrate_kbps']}k", "-ac", "1", out)


def slug(text, used):
    base = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48] or "line"
    s, i = base, 2
    while s in used:
        s, i = f"{base}-{i}", i + 1
    used.add(s)
    return s


def transcribe(asr, path):
    """Transcribe the encoded clip exactly as it ships (decoded by the pinned ffmpeg, 16 kHz mono)."""
    pcm = subprocess.run([FFMPEG, "-v", "error", "-i", path, "-f", "f32le", "-ac", "1", "-ar", "16000", "-"], check=True, capture_output=True).stdout
    segs, _ = asr.transcribe(np.frombuffer(pcm, np.float32), without_timestamps=True, **ASR["decode"])
    segs = list(segs)
    text = " ".join(x.text.strip() for x in segs).strip()
    conf = math.exp(sum(x.avg_logprob for x in segs) / len(segs)) if segs else 0.0
    nsp = max((x.no_speech_prob for x in segs), default=1.0)
    return text, round(conf, 3), round(nsp, 3)


def asr_sig():
    """What a transcript depends on besides the audio: the ASR model, its revision and decode settings."""
    return hashlib.sha256(json.dumps([ASR["repo"], ASR["revision"], ASR["sha256"], ASR["decode"]], sort_keys=True).encode()).hexdigest()[:16]


def take_dir(cache, text):
    """Takes are kept per TTS input, render settings and ASR settings, so a re-run only renders what
    is missing and never reuses a transcript made by another ASR configuration."""
    key = hashlib.sha256(json.dumps([text, FILES, SYNTH, CLEAN, MP3, asr_sig()], sort_keys=True).encode()).hexdigest()[:20]
    d = os.path.join(cache, "takes", key)
    os.makedirs(d, exist_ok=True)
    return d


def save_take(path, dur_ms, asr):
    heard, conf, nsp = transcribe(asr, path)
    t = {"take": int(os.path.basename(path)[:-4]), "durationMs": dur_ms, "sha256": sha256(path), "asrSig": asr_sig(),
         "asr": {"text": heard, "confidence": conf, "noSpeech": nsp}}
    with open(path[:-4] + ".json", "w") as f:
        json.dump(t, f)
    return t | {"path": path}


def load_takes(d, asr):
    takes = []
    for n in range(10 ** 4):
        p = os.path.join(d, f"{n:02d}.mp3")
        if not os.path.exists(p):
            break
        t = json.load(open(p[:-4] + ".json"))
        # The transcript belongs to these exact bytes and this ASR; anything else is transcribed again.
        fresh = t.get("sha256") == sha256(p) and t.get("asrSig") == asr_sig()
        takes.append(t | {"path": p} if fresh else save_take(p, t["durationMs"], asr))
    return takes


def judge(text, heard, nsp, dur_ms):
    if norm(heard) != norm(text):
        return "misheard"
    if len(norm(text).split()) <= SHORT_WORDS and nsp >= NO_SPEECH_MAX:
        return "unsure"
    if text.isdigit() and dur_ms >= COUNTDOWN_MAX_MS:
        return "too long"
    return None


def wav_ms(path):
    with wave.open(path) as w:
        return round(1000 * w.getnframes() / w.getframerate())


def main():
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    global FFMPEG, np
    import imageio_ffmpeg
    import numpy as np
    from faster_whisper import WhisperModel
    from piper_tts import PiperVoice, SynthesisConfig
    FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
    self_test()
    lines, out, cache = json.load(open(sys.argv[1])), sys.argv[2], sys.argv[3]
    pron = json.load(open(os.path.join(HERE, "pronounce.json")))
    words, plines = pron["words"], pron["lines"]
    pins = {k: v for k, v in json.load(open(os.path.join(HERE, "pins.json"))).items() if not k.startswith("_")}
    voice = PiperVoice.load(os.path.join(fetch(BASE, FILES, os.path.join(cache, "model")), f"{MODEL_ID}.onnx"))
    asr_dir = fetch(f"https://huggingface.co/{ASR['repo']}/resolve/{ASR['revision']}/", ASR["sha256"], os.path.join(cache, "asr"))
    asr = WhisperModel(asr_dir, device="cpu", compute_type="int8")
    sr = voice.config.sample_rate
    cfg = SynthesisConfig(**SYNTH)
    gap = np.zeros(int(sr * CLEAN["gap_ms"] / 1000))
    stage = tempfile.mkdtemp(prefix="voice-", dir=cache)
    used, clips, log, failed = set(), [], [], []
    for text in lines:
        name = slug(text, used) + ".mp3"
        if text in pins:
            src = os.path.join(HERE, pins[text]["file"])
            if sha256(src) != pins[text]["sha256"]:
                sys.exit(f"{src}: sha256 mismatch")
            p = os.path.join(stage, name)
            if src.endswith(".mp3"):  # an already-encoded take: ship it byte for byte
                shutil.copyfile(src, p)
                dur = pins[text]["durationMs"]
            else:
                encode(src, p)
                dur = wav_ms(src)
            heard, conf, nsp = transcribe(asr, p)
            pick = {"take": None, "durationMs": dur, "asr": {"text": heard, "confidence": conf, "noSpeech": nsp}, "path": p}
            extra = {"pinned": True, "source": pins[text]["file"], "sourceSha256": pins[text]["sha256"], "takes": 0,
                     **({"note": pins[text]["note"]} if "note" in pins[text] else {})}
            log.append({"text": text, "pinned": True, "takes": [pick | {"verdict": judge(text, heard, nsp, pick["durationMs"])}]})
        else:
            tts = speak_text(text, words, plines)
            go = norm(text) in GO_LINES
            store = take_dir(cache, tts)
            takes = load_takes(store, asr)
            first = max(TAKES, GO_TAKES) if go else TAKES
            for target in (first, first + RETRY_TAKES):
                while len(takes) < target:
                    chunks = [clean(c.audio_float_array.astype(np.float64), sr) for c in voice.synthesize(tts, syn_config=cfg)]
                    x = np.concatenate(sum([[c, gap] for c in chunks], [])[:-1])
                    p = os.path.join(store, f"{len(takes):02d}.mp3")
                    finish(x, sr, p)
                    takes.append(save_take(p, round(1000 * len(x) / sr), asr))
                for t in takes:
                    t["verdict"] = judge(text, t["asr"]["text"], t["asr"]["noSpeech"], t["durationMs"])
                if any(t["verdict"] is None for t in takes):
                    break
            tried = len(takes)
            ok = [t for t in takes if t["verdict"] is None]
            log.append({"text": text, "takes": [{k: v for k, v in t.items() if k != "path"} for t in takes]})
            if not ok:
                failed.append((text, [t["asr"]["text"] for t in takes][:4]))
                print(f"FAIL {text!r}: no intelligible take in {tried}", flush=True)
                continue
            med = statistics.median(t["durationMs"] for t in ok)
            if norm(text) == "go":  # one short word: the most confident, clearly-speech take wins
                pick = max(ok, key=lambda t: (round(t["asr"]["confidence"] - t["asr"]["noSpeech"], 3), -abs(t["durationMs"] - med)))
            else:
                pick = min(ok, key=lambda t: (abs(t["durationMs"] - med), t["take"]))
            extra = {"takes": tried, "passed": len(ok), **({"tts": tts} if tts != text else {})}
        dest = os.path.join(stage, name)
        if pick["path"] != dest:
            shutil.copyfile(pick["path"], dest)
        clips.append({"text": text, "file": name, "durationMs": pick["durationMs"], "bytes": os.path.getsize(dest), "sha256": sha256(dest),
                      "take": pick["take"], **extra, "asr": pick["asr"]})
        print(f"{name} take {pick['take']} of {extra['takes']} heard {pick['asr']['text']!r} {pick['durationMs']} ms", flush=True)
    with open(os.path.join(cache, "takes.json"), "w") as f:
        json.dump(log, f, indent=1, ensure_ascii=False)
    if failed:
        sys.exit("no intelligible take for:\n" + "\n".join(f"  {t!r} (heard: {h})" for t, h in failed))
    os.makedirs(out, exist_ok=True)
    for f in os.listdir(out):
        if f.endswith(".mp3"):
            os.remove(os.path.join(out, f))
    for c in clips:
        shutil.move(os.path.join(stage, c["file"]), os.path.join(out, c["file"]))
    shutil.rmtree(stage)
    ver = ff("-version").stdout.splitlines()[0]
    manifest = {
        "voice": {"model": MODEL_ID, "source": "https://huggingface.co/rhasspy/piper-voices", "revision": REVISION,
                  "sha256": FILES, "license": "Public domain (LibriVox dataset; Piper model card)", "sampleRate": sr},
        "render": {"engine": "piper-tts 1.9.2 (piper1-gpl, GPL-3.0-or-later; build machine only)", "ffmpeg": ver,
                   "synth": SYNTH, "clean": CLEAN, "mp3": MP3},
        "pronounce": {"words": words, "lines": plines},
        "selection": {"asr": ASR, "takes": TAKES, "retryTakes": RETRY_TAKES, "pick": "passing take closest to the median duration; single-word Go: highest confidence minus no-speech probability",
                      "goTakes": GO_TAKES,
                      "countdownMaxMs": COUNTDOWN_MAX_MS, "shortLineNoSpeechMax": NO_SPEECH_MAX},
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
