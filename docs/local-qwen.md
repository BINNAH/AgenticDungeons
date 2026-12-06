# Local Qwen4 with Kokoro

Use a current CUDA build of [llama.cpp](https://github.com/ggml-org/llama.cpp/releases)
(b13024 was tested with the settings below) and a Qwen4 GGUF. The optional managed launcher starts
the model with `npm start` or `npm run start:prod`, shows its loading state in the
app, and stops its child when the game exits. It reuses an existing server only
if it advertises the configured model ID, and leaves that external server alone.
Runtime output goes to `data/llama.log` (or your configured data directory).

One candidate is [benthecarman's uncensored Qwen4](https://huggingface.co/benthecarman/Qwen4-35B-A3B-uncensored-GGUF).
Its author reports refusal reduction and tool-call evaluations close to the base
model. These are author-reported results on the parent checkpoint, not a guarantee
of quantized gameplay quality or zero refusals. IQ4_XS is about 30.3 GiB on disk;
the model's large PLE embedding table can be read from an SSD on demand instead
of keeping the whole file in VRAM.

Example `.env` for a 24 GiB NVIDIA GPU and 32 GiB RAM; adjust paths for your machine:

```dotenv
LLM_PROVIDER=openai-compatible
LLM_MODEL=qwen4-uncensored
LLM_BASE_URL=http://127.0.0.1:8080/v1
LLM_CONTEXT_WINDOW=65536
LLM_MAX_TOKENS=4096
LLM_REASONING=true
LLM_THINKING_FORMAT=qwen4
LLAMA_SERVER_BIN=C:/models/llama/llama-server.exe
LLAMA_MODEL_PATH=C:/models/Qwen4-35B-A3B-uncensored-IQ4_XS.gguf
LLAMA_SERVER_ARGS='["--gpu-layers","99","--n-cpu-moe","0","--lazy-mode","on","--load-mode","none","--flash-attn","on","--cache-type-k","q8_0","--cache-type-v","q8_0","--cache-ram","1024","--batch-size","512","--ubatch-size","256","--jinja","--reasoning","auto","--reasoning-format","deepseek","--reasoning-effort","low","--temp","1.0","--top-p","0.95","--top-k","20","--min-p","0.0"]'
TTS_PROVIDER=kokoro-gpu
TTS_VOICE=bm_fable
IMAGE_PROVIDER=none
```

The launcher sets model path, alias, host, port, context, and one request slot from
the settings above. `LLAMA_SERVER_ARGS` is a JSON array passed directly to the
executable, without a shell. Do not repeat those managed arguments in it.
The `qwen4` thinking format explicitly requests Qwen4's `low` reasoning effort
when `LLM_REASONING=true`, or `off` when false, and keeps reasoning in a separate
response field in both cases. Thoughts appear in the chat's thinking panel and
are excluded from narration. Avoid relying on `--reasoning off` alone: reasoning
generation and response parsing are separate concerns. Existing untagged planning
text in older saved messages cannot be reliably separated after the fact.

This keeps the compute weights on the GPU and the PLE table lazy. On Windows,
`--load-mode none` avoids retaining a large RAM copy of the GPU weights; b13024
still maps the lazy PLE table separately. In a local check, this reduced the
runtime's resident RAM from about 19 GiB to about 1 GiB idle, or 2.4 GiB after
inference. Do not use `--mlock` on a
machine with limited RAM. If other applications need more VRAM, reduce context
to 32768 or increase `--n-cpu-moe` to 4 (slower, and uses more CPU/RAM).

The 64K profile was checked on an RTX 4090 with 32 GiB system RAM: the full game
tool list worked with real `scene_note` and `roll_dice` calls in an isolated
campaign. This is a smoke test, not an evaluation of a full campaign or a filled
64K conversation. Long context and concurrent requests may perform differently.

GPU Kokoro and Qwen4 can stay loaded together with this profile. The GPU voice
server starts automatically on port 3501 and requires `uv`; its existing Python
project installs the dependencies on first use. Confirm `/health` reports
`device: "cuda"` before benchmarking, since a failed GPU startup can use the CPU
fallback instead.

In a short concurrent check on the same RTX 4090, GPU Kokoro generated 22.3 seconds
of narration in 0.22 seconds while Qwen generated about 128 tokens/second. Game
tool calls passed again. Total GPU usage settled around 22.5 GiB, leaving about
1.1 GiB free; other GPU applications can reduce that margin. Set
`TTS_PROVIDER=kokoro` and restart to use the CPU voice if more VRAM is needed.
The two Kokoro providers use the same voice IDs. These differ from Qwen3-TTS;
select a Kokoro voice in the narrator and character editors. Kokoro does not
provide Qwen3-TTS's acting directions.

For campaign artwork preparation, switch the DM to your cloud provider and set
`IMAGE_PROVIDER=local-gpu`, then restart. Cloud mode skips the managed llama.cpp
launcher even while its paths remain configured. Switch back to the local DM
and `IMAGE_PROVIDER=none` for play. Previously generated images and campaigns
remain saved. This avoids loading an image generator alongside a nearly full
local DM on the same GPU.

To use a llama.cpp server you start yourself, remove `LLAMA_SERVER_BIN`; the
normal OpenAI-compatible provider continues to work. Cloud API credentials can
remain in `.env` while using the local model.

In Settings → Providers, choosing OpenRouter restores its last saved model and
key status; choosing Local restores Qwen's endpoint, context and thinking options.
Use Save & Restart to apply the selection. Each provider's settings are remembered
in `.env` under `LLM_PROFILE_*`; keys are only shown as masked previews. OpenRouter's
Test connection also loads a searchable model list. You can always type an exact
model ID, including one newer than the example shortcuts.
