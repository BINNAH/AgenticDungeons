"""
Local GPU image generation (and multi-reference editing) for AgenticDungeons
via Hugging Face diffusers + SDNQ quantization.

Endpoints:
    POST /generate   {"prompt", "width", "height", "seed"?, "images"?: [base64...], ...} -> image/png
    POST /free       -> {"ok": true} (offload model from VRAM between batches)
    GET  /health     -> {"status": "ok", "service": "agentic-dungeons-image-gpu", ...}

Presets (--model):
    z-image-turbo       Disty0/Z-Image-Turbo-SDNQ-uint4-svd-r32  (default; Apache 2.0, ungated, ~6 GB VRAM)
    z-image-turbo-int8  Disty0/Z-Image-Turbo-SDNQ-int8           (Apache 2.0, ungated, ~10 GB VRAM)
    flux2-klein-4b      Disty0/FLUX.2-klein-4B-SDNQ-4bit-dynamic (Apache 2.0, native multi-ref editing, ~5 GB VRAM)
    flux2-klein-9b      Disty0/FLUX.2-klein-9B-SDNQ-4bit-dynamic-svd-r32 (native multi-ref editing, ~11 GB VRAM)
    <owner/repo>        Any diffusers Hugging Face repo id (quantized on the fly unless --quant none)

The AgenticDungeons server starts this itself when IMAGE_PROVIDER=local-gpu. To
run it by hand:
    uv run server.py --port 3503
"""

import argparse
import base64
import gc
import inspect
import io
import json
import os
import queue
import sys
import threading
import time
import warnings
from collections.abc import Callable, Iterator
from typing import Any

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", line_buffering=True)  # type: ignore[attr-defined]
    except Exception:
        pass

warnings.filterwarnings("ignore")

import diffusers
import torch
import uvicorn
from fastapi import FastAPI
from fastapi.responses import JSONResponse, Response, StreamingResponse
from huggingface_hub import snapshot_download
from PIL import Image
from pydantic import BaseModel
from tqdm.auto import tqdm as _BaseTqdm

# Importing sdnq registers SDNQConfig with diffusers and transformers so pre-quantized
# SDNQ checkpoints load seamlessly via from_pretrained.
try:
    import sdnq  # noqa: F401
    from sdnq import SDNQConfig
    from sdnq.common import use_torch_compile as sdnq_triton_available
    from sdnq.loader import apply_sdnq_options_to_model
except Exception:
    SDNQConfig = None  # type: ignore[assignment,misc]
    sdnq_triton_available = False
    apply_sdnq_options_to_model = None  # type: ignore[assignment]

SERVICE = "agentic-dungeons-image-gpu"
DEFAULT_MODEL = "z-image-turbo"

MODEL_PRESETS: dict[str, dict[str, Any]] = {
    "z-image-turbo": {
        "repo": "Disty0/Z-Image-Turbo-SDNQ-uint4-svd-r32",
        "family": "z-image",
        "steps": 8,
        "guidance_scale": 0.0,
        "supports_edit": False,
        "supports_img2img": True,
        "min_resident_gb": 8.0,
        "prequantized": True,
    },
    "z-image-turbo-int8": {
        "repo": "Disty0/Z-Image-Turbo-SDNQ-int8",
        "family": "z-image",
        "steps": 8,
        "guidance_scale": 0.0,
        "supports_edit": False,
        "supports_img2img": True,
        "min_resident_gb": 12.0,
        "prequantized": True,
    },
    "flux2-klein-4b": {
        "repo": "Disty0/FLUX.2-klein-4B-SDNQ-4bit-dynamic",
        "family": "flux2-klein",
        "steps": 4,
        "guidance_scale": 1.0,
        "supports_edit": True,
        "supports_img2img": True,
        "min_resident_gb": 7.5,
        "prequantized": True,
    },
    "flux2-klein-9b": {
        "repo": "Disty0/FLUX.2-klein-9B-SDNQ-4bit-dynamic-svd-r32",
        "family": "flux2-klein",
        "steps": 4,
        "guidance_scale": 1.0,
        "supports_edit": True,
        "supports_img2img": True,
        "min_resident_gb": 14.0,
        "prequantized": True,
    },
}


def say(line: str) -> None:
    """Log a line to the launcher. Best effort: once the launcher is gone, stdout
    is a dead pipe and writing to it raises."""
    try:
        print(line)
    except Exception:
        pass


def resolve_spec(model_arg: str) -> dict[str, Any]:
    key = model_arg.strip()
    lower = key.lower()
    if lower in MODEL_PRESETS:
        return {"alias": lower, **MODEL_PRESETS[lower]}

    if "flux.2" in lower or "flux2" in lower or "klein" in lower:
        family = "flux2-klein"
        steps = 4
        guidance_scale = 1.0
        supports_edit = True
        min_gb = 16.0 if "9b" in lower else 10.0
    elif "z-image" in lower or "zimage" in lower:
        family = "z-image"
        steps = 8 if "turbo" in lower else 25
        guidance_scale = 0.0 if "turbo" in lower else 4.0
        supports_edit = False
        min_gb = 10.0
    else:
        family = "generic"
        steps = 20
        guidance_scale = 4.0
        supports_edit = False
        min_gb = 12.0

    return {
        "alias": key,
        "repo": key,
        "family": family,
        "steps": steps,
        "guidance_scale": guidance_scale,
        "supports_edit": supports_edit,
        "supports_img2img": True,
        "min_resident_gb": min_gb,
        "prequantized": "sdnq" in lower,
    }


def round_dim(value: int, multiple: int = 16) -> int:
    return max(multiple * 4, int(round(value / multiple) * multiple))


def free_vram_gb() -> float:
    if not torch.cuda.is_available():
        return 0.0
    free_bytes, _total = torch.cuda.mem_get_info()
    return free_bytes / (1024 ** 3)


def _make_app() -> FastAPI:
    kwargs: dict[str, Any] = {"title": "AgenticDungeons Local Image Server (GPU)"}
    # FastAPI 0.165+ auto-enables native OpenTelemetry middleware when opentelemetry-api
    # is installed transitively, which breaks against opentelemetry-api 1.46's get_logger().
    if "telemetry" in inspect.signature(FastAPI.__init__).parameters:
        kwargs["telemetry"] = {"tracing": False, "metrics": False, "logs": False}
    return FastAPI(**kwargs)


app = _make_app()
pipe: Any = None
img2img_pipe: Any = None
model_spec: dict[str, Any] = {}
device: str = "cpu"
gpu_name: str | None = None
offload_mode: str = "none"  # "none" (resident on GPU), "model" (enable_model_cpu_offload), "cpu"
on_gpu: bool = False
lock = threading.Lock()  # one generation at a time on the GPU


class _ThrottledDownloadProgress(_BaseTqdm):
    """Logs clean periodic download lines instead of raw \\r tqdm frames."""

    _last_log: float = 0.0

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        kwargs["disable"] = False
        kwargs["file"] = io.StringIO()
        super().__init__(*args, **kwargs)
        self._last_log = time.monotonic()

    def display(self, msg: str | None = None, pos: int | None = None) -> None:
        now = time.monotonic()
        total = self.total or 0
        # Only report multi-file or sizable byte downloads every 5 seconds.
        if total < 10_000_000:
            return
        if self.n < total and (now - self._last_log) < 5.0:
            return
        self._last_log = now
        pct = (self.n / total * 100.0) if total else 0.0
        done_gb = self.n / (1024 ** 3)
        total_gb = total / (1024 ** 3)
        desc = (self.desc or "downloading").strip()
        say(f"[image-gpu] {desc}: {done_gb:.2f} / {total_gb:.2f} GB ({pct:.0f}%)")


def ensure_local_snapshot(repo: str) -> str:
    if os.path.isdir(repo):
        return repo
    try:
        # Fast path when already cached locally (no network).
        return snapshot_download(repo, local_files_only=True)
    except Exception:
        pass
    say(f"[image-gpu] downloading {repo} from Hugging Face (first run only)...")
    local_dir = snapshot_download(repo, tqdm_class=_ThrottledDownloadProgress)
    say(f"[image-gpu] download complete for {repo}; loading weights...")
    return local_dir


def load_pipeline(spec: dict[str, Any], target_device: str, quant: str, requested_offload: str) -> tuple[Any, str, bool]:
    dtype = torch.bfloat16 if target_device == "cuda" else torch.float32
    repo = spec["repo"]
    family = spec["family"]
    local_dir = ensure_local_snapshot(repo)

    # Pick the specific pipeline class when available; fall back to DiffusionPipeline.
    pipeline_cls = diffusers.DiffusionPipeline
    if family == "flux2-klein" and hasattr(diffusers, "Flux2KleinPipeline"):
        pipeline_cls = diffusers.Flux2KleinPipeline
    elif family == "z-image" and hasattr(diffusers, "ZImagePipeline"):
        pipeline_cls = diffusers.ZImagePipeline

    load_kwargs: dict[str, Any] = {"torch_dtype": dtype}

    # On-the-fly quantization for unquantized upstream HF repos when requested.
    if not spec["prequantized"] and quant != "none" and SDNQConfig is not None and hasattr(diffusers, "PipelineQuantizationConfig"):
        weights_dtype = {
            "auto": "uint4",
            "4bit": "uint4",
            "uint4": "uint4",
            "int8": "int8",
            "fp8": "float8_e4m3fn",
        }.get(quant.lower(), "uint4")
        use_svd = weights_dtype == "uint4"
        say(f"[image-gpu] applying on-the-fly SDNQ ({weights_dtype}{', svd' if use_svd else ''}) to {repo}")
        sdnq_cfg = SDNQConfig(weights_dtype=weights_dtype, use_svd=use_svd)
        load_kwargs["quantization_config"] = diffusers.PipelineQuantizationConfig(
            quant_mapping={"transformer": sdnq_cfg, "text_encoder": sdnq_cfg}
        )

    loaded = pipeline_cls.from_pretrained(local_dir, **load_kwargs)

    # Enable Triton quantized matmul when available on CUDA for faster SDNQ inference.
    if target_device == "cuda" and sdnq_triton_available and apply_sdnq_options_to_model is not None:
        for attr in ("transformer", "text_encoder"):
            mod = getattr(loaded, attr, None)
            if mod is not None and getattr(mod, "is_quantized", False):
                try:
                    setattr(loaded, attr, apply_sdnq_options_to_model(mod, use_quantized_matmul=True))
                except Exception as err:
                    say(f"[image-gpu] quantized matmul skipped for {attr}: {err}")

    if target_device != "cuda":
        return loaded, "cpu", False

    # Decide between full GPU residency and model CPU offloading based on free VRAM.
    use_offload = requested_offload == "model"
    if requested_offload == "auto":
        avail_gb = free_vram_gb()
        if avail_gb < spec["min_resident_gb"]:
            say(f"[image-gpu] {avail_gb:.1f} GB free VRAM (need ~{spec['min_resident_gb']:.1f} GB resident); enabling CPU offload")
            use_offload = True

    if use_offload:
        loaded.enable_model_cpu_offload()
        return loaded, "model", False

    try:
        loaded.to("cuda")
        return loaded, "none", True
    except torch.cuda.OutOfMemoryError:
        say("[image-gpu] GPU out of memory during resident load; falling back to CPU offload")
        gc.collect()
        torch.cuda.empty_cache()
        loaded.to("cpu")
        loaded.enable_model_cpu_offload()
        return loaded, "model", False


def ensure_on_device() -> None:
    global on_gpu, offload_mode
    if device != "cuda" or offload_mode == "model" or on_gpu:
        return
    try:
        pipe.to("cuda")
        on_gpu = True
    except torch.cuda.OutOfMemoryError:
        say("[image-gpu] GPU out of memory restoring model; switching to CPU offload")
        gc.collect()
        torch.cuda.empty_cache()
        pipe.to("cpu")
        pipe.enable_model_cpu_offload()
        offload_mode = "model"
        on_gpu = False


def get_img2img_pipe() -> Any:
    global img2img_pipe
    if img2img_pipe is None and hasattr(diffusers, "ZImageImg2ImgPipeline"):
        img2img_pipe = diffusers.ZImageImg2ImgPipeline.from_pipe(pipe)
    return img2img_pipe


def decode_reference_images(encoded: list[str], width: int, height: int) -> list[Image.Image]:
    out: list[Image.Image] = []
    multi = len(encoded) > 1
    landscape_output = width > height * 1.25
    for idx, raw in enumerate(encoded):
        data = base64.b64decode(raw)
        img = Image.open(io.BytesIO(data)).convert("RGB")
        is_portrait_like = img.height > 512 and img.width <= img.height * 1.25
        # Cap square/portrait refs to 512px in multi-ref or wide landscape scenes so one
        # 1024x1024 portrait doesn't flood attention tokens or lock a wide scene into a portrait crop,
        # while keeping wide 1344x768 arena/location canvases (idx == 0) and 1:1 portrait edits crisp.
        if (multi or landscape_output) and is_portrait_like:
            scale = 512 / img.height
            img = img.resize(
                (max(64, int(round(img.width * scale))), max(64, int(round(img.height * scale)))),
                Image.Resampling.LANCZOS,
            )
        elif multi and idx >= 1:
            max_pixels = 512 * 512 * 2
            if img.width * img.height > max_pixels:
                scale = (max_pixels / (img.width * img.height)) ** 0.5
                img = img.resize(
                    (max(64, int(round(img.width * scale))), max(64, int(round(img.height * scale)))),
                    Image.Resampling.LANCZOS,
                )
        # Ensure dimensions are multiples of 16 to avoid latent shape mismatches.
        rw, rh = round_dim(img.width), round_dim(img.height)
        if (rw, rh) != (img.width, img.height):
            img = img.resize((rw, rh), Image.Resampling.LANCZOS)
        out.append(img)
    return out


def run_generation(
    req: "GenerateRequest",
    emit: Callable[[dict[str, Any]], None] | None = None,
) -> bytes:
    assert pipe is not None
    width = round_dim(req.width)
    height = round_dim(req.height)
    steps = req.steps if req.steps is not None else int(model_spec["steps"])
    guidance = req.guidance_scale if req.guidance_scale is not None else float(model_spec["guidance_scale"])
    family = model_spec["family"]

    ref_images = decode_reference_images(req.images, width, height) if req.images else []

    if emit is not None and lock.locked():
        emit({"type": "status", "status": "Waiting for GPU…"})

    with lock, torch.inference_mode():
        if emit is not None and device == "cuda" and offload_mode == "none" and not on_gpu:
            emit({"type": "status", "status": "Loading model onto GPU…"})
        ensure_on_device()
        if emit is not None:
            emit({"type": "status", "status": "Encoding prompt…"})

        gen_device = "cuda" if device == "cuda" and offload_mode == "none" else "cpu"
        generator = torch.Generator(device=gen_device).manual_seed(req.seed) if req.seed is not None else None

        active_pipe = pipe
        kwargs: dict[str, Any] = {
            "prompt": req.prompt,
            "width": width,
            "height": height,
            "num_inference_steps": steps,
            "guidance_scale": guidance,
        }
        if generator is not None:
            kwargs["generator"] = generator

        if ref_images:
            if family == "flux2-klein":
                kwargs["image"] = ref_images if len(ref_images) > 1 else ref_images[0]
            elif family == "z-image":
                i2i = get_img2img_pipe()
                if i2i is not None:
                    active_pipe = i2i
                    kwargs["image"] = ref_images[0].resize((width, height), Image.Resampling.LANCZOS)
                    kwargs["strength"] = req.strength if req.strength is not None else 0.6
                    kwargs.pop("width", None)
                    kwargs.pop("height", None)
            else:
                kwargs["image"] = ref_images[0]

        # Only pass negative_prompt when the pipeline accepts it and guidance > 0.
        sig = inspect.signature(active_pipe.__call__)
        if req.negative and guidance > 0.0 and "negative_prompt" in sig.parameters:
            kwargs["negative_prompt"] = req.negative

        if emit is not None and "callback_on_step_end" in sig.parameters:
            def on_step_end(_pipe: Any, step_index: int, _timestep: Any, callback_kwargs: dict[str, Any]) -> dict[str, Any]:
                step_num = step_index + 1
                emit({"type": "step", "step": step_num, "total": steps, "status": f"Step {step_num}/{steps}"})
                if step_num >= steps:
                    emit({"type": "status", "step": steps, "total": steps, "status": "Decoding image…"})
                return callback_kwargs

            kwargs["callback_on_step_end"] = on_step_end

        # Filter to accepted kwargs in case of minor diffusers version differences.
        if not any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()):
            kwargs = {k: v for k, v in kwargs.items() if k in sig.parameters}

        result = active_pipe(**kwargs)
        image = result.images[0]
        if device == "cuda" and len(ref_images) > 1:
            # Release multi-ref attention intermediates between consecutive edit passes.
            torch.cuda.empty_cache()
        if (image.width, image.height) != (req.width, req.height):
            image = image.resize((req.width, req.height), Image.Resampling.LANCZOS)

        buf = io.BytesIO()
        image.save(buf, format="PNG")
        return buf.getvalue()


class GenerateRequest(BaseModel):
    prompt: str
    negative: str | None = None
    width: int = 1024
    height: int = 1024
    seed: int | None = None
    steps: int | None = None
    guidance_scale: float | None = None
    images: list[str] | None = None
    strength: float | None = None
    stream: bool = False


@app.post("/generate")
def generate(req: GenerateRequest):
    if not req.prompt.strip():
        return JSONResponse({"error": "prompt is empty."}, status_code=400)
    mode = f"edit({len(req.images)})" if req.images else "txt2img"
    steps = req.steps if req.steps is not None else int(model_spec["steps"])
    say(f"[image-gpu] painting {req.width}x{req.height} {mode} ({steps} steps, {model_spec['alias']})...")
    started = time.perf_counter()

    if req.stream:
        events: queue.Queue[dict[str, Any] | None] = queue.Queue()

        def worker() -> None:
            try:
                png = run_generation(req, emit=events.put)
                elapsed = time.perf_counter() - started
                say(f"[image-gpu] painted {req.width}x{req.height} {mode} in {elapsed:.2f}s ({model_spec['alias']})")
                events.put({"type": "done", "image": base64.b64encode(png).decode("ascii")})
            except Exception as err:
                say(f"[image-gpu] generation error: {err}")
                events.put({"type": "error", "error": str(err)})
            finally:
                events.put(None)

        threading.Thread(target=worker, daemon=True).start()

        def body() -> Iterator[bytes]:
            while True:
                item = events.get()
                if item is None:
                    break
                yield (json.dumps(item) + "\n").encode("utf-8")

        return StreamingResponse(body(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})

    try:
        png = run_generation(req)
    except Exception as err:
        say(f"[image-gpu] generation error: {err}")
        return JSONResponse({"error": str(err)}, status_code=500)
    elapsed = time.perf_counter() - started
    say(f"[image-gpu] painted {req.width}x{req.height} {mode} in {elapsed:.2f}s ({model_spec['alias']})")
    return Response(png, media_type="image/png", headers={"X-Generation-Time": f"{elapsed:.3f}"})


@app.post("/free")
def free_memory():
    global on_gpu
    if device == "cuda" and pipe is not None:
        with lock:
            if offload_mode == "none" and on_gpu:
                pipe.to("cpu")
                on_gpu = False
            gc.collect()
            torch.cuda.empty_cache()
    return {"ok": True}


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": SERVICE,
        "device": device,
        "gpu": gpu_name,
        "model": model_spec.get("alias"),
        "repo": model_spec.get("repo"),
        "family": model_spec.get("family"),
        "supports_edit": bool(model_spec.get("supports_edit", False)),
        "offload": offload_mode,
    }


def exit_when_stdin_closes() -> None:
    """The parent holds our stdin open; EOF means it's gone, so go too.
    Nothing here may raise before os._exit: the parent's stdout pipe is dead by now."""
    try:
        while sys.stdin.buffer.read(1024):
            pass
    except Exception:
        pass
    say("[image-gpu] parent process gone, exiting")
    os._exit(0)


def main() -> None:
    global pipe, model_spec, device, gpu_name, offload_mode, on_gpu
    parser = argparse.ArgumentParser(description="Local GPU image generation for AgenticDungeons")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3503)
    parser.add_argument("--model", default=DEFAULT_MODEL, help="Preset name (z-image-turbo, flux2-klein-4b, flux2-klein-9b) or HF repo id")
    parser.add_argument("--quant", default="auto", choices=["auto", "4bit", "uint4", "int8", "fp8", "none"])
    parser.add_argument("--offload", default="auto", choices=["auto", "none", "model"])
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
        say("[image-gpu] no CUDA GPU found; running on the CPU (very slow).")

    model_spec = resolve_spec(args.model)
    started = time.perf_counter()
    say(f"[image-gpu] loading {model_spec['repo']} ({model_spec['family']}) on {gpu_name or device}...")
    pipe, offload_mode, on_gpu = load_pipeline(model_spec, device, args.quant, args.offload)
    say(f"[image-gpu] ready on {gpu_name or device} in {time.perf_counter() - started:.1f}s ({model_spec['alias']}, offload={offload_mode})")

    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
