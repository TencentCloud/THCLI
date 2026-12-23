English | [简体中文](./CHANGELOG.md)

# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Five new WAND video models for `+gen wand/vega-videos/tasks`** (allow-list models; contact support to enable): `wand-vega-video-1.0-pro`, `wand-vega-video-1.5-pro`, `wand-vega-video-1.0-pro-fast`, `wand-vega-video-1.0-pro-mini`, and `wand-vega-video-1.5-flash`. `wand-vega-video-1.0-lite` keeps its existing behavior.
  - Request body: `content` no longer requires a `text` element (reference materials alone are allowed); multiple `text` elements are concatenated in array order up to 204800 characters; `resolution` accepts 480P / 720P (default) / 1080P / 2K / 4K; `duration` is 4-15 for the 1.0 series and 4-30 for the 1.5 series, or `-1` to let the model decide.
  - New `content` element `type=draft_task` (final video; `draft_task.id` is the draft task ID; 1.5 Pro only; requires an explicit `resolution=1080P` or `4K`; cannot be combined with text / materials / `duration` / `ratio` / `omni_reference_task_type`).
  - New `options` fields: `draft` (draft mode; 1.5 Pro only; requires an explicit `resolution=480P`), `omni_reference_task_type` (`auto` / `reference` / `edit` / `extend`; 1.5 Pro / 1.5 Flash only; `edit` requires a `reference_video`, ratio adaptive or omitted, and duration explicitly `-1`; `extend` requires a `reference_video` and ratio adaptive or omitted), `asset_group_id` (<=64 bytes), `audio_mode` (`auto` / `enable` / `disable`), and `output_format` (`mp4` / `mov`).
  - Local validation: first/last frames cannot be mixed with reference materials; last_frame alone is not supported; 1.0 Pro / Pro Fast / Pro Mini cannot take only reference audio; `options.draft=true` cannot be combined with `type=draft_task`.

### Changed

- **Allow-list models are no longer listed in catalogs or help**: `+gen apis` (including `--json`), `+gen <api> --help`, and errors such as "specify with --model" / "model not supported by this API" only list openly available models; parameters that serve only those models (`options.draft`, `omni_reference_task_type`, `asset_group_id`, `audio_mode`, `output_format`, and the `draft_task` value of `content[].type`) are hidden by default, and "parameter does not apply" errors no longer reveal their model IDs.
  **Availability is unchanged**: an explicit `--model <id>` is still submitted and validated as before, and the gateway decides based on the account's entitlement. Add `--all`, or set `THCLI_SHOW_ALL_MODELS=1`, to see the full list.
- `+gen wand/vega-videos/tasks` now supports multiple models and requires an explicit `--model`; existing 1.0-lite users should add `--model wand-vega-video-1.0-lite`.

## [1.0.4]

### Added

- **Media processing tools**: new `+tool` command group for AI processing of images / video / audio (image upscale/cutout/outpaint/erase, video transcode/large-model enhance/frame interpolation/color enhance/erase/privacy mask/dubbing, audio denoise/vocal separation). **Async by default** (returns `task_id` and `request_id` immediately; tasks can run for a long time); add `--wait` to poll to the terminal state and print the result; `+tool task <tool_id> <task_id>` queries a task.
- **Tool catalog**: new `tools` command group matching `models` with `list`, `get`, `pricing`, `search`, `compare`, `free`, and `activate`. It targets tools by default without `--type Tool`; use `+tool` for task submission and invocation parameters.
- **Gateway API alignment**: submit and query image erasure on `image-erase-1.0`; add image repair and beautification, update cutout, outpainting and image output options, and add audio input and track options.
- See [docs/media-tools.en.md](./docs/media-tools.en.md).

## [1.0.3] - 2026-12-01

### Generation

- **New apis (42 in total now, up from 33 in 1.0.2)**: HiDream text-to-image / natural-language editing `wand/hidream-image/images/generations|edits` (sync); MiniMax image generation / editing `wand/minimax-image/generation|edits` (`minimax-image-h3` / `-highspeed`); Kling image v4 `wand/kling-image/image-generation` (`kling-image-v4`, single / series) and long image `wand/kling-image/long-image-generation` (`kling-image-v4-long`, e-commerce detail page / web design), submitted to `/v1/wand/kling/image-generation|long-image-generation`; WAND previs video `wand/videos/previs` (`wand-vega-previs-1.0-pro|flash|lite`, outputs a video, plus a Blender project and a previs brief on pro / flash); plus the Mureka apis and Tenlai async speech recognition below.
- **New models**: `kling-video-v4` (text / image / omni, with 4K and `settings.dynamic_range` HDR), `kling-video-v4-flash`, `seedream-image-v5.5`, `minimax-video-h3-highspeed` / `minimax-video-h3-lite`, `pixverse-video-v6.0-max` (text-to-video / image-to-video only).
- **`+gen wand/vega-videos/tasks` (WAND video) `content` media relaxed**: `image_url` / `audio_url` now accept local files, auto-encoded as data URLs (verified against upstream: image produced output, audio was decoded and its 2000~15000 ms duration validated); `video_url` was explicitly rejected by upstream in testing (400: "video_url does not support inline base64; use a public URL"), so it stays public-URL-only; bare Base64 (without the `data:` prefix) fails with 400 on submission.
- **Kling v4 reference videos now accept local files**: video materials such as `feature_video` support local mp4/mov (<=75MB, auto-encoded as data URLs); URL videos up to 300MB are validated server-side (the previous "video URL only" local block is removed).
- **Mureka music split into three capabilities**: `wand/mureka-music` is now organized by api — `generation` lyrics-to-song (`--lyrics` required, style prompt <=1024), `easy-generation` prompt-to-song (`--prompt` required, <=2000; the `--styles` enum of 13 styles moved to this api), `instrumental-generation` instrumental (`--prompt` required, <=1024). `--n` ranges 1~3, defaults to 1, and is **billed per track**.
- **Tenlai async speech recognition**: `tenlai/asrproxy/create_rec_task` (`tenlai-asr-v1.0`), with `--input-url` and `--data` (local audio as Base64) as a required either/or; the task ID is numeric and queries go through a POST body (unlike the GET used by `wand/asrproxy`); transcript text and audio duration land in the result metadata.
- **MiniMax TTS streaming synthesis `--stream`**: SSE chunked responses are stitched by the CLI into one complete audio file (recommended for inputs over 5000 characters); streaming supports hex output only — combining `--output-format url` with `--stream` is blocked locally; when the final chunk lacks `audio_format`, it is backfilled from the request's `audio_setting.format` so the MIME type stays correct. API parameter defaults now support a function form (e.g. `output_format=url` is no longer injected when `stream=true`).
- **MiniMax voice clone gains the `--file-id` channel**: exactly one of `--audio-url` / `--audio-data` / `--file-id` (`--file-id` comes from the file upload api). (Fixed: passing several of them used to send them all to the clone api at once; the local mutual-exclusion check is back.)
- **MiniMax image area tier moves to `--image-area`**: the request field `area` of `wand/minimax-image/generation|edits` shares its name with the Key region option `--area`, so it could previously only be passed via `--param area=…`; it now has a dedicated flag `--image-area <1K|2K|4K>` (the request field is still `area`), and `--area` only means the Key region. A registry test ensures api field flags no longer collide with runtime / global options.
- **Hunyuan Image v3 retired**: `hy-image-v3` has been taken offline by the platform, so the api `wand/hunyuan-image/v3-generation` is removed; use `wand/hunyuan-image/v35-generation` (`hy-image-v3.5-preview`) for Hunyuan image generation.
- **Seedream 5.0 Lite retired**: `seedream-image-v5.0-lite` has been taken offline by the platform, so `wand/si-image/generation` drops this model and its exclusive fields `--sequential-image-generation` / `--sequential-image-generation-options` (image series) and `--tools` (web search); the reference image limit is now 10 for all models. For image series use `kling-image-v4` (`settings.result_type=series`) or `kling-image-v3-omni` (`--result-type series`).

### Fixed

- **`+gen wand/asrproxy/sync_transcribe` `data` size limit added**: <=75MB (previously unlimited); the `input_url` description now states <=100MB / <=30 minutes.
- **Kling image-to-video media checked against per-model whitelists (aligned with the call guide)**: `kling-video-v3-turbo` accepts a first frame only (last frame / element blocked locally); element is V3 only and voice is V2.6 only.
- **Vidu `subjects[].videos` is q2-pro only**: non-q2-pro models are blocked locally.
- **`IMAGE_MIME` gains tiff/tif/heic/heif mappings**: local tiff/heic/heif files were wrongly rejected for Seedream (the whitelist declared the formats but the MIME table lacked the entries).
- **world2-panorama parameter renamed `images[]` → `image_url`** (single value, URL-only; aligned with the TokenPlan sheet and the world2-scene sibling api).
- **WAND_IMAGE (vega image) `input` description states the 0~10 image limit** (it was the only reference-image parameter in the whole registry without a count).
- **Task states gain `expired` / `timeouted` as terminal**: an expired MiniMax H3 task (`task.status=expired`) was treated as an unknown state, i.e. running, and polled until timeout; it is now failed.
- **Local `content` structure checks for MiniMax H3 / WAND video**: H3 requires exactly one non-empty text and multimodal reference mode cannot take audio alone; WAND requires at least one non-empty text, and `image_url` / `video_url` / `audio_url` elements must carry a `role` matching their type; media elements of both must have a non-empty `<type>.url` (all previously surfaced only as upstream 400s).
- **MiniMax sync TTS `text` limit aligned with the documented "< 10000"**: exactly 10000 characters used to pass locally; the limit is now 9999.
- **b64_json image results detect their format from file headers and save with the right extension**: the MIME of MiniMax image / Seedream `data:image/*` results follows the actual bytes (no more guessing when the response omits or misstates `output_format`); `--output` files are saved as `.png` / `.jpg` / `.webp` / `.gif` instead of `.bin`.
- **Retry commands in timeout / interruption guidance no longer echo plaintext credentials**: values of `--api-key` / `--secret-id` / `--secret-key` (including the `=` form) are replaced by placeholders such as `<API_KEY>`; arguments containing shell metacharacters are quoted too.
- **`+gen` skips option values when locating the api ID**: `thcli +gen --model X <api> --prompt …` used to treat `X` as the api ID, so api field flags were not registered and "--prompt is required" was reported.
- **`--retry 0` works**: the help says 0 = no retry, but validation required a positive number; non-negative integers are now accepted, and the check also runs under `--dry-run`.
- **Media fields that take Base64 block non-existent local paths**: e.g. `--images '["./typo.png"]'` used to be sent upstream as a literal string; a "file not found" error is now shown (URLs / bare Base64 are unaffected).
- **Global options such as `--json` / `--lang` can follow `+gen <api>`**: they used to fail with "unknown option" (global options were only added to leaf commands, and `+gen` has subcommands).
- **Submission failure guidance no longer always claims "not submitted"**: only failures before the connection is established (DNS / refused / unreachable / TLS certificate) are reported as safe to retry; sync api timeouts or dropped connections now warn that the result "may have been generated and billed", async apis suggest checking `+gen tasks` first, and `resource create` likewise warns about possible duplicate resources. A response body cut off mid-read is also treated as a network error.
- **Inline data results are no longer lost**: without `--output`, data URL results (hex audio / b64 images) are saved to `./thcli-output/` with a notice; the "links expire in about 12 hours" hint only appears when undownloaded remote URLs exist.
- **Download failures no longer affect task records**: the terminal state is recorded before downloading; on download failure the error includes the result URLs and a copyable re-download command.
- **Task records gain the Key alias and prompts from contents-style apis**: `--alias` is stored in `gen-tasks.jsonl`, and `+gen status` / `+gen tasks` reuse the submission alias unless `--alias` is given (ad-hoc `--api-key` Keys are not recorded); prompts of `contents` / `content` / `messages` apis are taken from their text blocks instead of being empty; `tasks --json` adds `Alias`.
- **`+gen status --output` without `--wait` on an unfinished task now warns**: it used to be silently ignored; it now explains nothing was downloaded and prints the `--wait --output` command.
- **`+gen tasks` refresh uses a 20-second per-query timeout**: it used the 30-minute wide timeout, so one unreachable region could stall the whole list.
- **Kling image-to-video gains `settings.dynamic_range`**: v4 HDR was rejected locally as an "unknown field" (text-to-video / omni already supported it); a local check for v4 images <=30MB each is added too (previously the family-level 50MB applied).
- **MiniMax H3 `extra.prompt_expansion_mode` is no longer blocked for non-h3-max models**: the call guide states other models ignore it.
- **Previs video failures report `error_message`**: failed tasks used to show only a generic message.
- **Sync speech recognition accepts `--input-url` and `--data` together**: the call guide says `data` wins when both are set, but the CLI reported "only one of"; at least one is still required. When both are set the request body keeps only `data` (`input_url` is no longer sent along) and a "--data wins, --input-url ignored" note is printed; `--json --dry-run` output carries a `Notice` field.
- **Speech recognition `--source` accepts language codes such as `zh` / `en`**: only the region codes from the WAND language table (`zh-CN` / `en-US` …) used to pass the local check, so the call guide's `zh` was rejected; in practice `wand-asr-v1` returns 502001 for `zh-CN` / `en-US`, while `zh` / `en` work on both models. The value is no longer restricted locally.
- **hex audio results without a declared format are identified by file header**: MiniMax music responses carry no format, so `audio_setting.format=wav` / `pcm` results were saved as `.mp3`; clone / design preview audio benefits as well.
- **Vidu `--wm-position` removed**: the call guide states TokenHub does not support it.
- **Hunyuan video's local 8192-character prompt limit removed**: the call guide specifies no such limit.

## [1.0.2] - 2026-10-28

### Added

- **+gen troubleshooting**: when a `+gen` call fails, it now outputs the error description, error code, fix suggestion, and Request ID like `+chat` does (previously it just threw the raw JSON);
  without postpaid billing enabled (`401007` / `401008`) it directly suggests `thcli models activate <model>`; error descriptions follow the current language (Chinese / English).
  `thcli doctor model --id <model>` gains `--area` / `--alias`, and for +gen models appends pay-as-you-go diagnostics: the corresponding +gen api; checks along the request chain whether the model is offline (pre-offline models get a migration hint),
  whether the default endpoint named after the model is running (VIRTUAL / INACTIVE include the stop reason and how to recover), and whether it can be billed (remaining free quota or postpaid enabled — no more false "postpaid not enabled" reports when free quota exists);
  the local pay-as-you-go key (located the same way as +gen, via --area / --alias) is matched against the cloud one by its masked prefix/suffix (the plaintext is never read), checking whether it is enabled, whether its scope covers the model, and whether its quota is exhausted,
  then prints per-api `+gen` invocations and the steps to fix things (the command to widen a key's scope comes pre-filled with its current binding targets); non-+gen models keep the original output.
  When `+gen` reports key / scope / postpaid errors (401002 / 401006 / 401007 / 401008 / 403002), it appends the ready-to-run diagnostic command above.
  `401006` now explains "the key's accessible scope does not cover this model" (verified: the gateway returns 401006 for out-of-scope models), `401002` gains "key disabled",
  and `401001`'s fix command changed to `chat-config set` (the old `auth set --type` does not exist).
- **Vendor error codes**: error codes for PixVerse / Kling / Vidu / MiniMax / MiniMax H3 are collected per the "vendor error code reference" (including values the platform returns in vendor format),
  and `+gen` locates errors by vendor fields both at submission time (HTTP non-2xx, or 2xx with a vendor error body) and during generation (task failure),
  printing the vendor's original message, the error code explanation, a fix suggestion, and the Request ID (previously submission failures only dumped the raw JSON, and generation failures had no reason available);
  `+gen resource` (Kling elements / voices) is displayed the same way using the Kling error table.
  Gateway error parsing now also reads `upstream_code` / `upstream_status`, rate-limit `Retry-After`, and the Anthropic protocol's `reqid`.
  `thcli doctor error <code>` looks up vendor codes in addition to platform codes (same-value codes are listed across all vendors), and `--vendor <vendor>` lists everything collected for one vendor.
- **Generation**: `thcli +gen <apiId> --<field> <value>` — parameters are organized per api, and flag names are the official request-body field names; 33 apis in total,
  covering image, video, 3D, world-model, speech, and music generation from Hunyuan / Seedream / WAND / Vidu / Kling / PixVerse / MiniMax (pay-as-you-go).
  Subcommands: `apis [apiId]` (api list / full parameters of one api), `status <apiId> <taskId>`, `tasks`, `resource` (Kling elements / voices);
  `thcli +gen <apiId> --help` prints only that api's usage and parameters; `thcli +gen help <subcommand|apiId>` is equivalent.
  Any field can be overridden with `--param key=value` (string) / `key:=json` (JSON) or `--body <json|@file>`, with priority: api parameters < `--param` < `--body`;
  `--dry-run` prints only the final request. Async tasks are polled automatically and `--output` downloads results; sync apis print a "generating" hint before sending the request.
- Companion skills: generation skills `thcli-image` / `thcli-video` / `thcli-audio` / `thcli-world` (published with the repo's `skills/`).
- Async generation tasks submitted on this machine are recorded in `~/.thcli/gen-tasks.jsonl` (0600, no keys or result URLs); `+gen tasks` lists local tasks
  and auto-refreshes unfinished ones (up to 4 concurrent, skipping tasks submitted more than 24 hours ago) so you can recover task IDs;
  for local tasks, `+gen status <apiId> <taskId>` can omit `--model` and reuses the account / site / region from submission time.

### Changed

- `+chat --anthropic` no longer requires `--plan`: pay-as-you-go goes to `/v1/messages`; combined with `--plan` it still goes to `/plan/anthropic/v1/messages`.
- The data-plane auth header is unified to `Authorization: Bearer` (including the Anthropic protocol, which also sends `anthropic-version`); `x-api-key` is no longer sent.
  `+chat`, `+gen`, and `equip` verification share `core/data-plane.ts`.
- `+chat` / `+gen` gain `--verbose`: prints the actual request (URL, headers, body) and raw response to stderr, with keys masked and Base64 truncated.
- `+chat --json` (non-streaming): outputs the gateway's raw response (thinking / answer / usage all included) for scripts and agents to parse; combining it with `--stream` is an error (SSE cannot be stitched into complete JSON).
- `+chat` non-streaming requests time out after 120 seconds (`AbortSignal.timeout`) with a clear message on timeout; streaming has no overall deadline, so long answers are not killed prematurely.
- `+chat --input` is repeatable (multiple images / videos), supports video understanding (`video_url`) and public-URL passthrough;
  images on the Responses channel use the `input_image` structure required by the docs.
- `+chat --search` web search picks its encoding per protocol: Chat endpoints (pay-as-you-go chat and the `--plan` channel) use `web_search_options`,
  while the Responses endpoint uses `tools`.
- The error code table now includes `AuthFailure.UnauthorizedOperation`.

## [1.0.1] - 2026-10-14

### Added

- **Personal plans**: `thcli plan personal` (Universal / Hy Token Plan) — holding status, available models, plan details,
  usage trends (`usage tokens` / `usage credits`, `--range today|7day|30day` default 7day, or `--from/--to`;
  granularity follows the span automatically: <=3 days gives minute-level totals / input / output, longer spans give daily totals only),
  per-call records `records` (with RequestID), and shared API key view / reset.
  Plans / models / shared keys / call records all live under the tokenhub product, separated by the `product` parameter;
  usage trends use the `TpEPkg*` metrics from Cloud Monitor. Record timestamps are RFC3339 (`--from/--to` use the same format).
  Purchasing / renewing / upgrading / creating or deleting keys involves billing activation, so console links are printed.
- **One-command agent onboarding**: `thcli equip`. Two paths: `thcli equip install [tool...]` only installs the agent program locally
  (`npm install -g`) — no login, no channel / key / model selection, no config written (listed first in help); bare `thcli equip [tool...]`
  does the full setup — installs missing programs first, then writes the service URL, API key, and model list. Also `equip list` (supported tools and detection results) and
  `equip restore` (restores configs from the ledger).
  Writing configs is supported for Claude Code, Codex, CodeBuddy Code, OpenCode, OpenClaw, Kimi Code, Pi, WorkBuddy, and Kilo Code;
  Cursor, Cline, Roo Code, and Trae get their UI entry points and fields printed instead (per the official onboarding docs); the model list falls back from cloud API → official docs → built-in snapshot;
  configs are backed up before writing and restorable from the ledger. The agent's key comes from the cloud key list / creation / pasting or `--api-key`, entirely separate from thcli's local key;
  models are listed per the chosen key's binding scope with an interactive multi-select (the first is the default), and Claude Code's fable / opus / sonnet / haiku tiers are filled in the chosen order;
  during full setup, a missing agent is installed after confirmation via `npm install -g <package>` at the latest version (same as upstream, without touching the agent's own auto-update); installation is detected by `<command> --version` output;
  desktop apps like WorkBuddy get no config written when absent — the user is told to download and install first.
  Codex's key is written to `experimental_bearer_token` in `config.toml` (0600), with no environment variables and no shell rc changes.
  Codex also gets a model catalog containing only the chosen TokenHub models (`model_catalog_json`), so only those appear in the `/model` menu; after setup the Codex backend service (app-server daemon) restarts automatically so IDE plugins / desktop sessions pick up the new config.
  Kilo Code writes `~/.config/kilo/kilo.jsonc`; Pi also writes the default model (`settings.json`); UI-driven agents (Cursor, Cline, Roo Code, Trae) only print entry points and fields, without asking for write confirmation.
  If an agent's setup fails midway, every file written in that run is automatically restored; UI-driven agents only show a masked key until confirmed.
  Enterprise Pro model lists come from the region's `DescribeTokenPlanModelList` (online models only); Lite plans are `auto`.
- Companion skills (thcli-agent) published in the tokenhub-cli-skills repo.

### Changed

- `auth login` prints the current site and cloud API region along with the switching commands (`site use` / `profile set --region`) so you can verify you are on the right one.
- The control-plane client extracted a shared skeleton; both products now share the same credential refresh and call logging.

### Fixed

- **`+connect` missed Codex**: Codex's skills directory is now `~/.codex/skills` (respecting `CODEX_HOME`); injecting works once Codex is installed;
  re-running `+connect` backfills agents installed later without duplicating existing ones.
- **`plan models` returned no models**: switched to `DescribeTokenPlanModelList` (no arguments), outputting the fixed Pro model list
  (model ID / name / status / capability tags). **`--team-id` is no longer required** — the list is identical across all Pro plans and plan-independent;
  Lite plans only have Auto. A single key's accessible scope can still be configured with `plan key update --allowed-models`.

## [1.0.0]

### Added

- Initial open-source release.
- **Short command alias**: two equivalent commands, `thcli` and `th`; `th auth login` = `thcli auth login`.
- **Models**: list, search, side-by-side comparison, and pricing lookup.
- **API keys**: create, view, and adjust accessible scope and quotas.
- **Inference endpoints**: list, details, and postpaid billing toggle.
- **Chat**: text and multimodal inference with streaming output.
- **Usage**: statistics by model / endpoint / key, trend charts, and CSV export.
- **Monitoring**: service health metrics for text and non-text models.
- **Diagnostics**: `thcli doctor` checks credentials, endpoints, models, and plans, and explains error codes.
- **Agent Skills**: `thcli +connect` injects skills so local AI agents can drive the CLI in natural language.
- Bilingual UI (switch with `--lang` or `thcli lang`).
