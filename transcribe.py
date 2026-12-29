"""Speech to words, run as its own process so its memory is freed afterwards."""
import json, sys


def say(**kw):
    print(json.dumps(kw), flush=True)


wav, lang, model = sys.argv[1:4]
try:
    from faster_whisper import WhisperModel
except ImportError:
    say(error="Automatic captions aren't installed. Run install.sh again while online.")
    sys.exit(1)
try:
    m = WhisperModel(model, device="cpu", compute_type="int8", cpu_threads=4)
except Exception as e:
    print(e, file=sys.stderr)
    say(error="Couldn't load speech recognition. The first use needs an internet connection.")
    sys.exit(1)
segments, info = m.transcribe(wav, language=None if lang == "auto" else lang, word_timestamps=True, vad_filter=True)
for s in segments:
    say(words=[{"s": round(w.start, 3), "e": round(w.end, 3), "w": w.word.strip()} for w in (s.words or []) if w.word.strip()],
        progress=s.end / max(info.duration, 0.1))
