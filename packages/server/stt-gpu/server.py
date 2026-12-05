"""OpenAI-style Whisper endpoint. Uploaded recordings are not retained."""
import argparse
import io
import os
import sys
import threading

SERVICE = "agentic-dungeons-whisper"
MAX_BYTES = 16 * 1024 * 1024


def exit_when_stdin_closes():
    try:
        while sys.stdin.buffer.read(1024):
            pass
    except Exception:
        pass
    os._exit(0)


def main():
    parser = argparse.ArgumentParser(description="Local Whisper speech recognition")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3504)
    parser.add_argument("--model", default="distil-large-v3")
    parser.add_argument("--device", default="cuda", choices=["cuda", "cpu"])
    parser.add_argument("--exit-with-stdin", action="store_true")
    args = parser.parse_args()
    # Watch the parent even during imports/model downloads.
    if args.exit_with_stdin:
        threading.Thread(target=exit_when_stdin_closes, daemon=True).start()

    import uvicorn
    from fastapi import FastAPI, File, Form, HTTPException, UploadFile
    from faster_whisper import WhisperModel

    model = WhisperModel(args.model, device=args.device,
                         compute_type="float16" if args.device == "cuda" else "int8")
    lock = threading.Lock()
    app = FastAPI()

    @app.get("/health")
    def health():
        return {"service": SERVICE, "model": args.model, "device": args.device}

    @app.post("/v1/audio/transcriptions")
    def transcribe(file: UploadFile = File(...), prompt: str = Form("")):
        try:
            audio = file.file.read(MAX_BYTES + 1)
            if not audio or len(audio) > MAX_BYTES:
                raise HTTPException(413, "Record a shorter message (maximum 16 MiB).")
            with lock:
                segments, _ = model.transcribe(
                    io.BytesIO(audio), initial_prompt=prompt[:900],
                    language="en" if args.model.endswith(".en") or args.model == "distil-large-v3" else None,
                    vad_filter=True, condition_on_previous_text=False, beam_size=5,
                )
                return {"text": " ".join(segment.text.strip() for segment in segments).strip()}
        except HTTPException:
            raise
        except Exception as error:
            print(f"[whisper-gpu] transcription failed: {error}", file=sys.stderr)
            raise HTTPException(422, "Could not transcribe audio. Check recording and CUDA configuration.") from error
        finally:
            file.file.close()

    print(f"[whisper-gpu] ready: {args.model} on {args.device}", flush=True)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
