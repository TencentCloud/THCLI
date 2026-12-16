English | [简体中文](./media-tools.md)

# Media Processing Tools (`tools` / `+tool`)

Process **images / videos / audio** through the TokenHub gateway's media APIs: super-resolution, cutout, outpainting, erase, transcode, enhance, frame interpolation, privacy mask, dubbing, denoise, vocal separation, and more.

| Command | Purpose |
|---|---|
| `tools list` / `tools get --id <tool_id>` | List the current tool catalog and view specifications and prices |
| `tools pricing` / `tools search [query]` / `tools compare <id1,id2>` | Look up prices, search for a task, and compare tools |
| `tools free <id or all>` / `tools activate <id or all>` | Claim free quota or enable pay-as-you-go; preview with `--dry-run` first |
| `+tool <tool_id> …` / `+tool task <tool_id> <task_id>` | Submit a media task or fetch its status |

`tools` uses the control plane and targets the tool catalog without `--type Tool`. `list` and `pricing` accept `--ids`, `--names`, `--tags`, `--limit`, and `--offset`; use `--json` for structured output. The service determines eligibility for free quota and pay-as-you-go. `+tool` uses the data plane; run `thcli +tool --help` to see what this version of the CLI can invoke.

---

## 1. Quick start

```shell
# 1. Browse the tool catalog (add --json for structured output)
thcli tools list

# 2. Prepare a data-plane API key
thcli key create --name mykey --scope all       # create a key in the cloud
thcli chat-config set --value <plaintext>        # store it locally for +chat / +tool

# 3. Submit a task (async by default, returns task_id immediately)
thcli +tool image-cutout https://example.com/a.png --version 1.0-flash

# 4. Fetch the result
thcli +tool task image-cutout <task_id>
```

> `+tool` and `+chat` use the **same data-plane API key** (stored locally via `chat-config`).
> If you already configured `+chat`, skip step 2.

Use a public `http(s)` URL or a base64 data URL (e.g. `data:image/png;base64,...`). HTTP(S) media must be publicly reachable from the gateway. Audio tools send positional input as `audio_url`; use `--video-url` to process the audio track of a video. If both are supplied, only the video input is sent. For audio tools, base64 data must use an audio MIME type.

---

## 2. Async (default) vs waiting

The gateway API is **entirely asynchronous** (submit → poll). Media tasks can take a long time
(video / audio may run for hours), so the CLI **does not wait by default** — it returns
`task_id` immediately and you decide when to fetch the result.

### Async (default)

```shell
thcli +tool image-erase-1.0 https://example.com/a.png --prompt "erase the text at bottom-right"
```

```
已提交: task_id=221073-ProcessImageAsync-xxx          ← stderr (always printed, see below)
Task created
  task_id:    221073-ProcessImageAsync-xxx
  request_id: 8f3a...                                  ← stdout

Query: thcli +tool task image-erase-1.0 221073-ProcessImageAsync-xxx
```

> **After a successful submit, `task_id` is always printed to stderr** (even in `--json` mode).
> So if the process is later killed by an external timeout, or you only captured stdout, you can
> still recover `task_id` from stderr — the task never becomes an orphan (running, billed, but
> unfindable). Agents in particular should capture stderr.

### Waiting (`--wait`)

Add `--wait` to get the result in one command: the CLI polls internally to the terminal state.

```shell
thcli +tool image-super-resolution https://example.com/a.png --mode percent --percent 2 --wait
```

`--timeout` starts after a successful submission and limits the entire polling phase, including queries, reading response bodies, and sleeps. It does not include the submission request itself. At the deadline, the CLI aborts the current query and stops waiting with exit code `1`, without issuing another query. The remote media task is not cancelled; use `+tool task <tool_id> <task_id>` to retrieve its result later.

> **Agents should avoid `--wait`**: set `--timeout` below the shell/agent per-command timeout and allow additional time for submission. Retain the `task_id` printed to stderr so the task can still be queried after an interruption.

### Query a task

```shell
thcli +tool task <tool_id> <task_id>
```

Queries the task **once** (no polling) and prints the current status (which may still be `in_progress`); prints the result URL if already completed. Pass the same `<tool_id>` used at submit time (each tool has its own task query path). Use `--wait` at submit time to get the terminal result in one command.

---

## 3. Common options

Every tool supports:

| Option | Description |
|---|---|
| `--wait` | Wait: submit then poll to the terminal state and print the result (**default is async: submit only**) |
| `--interval <sec>` | Polling interval, default `3`; sleep is capped by the remaining polling time |
| `--timeout <sec>` | Total polling time limit after successful submission (seconds, includes queries, response reads and sleeps, excludes submission), **only with `--wait`**. Defaults: image `600` / video-audio `1800` |
| `--alias <alias>` | API key alias, default `default` |
| `--area <area>` | Region, default `gz` |
| `--api-key <key>` | Override API key (defaults to local chat-config) |

Global options (`--json` / `--profile` / `--site` / `--region` / `--lang`, etc.) are available on all commands — see the main README.

---

## 4. Tool list

### Image tools (`image_url`)

| tool_id | Capability | Required |
|---|---|---|
| `image-super-resolution` | Super-resolution (upscale / sharpen) | scenario-dependent, see below |
| `image-outpainting` | AI outpainting (change aspect ratio / extend canvas) | width and height, or one side with `--aspect-ratio` |
| `image-cutout` | AI cutout (remove background, transparent output) | `--version` |
| `image-erase-1.0` | Image erase | `--prompt` |
| `image-repair` | Image repair | none |
| `image-beauty-1.0` | Image beautification | `--prompt` |

All image tools accept `--media-name`, `--class-id`, and `--expire-time` in `output_config`. Omit them to leave the object out; use ISO 8601 for the expiration time.

### Video tools (`video_url`)

| tool_id | Capability | Required |
|---|---|---|
| `video-transcode` | High-speed transcode / compress | none |
| `video-enhance-premium` | Large-model enhance (generative quality boost) | none |
| `video-interpolate-frames` | Frame interpolation (to target fps) | `--fps` |
| `video-enhance-color` | Color enhance | none |
| `video-erase` | Erase (remove subtitles etc.) | none |
| `video-privacy-mask` | Privacy mask (blur faces / plates) | none |
| `dubbing` | AI translation dubbing | `--dst-language` |

### Audio tools (`audio_url`)

| tool_id | Capability | Required |
|---|---|---|
| `audio-denoise` | Denoise | none |
| `audio-separate` | Vocal / background separation | `--track` |

> Image enhance (`image-enhance`) is **not live** on the gateway, so it is not supported.

> See `thcli +tool <tool_id> --help` for invocation parameters; use `thcli tools get --id <tool_id>` for the name, description and pricing.

---

## 5. Per-tool parameters

### 5.1 Image super-resolution `image-super-resolution`

Combine `--mode` with size parameters:

| Scenario | Parameters |
|---|---|
| By scale | `--mode percent --percent 2` (2x) |
| Fixed resolution | `--mode fixed`, with size given by `--width` / `--height` (exact dimensions), or by `--long-side` / `--short-side` (constrain one side, the other scales proportionally) |
| Adaptive | `--mode aspect --short-side 1440` |

```shell
thcli +tool image-super-resolution https://example.com/a.png --mode percent --percent 2
thcli +tool image-super-resolution https://example.com/a.png --mode fixed --width 1920 --height 1080
```

- `--type`: `standard` / `super` / `ultra` (default) / `fidelity_v2`.
- Dimensions must be 1–10240 pixels; if explicitly set, `--percent` must be at least 1.

### 5.2 Image outpainting `image-outpainting`

Provide both dimensions, or one dimension with an aspect ratio. Each dimension must be 128–4096 pixels. When both are given, the shorter edge must not exceed 2048 and the aspect ratio is not used.

```shell
thcli +tool image-outpainting https://example.com/a.png --width 1280 --height 720
thcli +tool image-outpainting https://example.com/a.png --aspect-ratio 16:9 --width 1280
```

- `--aspect-ratio`: `1:1` `3:2` `2:3` `3:4` `4:3` `4:5` `5:4` `9:16` `16:9` `21:9`

### 5.3 Image cutout `image-cutout`

```shell
thcli +tool image-cutout https://example.com/a.png --version 1.0-flash
```

`--version` is required and only accepts `1.0-lite` for speed or `1.0-flash` for a balance of quality and speed.

### 5.4 Image erase `image-erase-1.0`

```shell
thcli +tool image-erase-1.0 https://example.com/a.png --prompt "erase the text at bottom-right"
```

`--prompt` is required and describes what to erase. If a task fails, check its error before retrying.

### Image repair `image-repair` and beautification `image-beauty-1.0`

`image-repair` has no tool-specific options. `image-beauty-1.0` requires a `--prompt` describing the requested changes.

```shell
thcli +tool image-repair https://example.com/a.png
thcli +tool image-beauty-1.0 https://example.com/a.png --prompt "Even out skin tone while retaining natural texture"
```

### 5.5 Video transcode `video-transcode`

```shell
thcli +tool video-transcode https://example.com/a.mp4 --codec H265
thcli +tool video-transcode https://example.com/a.mp4 --resolution 1920x1080 --compress-type ultra_compress
thcli +tool video-transcode https://example.com/a.mp4 --remove-audio
```

Set `--resolution` as `WxH` (128–8192 pixels per side) and `--max-video-bitrate` to 128–35000 kbps. `ultra_compress` costs extra and requires a short edge above 480 pixels if a resolution is provided.

| Frame rate option | Values and behavior |
|---|---|
| `--fps` | Positive integer; omit to keep the source frame rate. Used as the numerator when `--fps-denominator` is set |
| `--fps-denominator` | Optional positive integer denominator; requires `--fps` |

Without a denominator, `--fps` must be an integer from 1 to 120. With a denominator, the effective frame rate `fps / fps_denominator` must be between 1 and 120; the numerator may exceed 120. Explicit values are sent unchanged, and omitted fields are not filled in.

```shell
thcli +tool video-transcode https://example.com/a.mp4 --fps 30000 --fps-denominator 1001
```

The container and codec matrix applies to `video-transcode`, `video-enhance-premium`, `video-interpolate-frames`, and `video-enhance-color`. Both `--container` and `--codec` are case-insensitive. The default container is `MP4`; the default codec is `VP9` for `WEBM` and `H264` for all other containers. The service applies these defaults to omitted fields. Unsupported combinations are rejected before submission with `InvalidParameterValue.Codec`.

| `--container` | Allowed `--codec` values |
|---|---|
| `MP4` | `H264`, `H265`, `AV1` |
| `FLV` | `H264`, `H265` |
| `HLS` | `H264`, `H265` |
| `MOV` | `H264`, `H265` |
| `TS` | `H264`, `H265` |
| `WEBM` | `AV1`, `VP8`, `VP9` |
| `MKV` | `H264`, `H265`, `AV1`, `VP8`, `VP9` |
| `MXF` | `H264`, `MPEG2`, `H264_INTRA` |

### 5.6 Video enhance (large model) `video-enhance-premium`

```shell
thcli +tool video-enhance-premium https://example.com/a.mp4 --level Standard
```

Output options are optional, and the frame rate defaults to 30. `--level` only accepts `Standard`, which is also the default. `--fps` is a positive integer; use it with a positive integer `--fps-denominator` for a fractional rate between 1 and 120 fps. A denominator requires `--fps`; omitting the denominator keeps the integer frame rate behavior.

### 5.7 Video frame interpolation `video-interpolate-frames`

```shell
thcli +tool video-interpolate-frames https://example.com/a.mp4 --fps 60
thcli +tool video-interpolate-frames https://example.com/a.mp4 --fps 30000 --fps-denominator 1001
```

- `--fps` (**required**): positive integer target frame rate, used as the numerator with a denominator.
- `--fps-denominator`: optional positive integer denominator. Without it, `--fps` must be from 1 to 120; with it, `fps / fps_denominator` must be between 1 and 120.
- Other output options are available. If `--resolution` is set, its shorter edge must not exceed 2160 pixels.

### 5.8 Video color enhance `video-enhance-color`

```shell
thcli +tool video-enhance-color https://example.com/a.mp4 --level Strong
```

All parameters optional: output spec + `--level` (`Weak` (default, used when omitted) / `Normal` / `Strong`). Omit `--fps` to keep the source frame rate, or use it with a positive integer `--fps-denominator` for a fractional rate between 1 and 120 fps. A denominator requires a positive integer `--fps`; omitting the denominator keeps the integer frame rate behavior.

### 5.9 Video erase `video-erase`

```shell
thcli +tool video-erase https://example.com/a.mp4 --version 1.0-premium
```

- `--version`: `1.0-lite` (default, subtitles only) or `1.0-premium` (large model with auto-detection).

### 5.10 Video privacy mask `video-privacy-mask`

```shell
thcli +tool video-privacy-mask https://example.com/a.mp4 --target FacePlate --effect Mosaic
```

- `--target`: `Face` (default, faces only) / `FacePlate` (faces + plates)
- `--effect`: `Blur` (default) / `Mosaic`

### 5.11 AI translation dubbing `dubbing`

```shell
thcli +tool dubbing https://example.com/a.mp4 --dst-language en
```

`--dst-language` is **required**. Use a target language code from the table below, such as `ja` or `pt-BR`. The source language is auto-detected, and the default dubbing model is used.

| Dubbing language | Code |
|---|---|
| Afrikaans | `af` |
| Arabic | `ar` |
| Egyptian Arabic | `ar-EG` |
| Armenian | `hy` |
| Azerbaijani | `az` |
| Bosnian | `bs` |
| Bulgarian | `bg` |
| Burmese | `my` |
| Cantonese | `yue` |
| Catalan | `ca` |
| Chinese | `zh` |
| Croatian | `hr` |
| Czech | `cs` |
| Danish | `da` |
| Dutch | `nl` |
| English | `en` |
| Estonian | `et` |
| Filipino (Tagalog) | `fil` |
| Finnish | `fi` |
| French | `fr` |
| German | `de` |
| Greek | `el` |
| Hebrew | `he` |
| Hindi | `hi` |
| Hungarian | `hu` |
| Icelandic | `is` |
| Indonesian | `id` |
| Italian | `it` |
| Japanese | `ja` |
| Korean | `ko` |
| Latvian | `lv` |
| Macedonian | `mk` |
| Malay | `ms` |
| Mandarin Chinese | `cmn` |
| Marathi | `mr` |
| Mongolian | `mn` |
| Nepali | `ne` |
| Norwegian | `no` |
| Persian | `fa` |
| Polish | `pl` |
| Portuguese | `pt` |
| Brazilian Portuguese | `pt-BR` |
| Romanian | `ro` |
| Russian | `ru` |
| Slovak | `sk` |
| Slovenian | `sl` |
| Spanish | `es` |
| Mexican Spanish | `es-MX` |
| Swahili | `sw` |
| Swedish | `sv` |
| Tajik | `tg` |
| Tamil | `ta` |
| Thai | `th` |
| Tibetan | `bo` |
| Turkish | `tr` |
| Ukrainian | `uk` |
| Urdu | `ur` |
| Uyghur | `ug` |
| Uzbek | `uz` |
| Vietnamese | `vi` |
| Zulu | `zu` |

### 5.12 Audio denoise `audio-denoise`

```shell
thcli +tool audio-denoise https://example.com/a.mp3 --container mp3
```

Both audio tools share these output options. `--container` defaults to `m4a`. If `--codec` is omitted, the first codec for that container is used:

| `--container` | Supported `--codec` values |
|---|---|
| `m4a` | `aac`, `mp3`, `ac3` |
| `mp3` | `mp3` |
| `flac` | `flac` |
| `ogg` | `vorbis`, `flac` |
| `wav` | `pcm16` |

`--sample-rate`: `44100` (default), `22050`, `32000`, `48000`, or `16000` (WAV only).

### 5.13 Vocal / background separation `audio-separate`

```shell
thcli +tool audio-separate https://example.com/a.mp3 --track Vocal
thcli +tool audio-separate --video-url https://example.com/a.mp4 --track Vocal --track Sound
```

- `--track` is required: choose `Vocal`, `Background`, `Sound`, or `Sound` with either of the first two. Do not combine `Vocal` and `Background`.
- `--scene`: `Normal` (default) or `Music`. `Music` excludes `Sound` and only changes processing for `Vocal` alone.

---

## 6. Output

- **Default (async) stdout**: `task_id` + `request_id` (`{task_id, status, request_id}` with `--json`)
- **`--wait` success stdout**: the result URL (`output.file_url`); the gateway's raw response with `--json`
- **stderr**: `task_id` **always** printed after submit; progress and errors under `--wait`
- **Exit codes**: `0` success / `1` parameter or business error / `130` interrupted

`--wait` success example (`--json`):

```json
{
  "task_id": "221073-ProcessImageAsync-xxx",
  "status": "completed",
  "progress": 100,
  "output": {
    "file_id": "387702305799999",
    "file_url": "https://.../out.png",
    "file_type": "png",
    "media_name": "ProcessImageFile"
  }
}
```

> For video / audio tools, the query response's `output` contains only `file_url` (no `file_id` / `file_type` / `media_name`).

On failure, `status` is `failed` and `error` explains why:

```json
{"task_id": "...", "status": "failed", "error": {"code": "InternalError", "message": "..."}}
```

---

## 7. States and errors

### State machine

| Status | Terminal | Description |
|---|---|---|
| `queued` | No | Queued |
| `in_progress` | No | Processing |
| `completed` | Yes | Success, `output` populated |
| `failed` | Yes | Failure, see `error` |

### Error codes

| HTTP | type | Meaning |
|---|---|---|
| 400 | `invalid_request_error` | Bad params: missing/invalid URL, bad enum, missing required, unknown field, task_id not found |
| 401 | `invalid_api_key` | Missing or invalid API key |
| 404 | `not_found` | Path not found |
| 405 | `method_not_allowed` | Method not allowed |
| 429 | `rate_limit_exceeded` | QPS exceeded |
| 429 | `quota_exceeded` | Quota exhausted |
| 500 | `server_error` | Internal error |

Known codes come with a reason and a fix; look up unknown ones with `thcli doctor error <code>`.

> Parameter errors are rejected at the gateway (no quota consumed, no task created).

---

## 8. Notes

- Hand `output.file_url` to the user once done.
- On failure, relay the reason faithfully and **do not retry the same request** (parameter errors won't succeed on retry).
- For multi-step processing (e.g. cutout then outpaint), pass the previous step's `output.file_url` as the next input.
- Do not poll the same task concurrently; one polling loop per task.
- Do not log or echo base64 content.
- Rate limits: submit `20 QPS`, query `100 QPS` (per appid).

---

## 9. Related resources

- Per-tool parameters: `thcli +tool <tool_id> --help`
