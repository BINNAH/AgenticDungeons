"""
Kokoro text-to-speech on the GPU for AgenticDungeons.

Speaks the OpenAI audio API, so the server's openai-compatible TTS client
talks to it unchanged:
    POST /v1/audio/speech   {"input": "...", "voice": "af_heart", "speed": 1.0}  -> audio/wav
    GET  /v1/audio/voices   -> {"voices": [{"id", "name", "gender", "accent"}]}
    GET  /health            -> {"status": "ok", "service": "agentic-dungeons-kokoro", "device": ...}

The AgenticDungeons server starts this itself when TTS_PROVIDER=kokoro-gpu. To run
it by hand:
    uv run server.py --port 3501
"""

import argparse
import io
import sys
import threading
import time
import warnings

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", line_buffering=True)  # type: ignore[attr-defined]
    except Exception:
        pass

warnings.filterwarnings("ignore")  # torch's weight_norm / LSTM dropout deprecations on every start

import numpy as np
import soundfile as sf
import torch
import uvicorn
from fastapi import FastAPI
from fastapi.responses import JSONResponse, Response
from loguru import logger
from pydantic import BaseModel

logger.remove()
logger.add(sys.stderr, level="WARNING")

from kokoro import KModel, KPipeline  # noqa: E402  (after the logger is quieted)

REPO = "hexgrad/Kokoro-82M"
SAMPLE_RATE = 24000
SERVICE = "agentic-dungeons-kokoro"

# The English voices, same ids as kokoro-js, so a campaign's saved voice works on either.
VOICES = [
    "af_heart", "af_alloy", "af_aoede", "af_bella", "af_jessica", "af_kore", "af_nicole",
    "af_nova", "af_river", "af_sarah", "af_sky",
    "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx",
    "am_puck", "am_santa",
    "bf_alice", "bf_emma", "bf_isabella", "bf_lily",
    "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
]

def say(line: str) -> None:
    """Log a line to the launcher. Best effort: once the launcher is gone, stdout
    is a dead pipe and writing to it raises."""
    try:
        print(line)
    except Exception:
        pass


app = FastAPI(title="AgenticDungeons Kokoro (GPU)")
pipelines: dict[str, KPipeline] = {}
device = "cpu"
gpu_name: str | None = None
lock = threading.Lock()  # one synthesis at a time on the GPU


def synthesize(text: str, voice: str, speed: float) -> tuple[bytes, float]:
    """WAV bytes and audio length in seconds."""
    pipeline = pipelines[voice[0]]  # 'a' = American English G2P, 'b' = British
    parts = []
    with lock:
        for result in pipeline(text, voice=voice, speed=speed):
            audio = result.audio
            if audio is not None:
                parts.append(audio.cpu().numpy() if hasattr(audio, "cpu") else np.asarray(audio))
    if not parts:
        raise ValueError("Nothing to say in that text.")
    samples = np.concatenate(parts)
    buf = io.BytesIO()
    sf.write(buf, samples, SAMPLE_RATE, format="WAV", subtype="PCM_16")
    return buf.getvalue(), len(samples) / SAMPLE_RATE


class SpeechRequest(BaseModel):
    input: str
    voice: str = "af_heart"
    speed: float = 1.0
    model: str | None = None
    response_format: str | None = None  # always WAV; the Content-Type says so


@app.post("/v1/audio/speech")
def speech(req: SpeechRequest):
    text = req.input.strip()
    if not text:
        return JSONResponse({"error": "input is empty."}, status_code=400)
    if req.voice not in VOICES:
        return JSONResponse(
            {"error": f"Unknown voice '{req.voice}'. GET /v1/audio/voices lists the voices."},
            status_code=400,
        )
    started = time.perf_counter()
    try:
        wav, seconds = synthesize(text, req.voice, max(0.5, min(2.0, req.speed)))
    except ValueError as err:
        return JSONResponse({"error": str(err)}, status_code=400)
    elapsed = time.perf_counter() - started
    say(f"[kokoro-gpu] {seconds:.1f}s of audio in {elapsed:.2f}s ({req.voice}, {len(text)} chars)")
    return Response(wav, media_type="audio/wav", headers={"X-Generation-Time": f"{elapsed:.3f}"})


@app.get("/v1/audio/voices")
def voices():
    return {
        "voices": [
            {
                "id": v,
                "name": v[3:].capitalize(),
                "gender": "Female" if v[1] == "f" else "Male",
                "accent": "British" if v[0] == "b" else "American",
            }
            for v in VOICES
        ]
    }


@app.get("/health")
@app.get("/v1/health")
def health():
    return {"status": "ok", "service": SERVICE, "device": device, "gpu": gpu_name}


def exit_when_stdin_closes() -> None:
    """The parent holds our stdin open; EOF means it's gone, so go too.
    Nothing here may raise before os._exit: the parent's stdout pipe is dead by now."""
    import os
    try:
        while sys.stdin.buffer.read(1024):
            pass
    except Exception:
        pass
    say("[kokoro-gpu] parent process gone, exiting")
    os._exit(0)


def main() -> None:
    global device, gpu_name
    parser = argparse.ArgumentParser(description="Kokoro TTS on the GPU for AgenticDungeons")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3501)
    parser.add_argument("--device", default="auto", help="auto, cuda, or cpu")
    parser.add_argument("--exit-with-stdin", action="store_true", help="exit when stdin closes (the launcher went away)")
    args = parser.parse_args()

    if args.exit_with_stdin:
        threading.Thread(target=exit_when_stdin_closes, daemon=True).start()

    device = args.device
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cuda":
        gpu_name = torch.cuda.get_device_name(0)
    else:
        print("[kokoro-gpu] no CUDA GPU found; running on the CPU (slow).")

    started = time.perf_counter()
    model = KModel(repo_id=REPO).to(device).eval()
    for lang in ("a", "b"):
        pipelines[lang] = KPipeline(lang_code=lang, repo_id=REPO, model=model)
    # The first call on a GPU compiles kernels; do it now, not on the first player message.
    synthesize("The adventure begins.", "af_heart", 1.0)
    print(f"[kokoro-gpu] ready on {gpu_name or device} in {time.perf_counter() - started:.1f}s")

    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
