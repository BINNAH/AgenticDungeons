"""
Qwen3-TTS expressive text-to-speech on an NVIDIA GPU for AgenticDungeons,
accelerated with faster-qwen3-tts (CUDA Graphs + static KV cache).

Speaks the OpenAI audio API plus natural-language `instructions`, so the
server's openai-compatible TTS client talks to it unchanged:
    POST /v1/audio/speech   {"input": "...", "voice": "Ryan", "instructions": "hushed, ominous"} -> audio/wav
    GET  /v1/audio/voices   -> {"voices": [{"id", "name", "gender", "accent"}]}
    GET  /health            -> {"status": "ok", "service": "agentic-dungeons-qwen3-tts", ...}

Default model: Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice (locked speaker identities
with natural-language acting directions). Also supports VoiceDesign checkpoints
(e.g. Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign) via --model.

The AgenticDungeons server starts this itself when TTS_PROVIDER=qwen3-tts. To
run it by hand:
    uv run server.py --port 3502
"""

import argparse
import importlib.util
import io
import sys
import threading
import time
import warnings
from collections.abc import Iterator

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", line_buffering=True)  # type: ignore[attr-defined]
    except Exception:
        pass

warnings.filterwarnings("ignore")

import numpy as np
import soundfile as sf
import torch
import uvicorn
from fastapi import FastAPI
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel
from transformers.utils import logging as hf_logging

hf_logging.set_verbosity_error()
# Pre-import qwen_tts before --exit-with-stdin starts reading sys.stdin:
# qwen_tts imports `sox`, whose __init__ runs `os.popen('sox -h')`, which
# deadlocks on Windows if another thread is already blocked on a piped stdin.
import qwen_tts as _qwen_tts  # noqa: E402, F401
from faster_qwen3_tts import FasterQwen3TTS  # noqa: E402

DEFAULT_MODEL = "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"
SERVICE = "agentic-dungeons-qwen3-tts"

# Curated fantasy/tabletop personas for VoiceDesign mode. Each id maps to a
# stable voice description so NPCs keep a consistent vocal archetype while
# per-line stage directions steer emotion and delivery.
VOICE_DESIGN_PROFILES: list[dict[str, str]] = [
    {
        "id": "narrator_british",
        "name": "Narrator",
        "gender": "Male",
        "accent": "British",
        "description": "Warm, resonant British male storyteller in his 40s with a rich baritone voice and clear, engaging tabletop narration.",
    },
    {
        "id": "narrator_american",
        "name": "Storyteller",
        "gender": "Male",
        "accent": "American",
        "description": "Deep, steady American male narrator in his late 30s with a warm, grounded timbre and crisp diction.",
    },
    {
        "id": "narrator_female",
        "name": "Chronicler",
        "gender": "Female",
        "accent": "British",
        "description": "Expressive British female narrator in her 30s with a poised, atmospheric alto voice and clear storytelling cadence.",
    },
    {
        "id": "female_british_elder",
        "name": "Maren",
        "gender": "Female",
        "accent": "British",
        "description": "Weathered, steady elderly British female voice in her 60s with dry warmth and a firm, commanding cadence.",
    },
    {
        "id": "female_british_warm",
        "name": "Briar",
        "gender": "Female",
        "accent": "British",
        "description": "Warm, clear British female voice in her late 20s with an intelligent, lively tone.",
    },
    {
        "id": "female_british_noble",
        "name": "Rowan",
        "gender": "Female",
        "accent": "British",
        "description": "Refined, crisp British female voice in her 30s with an aristocratic, composed register.",
    },
    {
        "id": "female_american_bright",
        "name": "Lyra",
        "gender": "Female",
        "accent": "American",
        "description": "Bright, energetic young American female voice in her early 20s with a quick, spirited cadence.",
    },
    {
        "id": "female_american_gritty",
        "name": "Vex",
        "gender": "Female",
        "accent": "American",
        "description": "Slightly raspy, confident American female voice in her 30s with a sharp, streetwise edge.",
    },
    {
        "id": "female_mystic",
        "name": "Seraphina",
        "gender": "Female",
        "accent": "British",
        "description": "Soft, melodic British female voice with an airy, serene, slightly otherworldly quality.",
    },
    {
        "id": "male_british_gruff",
        "name": "Brin",
        "gender": "Male",
        "accent": "British",
        "description": "Deep, gravelly older British male voice in his 50s with a rough, sturdy, weathered rumble.",
    },
    {
        "id": "male_british_noble",
        "name": "Aldric",
        "gender": "Male",
        "accent": "British",
        "description": "Polished, resonant British male voice in his 40s with an authoritative, theatrical bearing.",
    },
    {
        "id": "male_british_sage",
        "name": "Oswin",
        "gender": "Male",
        "accent": "British",
        "description": "Gentle, slightly reedy elderly British male voice in his late 60s with a thoughtful, scholarly tone.",
    },
    {
        "id": "male_american_rogue",
        "name": "Kael",
        "gender": "Male",
        "accent": "American",
        "description": "Smooth, wry American male voice in his late 20s with a relaxed, charming baritone.",
    },
    {
        "id": "male_american_gruff",
        "name": "Garrick",
        "gender": "Male",
        "accent": "American",
        "description": "Low, gruff American male voice in his 40s with a blunt, battle-worn rasp.",
    },
    {
        "id": "male_american_young",
        "name": "Pip",
        "gender": "Male",
        "accent": "American",
        "description": "Light, earnest young American male voice in his early 20s with an eager, bright delivery.",
    },
    {
        "id": "creature_raspy",
        "name": "Skitter",
        "gender": "Male",
        "accent": "American",
        "description": "High-pitched, scratchy, pinched creature voice with a wiry, mischievous energy.",
    },
]

# Built-in speakers for CustomVoice checkpoints (when TTS_QWEN_MODEL points to a CustomVoice model).
CUSTOM_VOICE_PROFILES: list[dict[str, str]] = [
    {"id": "Ryan", "name": "Ryan", "gender": "Male", "accent": "American"},
    {"id": "Aiden", "name": "Aiden", "gender": "Male", "accent": "American"},
    {"id": "Vivian", "name": "Vivian", "gender": "Female", "accent": "Chinese"},
    {"id": "Serena", "name": "Serena", "gender": "Female", "accent": "Chinese"},
    {"id": "Uncle_Fu", "name": "Uncle Fu", "gender": "Male", "accent": "Chinese"},
    {"id": "Dylan", "name": "Dylan", "gender": "Male", "accent": "Chinese"},
    {"id": "Eric", "name": "Eric", "gender": "Male", "accent": "Chinese"},
    {"id": "Ono_Anna", "name": "Ono Anna", "gender": "Female", "accent": "Japanese"},
    {"id": "Sohee", "name": "Sohee", "gender": "Female", "accent": "Korean"},
]


def say(line: str) -> None:
    """Log a line to the launcher. Best effort: once the launcher is gone, stdout
    is a dead pipe and writing to it raises."""
    try:
        print(line)
    except Exception:
        pass


app = FastAPI(title="AgenticDungeons Qwen3-TTS (GPU)")
tts_model: FasterQwen3TTS | None = None
model_id: str = DEFAULT_MODEL
model_mode: str = "custom-voice"
device: str = "cpu"
gpu_name: str | None = None
active_voices: dict[str, dict[str, str]] = {}
lock = threading.Lock()  # one synthesis at a time on the GPU


def compose_voice_design_instruct(voice_description: str, instructions: str | None) -> str:
    extra = (instructions or "").strip()
    if not extra:
        return voice_description
    return f"{voice_description} Delivery and emotion: {extra}."


def synthesize(text: str, voice: str, instructions: str | None) -> tuple[bytes, float]:
    """WAV bytes and audio length in seconds."""
    assert tts_model is not None
    profile = active_voices[voice]
    with lock, torch.inference_mode():
        if model_mode == "voice-design":
            instruct = compose_voice_design_instruct(profile["description"], instructions)
            wavs, sr = tts_model.generate_voice_design(
                text=text,
                language="English",
                instruct=instruct,
            )
        else:
            extra = (instructions or "").strip() or None
            wavs, sr = tts_model.generate_custom_voice(
                text=text,
                language="English",
                speaker=voice,
                instruct=extra,
            )
    if not wavs or len(wavs[0]) == 0:
        raise ValueError("Nothing to say in that text.")
    samples = np.asarray(wavs[0], dtype=np.float32)
    buf = io.BytesIO()
    sf.write(buf, samples, int(sr), format="WAV", subtype="PCM_16")
    return buf.getvalue(), len(samples) / float(sr)


def float_to_pcm16(samples: np.ndarray) -> bytes:
    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    if arr.size == 0:
        return b""
    return (np.clip(arr, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def open_stream(
    text: str,
    voice: str,
    instructions: str | None,
    chunk_size: int,
    started: float,
) -> tuple[int, float, Iterator[bytes]]:
    """Start streaming PCM_16 audio chunks; waits only for the first chunk before returning."""
    assert tts_model is not None
    profile = active_voices[voice]
    frames = max(4, min(24, chunk_size))
    lock.acquire()
    try:
        if model_mode == "voice-design":
            instruct = compose_voice_design_instruct(profile["description"], instructions)
            gen = tts_model.generate_voice_design_streaming(
                text=text,
                language="English",
                instruct=instruct,
                chunk_size=frames,
            )
        else:
            extra = (instructions or "").strip() or None
            gen = tts_model.generate_custom_voice_streaming(
                text=text,
                language="English",
                speaker=voice,
                instruct=extra,
                chunk_size=frames,
            )

        first_pcm = b""
        sample_rate = 0
        first_samples = 0
        with torch.inference_mode():
            for audio_chunk, sr, _timing in gen:
                pcm = float_to_pcm16(audio_chunk)
                if pcm:
                    first_pcm = pcm
                    sample_rate = int(sr)
                    first_samples = len(pcm) // 2
                    break
        if not first_pcm:
            gen.close()
            raise ValueError("Nothing to say in that text.")
    except Exception:
        lock.release()
        raise

    first_audio_s = time.perf_counter() - started
    cue = f', "{instructions.strip()}"' if instructions and instructions.strip() else ""

    def body() -> Iterator[bytes]:
        total_samples = first_samples
        try:
            yield first_pcm
            with torch.inference_mode():
                for audio_chunk, _sr, _timing in gen:
                    pcm = float_to_pcm16(audio_chunk)
                    if pcm:
                        total_samples += len(pcm) // 2
                        yield pcm
        finally:
            try:
                gen.close()
            except Exception:
                pass
            lock.release()
            elapsed = time.perf_counter() - started
            seconds = total_samples / float(sample_rate) if sample_rate > 0 else 0.0
            rtf = elapsed / seconds if seconds > 0 else 0.0
            say(
                f"[qwen3-tts] {seconds:.1f}s of audio in {elapsed:.2f}s "
                f"(first audio {first_audio_s:.2f}s, RTF {rtf:.2f}, {voice}, {len(text)} chars{cue})"
            )

    return sample_rate, first_audio_s, body()


class SpeechRequest(BaseModel):
    input: str
    voice: str = "Ryan"
    instructions: str | None = None
    speed: float = 1.0
    model: str | None = None
    response_format: str | None = None  # "wav" (default) or "pcm" when stream=True
    stream: bool = False
    chunk_size: int = 8  # codec frames per streamed chunk (12.5 Hz -> 8 frames ~= 0.64s)


@app.post("/v1/audio/speech")
def speech(req: SpeechRequest):
    text = req.input.strip()
    if not text:
        return JSONResponse({"error": "input is empty."}, status_code=400)
    if req.voice not in active_voices:
        return JSONResponse(
            {"error": f"Unknown voice '{req.voice}'. GET /v1/audio/voices lists the voices."},
            status_code=400,
        )
    started = time.perf_counter()
    if req.stream:
        try:
            sr, first_audio_s, stream = open_stream(text, req.voice, req.instructions, req.chunk_size, started)
        except ValueError as err:
            return JSONResponse({"error": str(err)}, status_code=400)
        return StreamingResponse(
            stream,
            media_type="audio/pcm",
            headers={
                "X-Sample-Rate": str(sr),
                "X-Channels": "1",
                "X-Sample-Format": "s16le",
                "X-First-Audio-Time": f"{first_audio_s:.3f}",
                "Cache-Control": "no-store",
            },
        )
    try:
        wav, seconds = synthesize(text, req.voice, req.instructions)
    except ValueError as err:
        return JSONResponse({"error": str(err)}, status_code=400)
    elapsed = time.perf_counter() - started
    rtf = elapsed / seconds if seconds > 0 else 0.0
    cue = f', "{req.instructions.strip()}"' if req.instructions and req.instructions.strip() else ""
    say(f"[qwen3-tts] {seconds:.1f}s of audio in {elapsed:.2f}s (RTF {rtf:.2f}, {req.voice}, {len(text)} chars{cue})")
    return Response(wav, media_type="audio/wav", headers={"X-Generation-Time": f"{elapsed:.3f}"})


@app.get("/v1/audio/voices")
def voices():
    return {
        "voices": [
            {
                "id": v["id"],
                "name": v["name"],
                "gender": v["gender"],
                "accent": v["accent"],
                **({"description": v["description"]} if v.get("description") else {}),
            }
            for v in active_voices.values()
        ]
    }


@app.get("/health")
@app.get("/v1/health")
def health():
    return {
        "status": "ok",
        "service": SERVICE,
        "device": device,
        "gpu": gpu_name,
        "model": model_id,
        "mode": model_mode,
    }


def exit_when_stdin_closes() -> None:
    """The parent holds our stdin open; EOF means it's gone, so go too.
    Nothing here may raise before os._exit: the parent's stdout pipe is dead by now."""
    import os
    try:
        while sys.stdin.buffer.read(1024):
            pass
    except Exception:
        pass
    say("[qwen3-tts] parent process gone, exiting")
    os._exit(0)


def detect_mode(repo_id: str, requested: str) -> str:
    if requested in ("voice-design", "custom-voice"):
        return requested
    return "voice-design" if "voicedesign" in repo_id.lower() else "custom-voice"


def load_model(repo_id: str, target_device: str) -> FasterQwen3TTS:
    dtype = torch.bfloat16 if target_device == "cuda" else torch.float32
    dev = "cuda" if target_device == "cuda" else "cpu"
    attn = "sdpa"
    if target_device == "cuda" and importlib.util.find_spec("flash_attn") is not None:
        try:
            return FasterQwen3TTS.from_pretrained(
                repo_id,
                device=dev,
                dtype=dtype,
                attn_implementation="flash_attention_2",
                max_seq_len=1024,
            )
        except Exception as err:
            say(f"[qwen3-tts] flash_attention_2 unavailable ({err}); using PyTorch SDPA")
    return FasterQwen3TTS.from_pretrained(
        repo_id,
        device=dev,
        dtype=dtype,
        attn_implementation=attn,
        max_seq_len=1024,
    )


def main() -> None:
    global tts_model, model_id, model_mode, device, gpu_name, active_voices
    parser = argparse.ArgumentParser(description="Qwen3-TTS on the GPU for AgenticDungeons")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3502)
    parser.add_argument("--model", default=DEFAULT_MODEL, help="Hugging Face repo id (VoiceDesign or CustomVoice)")
    parser.add_argument("--mode", default="auto", choices=["auto", "voice-design", "custom-voice"])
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
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
    else:
        say("[qwen3-tts] no CUDA GPU found; running on the CPU (slow).")

    model_id = args.model
    model_mode = detect_mode(model_id, args.mode)
    profiles = VOICE_DESIGN_PROFILES if model_mode == "voice-design" else CUSTOM_VOICE_PROFILES
    active_voices = {p["id"]: p for p in profiles}

    started = time.perf_counter()
    say(f"[qwen3-tts] loading {model_id} ({model_mode}) on {gpu_name or device}...")
    tts_model = load_model(model_id, device)
    # Warm up CUDA kernels now, not on the first player message.
    first_voice = next(iter(active_voices))
    synthesize("The adventure begins.", first_voice, "warm, steady")
    say(f"[qwen3-tts] ready on {gpu_name or device} in {time.perf_counter() - started:.1f}s ({model_mode})")

    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
