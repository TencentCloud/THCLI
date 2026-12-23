[English](./CHANGELOG.en.md) | 简体中文

# Changelog

所有值得注意的变更记录于此文件。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### 新增

- **`+gen wand/vega-videos/tasks` 新增 5 个 WAND 视频模型**（白名单模型，需先联系开白）：`wand-vega-video-1.0-pro`、`wand-vega-video-1.5-pro`、`wand-vega-video-1.0-pro-fast`、`wand-vega-video-1.0-pro-mini`、`wand-vega-video-1.5-flash`。`wand-vega-video-1.0-lite` 保持原有行为。
  - 请求体：`content` 的 `text` 元素非必需（可只传参考素材），多个 `text` 按数组顺序拼接后上限 204800 字符；`resolution` 支持 480P / 720P（默认）/ 1080P / 2K / 4K；`duration` 1.0 系 4~15、1.5 系 4~30，或 `-1` 由模型决定。
  - `content` 新增 `type=draft_task`（正片，`draft_task.id` 为样片任务 ID，仅 1.5 Pro，须显式 `resolution=1080P` 或 `4K`，不可再传 text / 素材 / `duration` / `ratio` / `omni_reference_task_type`）。
  - `options` 新增 `draft`（样片模式，仅 1.5 Pro，须显式 `resolution=480P`）、`omni_reference_task_type`（`auto` / `reference` / `edit` / `extend`，仅 1.5 Pro / 1.5 Flash；`edit` 须含 `reference_video`、`ratio` 为 adaptive 或不传、`duration` 显式 `-1`；`extend` 须含 `reference_video`、`ratio` 为 adaptive 或不传）、`asset_group_id`（≤64 字节）、`audio_mode`（`auto` / `enable` / `disable`）、`output_format`（`mp4` / `mov`）。
  - 本地校验：首尾帧与参考素材不可混用；不可仅传尾帧；1.0 Pro / Pro Fast / Pro Mini 不可仅输入参考音频；`options.draft=true` 不可与 `type=draft_task` 同传。

### 变更

- **受开白控制的模型不再出现在清单与帮助里**：`+gen apis`（含 `--json`）、`+gen <接口> --help`、以及「请用 `--model` 指定」「模型不在接口支持范围」这类报错只列公开模型；只服务这些模型的参数（如 `options.draft` / `omni_reference_task_type` / `asset_group_id` / `audio_mode` / `output_format`、`content[].type` 的 `draft_task`）同样默认隐藏，参数不适用时的报错也不再列出其模型 ID。
  **不影响可用性**：显式 `--model <模型ID>` 照常提交与校验，能否调用由服务端按开通结果裁决。需要查看完整清单时加 `--all`，或设环境变量 `THCLI_SHOW_ALL_MODELS=1`。
- `+gen wand/vega-videos/tasks` 现支持多个模型，调用须显式传 `--model`；原 1.0-lite 用户请加 `--model wand-vega-video-1.0-lite`。

## [1.0.4]

### 新增

- **媒体处理工具**：新增 `+tool` 命令组，对图片 / 视频 / 音频做 AI 处理（图片超分/抠图/扩图/擦除，视频转码/大模型增强/插帧/色彩增强/擦除/隐私打码/翻译配音，音频降噪/人声分离）。**默认异步**（提交后立即返回 `task_id` 与 `request_id`，任务耗时可能很长）；加 `--wait` 则同步轮询到终态并打印结果；`+tool task <tool_id> <task_id>` 查询任务。
- **工具目录**：新增 `tools` 命令组，对齐 `models` 的 `list`、`get`、`pricing`、`search`、`compare`、`free` 和 `activate`。默认只查工具，无需 `--type Tool`；提交任务和查看调用参数仍使用 `+tool`。
- 详见 [docs/media-tools.md](./docs/media-tools.md)。

## [1.0.3] - 2026-12-01

### 生成

- **新增接口（现共 42 个，1.0.2 为 33 个）**：HiDream 文生图 / 自然语言改图 `wand/hidream-image/images/generations|edits`（同步）；MiniMax 生图 / 改图 `wand/minimax-image/generation|edits`（`minimax-image-h3` / `-highspeed`）；Kling 生图 v4 `wand/kling-image/image-generation`（`kling-image-v4`，单图 / 组图）与长图 `wand/kling-image/long-image-generation`（`kling-image-v4-long`，电商详情页 / 网页设计），提交路径为 `/v1/wand/kling/image-generation|long-image-generation`；WAND 白模视频 `wand/videos/previs`（`wand-vega-previs-1.0-pro|flash|lite`，产出视频，pro / flash 另附 Blender 工程与预演描述）；另有下文的 Mureka 三接口与 Tenlai 异步语音识别。
- **新增模型**：`kling-video-v4`（文生 / 图生 / 全能，支持 4K 与 `settings.dynamic_range` HDR）、`kling-video-v4-flash`、`seedream-image-v5.5`、`minimax-video-h3-highspeed` / `minimax-video-h3-lite`、`pixverse-video-v6.0-max`（仅文生 / 图生）。
- **`+gen wand/vega-videos/tasks`（WAND 视频）`content` 素材放宽**：`image_url` / `audio_url` 支持本地文件，自动编码为 data URL（实测上游接受：image 出片、audio 解码并校验时长 2000~15000 ms）；`video_url` 实测被上游明确拒绝（400："video_url does not support inline base64; use a public URL"），维持仅公网 URL；裸 Base64（无 `data:` 前缀）提交即 400。
- **Kling v4 参考视频放开本地文件**：`feature_video` 等视频素材支持本地 mp4/mov（≤75MB，自动编码为 data URL）；URL 视频 ≤300MB 由服务端校验（移除原「视频仅 URL」本地拦截）。
- **Mureka 音乐三能力拆分**：`wand/mureka-music` 按接口区分——`generation` 歌词成曲（`--lyrics` 必填、风格提示词 ≤1024）、`easy-generation` 提示词成曲（`--prompt` 必填 ≤2000，`--styles` 13 风格枚举挪到此接口）、`instrumental-generation` 纯音乐（`--prompt` 必填 ≤1024）。`--n` 取值 1~3、默认 1，**按生成首数计费**。
- **Tenlai 异步语音识别**：`tenlai/asrproxy/create_rec_task`（`tenlai-asr-v1.0`），`--input-url` 与 `--data`（本地音频转 Base64）二选一；任务 ID 为数字、查询走 POST body（与 `wand/asrproxy` 的 GET 不同），转写正文与音频时长进结果元数据。
- **MiniMax TTS 流式合成 `--stream`**：SSE 分段响应由 CLI 拼接为完整音频文件（建议输入超过 5000 字符时开启）；流式仅支持 hex 输出，`--output-format url` 与 `--stream` 同用本地拦；末段缺 `audio_format` 时按请求体 `audio_setting.format` 回填保证 MIME 正确。接口参数默认值支持函数形式（如 `stream=true` 时不再注入 `output_format=url`）。
- **MiniMax 声音复刻补 `--file-id` 通道**：`--audio-url` / `--audio-data` / `--file-id` 三选一（`--file-id` 为文件上传接口获取的 ID）。（修复：三者同传原先会同时外发到复刻接口，现恢复本地互斥校验。）
- **MiniMax 生图面积档位改用 `--image-area`**：`wand/minimax-image/generation|edits` 的请求体字段 `area` 与 Key 地域 `--area` 同名，原先只能经 `--param area=…` 传值；现挂专属 flag `--image-area <1K|2K|4K>`（请求体字段仍为 `area`），`--area` 只表示 Key 地域。注册表测试保证接口字段 flag 不再与运行时 / 全局选项同名。
- **下线混元生图 v3**：`hy-image-v3` 已从平台下线，移除接口 `wand/hunyuan-image/v3-generation`；混元生图请用 `wand/hunyuan-image/v35-generation`（`hy-image-v3.5-preview`）。
- **下线 Seedream 5.0 Lite**：`seedream-image-v5.0-lite` 已从平台下线，`wand/si-image/generation` 移除该模型及其专属字段 `--sequential-image-generation` / `--sequential-image-generation-options`（组图）与 `--tools`（联网搜索）；参考图上限统一为 10 张。组图可改用 `kling-image-v4`（`settings.result_type=series`）或 `kling-image-v3-omni`（`--result-type series`）。

### 修复

- **`+gen wand/asrproxy/sync_transcribe` 的 `data` 补大小上限**：≤75MB（原实现无任何限制）；`input_url` 描述补 ≤100MB / ≤30 分钟。
- **Kling 图生视频素材按模型白名单校验（对齐调用指南）**：`kling-video-v3-turbo` 仅首帧（尾帧 / element 本地拦截），element 仅 V3、voice 仅 V2.6。
- **Vidu `subjects[].videos` 仅 q2-pro**：非 q2-pro 模型本地先拦。
- **`IMAGE_MIME` 补 tiff/tif/heic/heif 映射**：Seedream 本地 tiff/heic/heif 文件原被误拒（白名单声明了格式但 MIME 表缺条目）。
- **world2-panorama 参数改名 `images[]` → `image_url`**（单值、仅 URL；对齐 TokenPlan 表格与 world2-scene 姊妹接口）。
- **WAND_IMAGE（vega 生图）`input` 描述补 0~10 张上限**（原为全库唯一未写张数的参考图参数）。
- **任务状态补 `expired` / `timeouted` 终态**：MiniMax H3 任务过期（`task.status=expired`）原按未知状态当作 running 一直轮询到超时，现归为 failed。
- **MiniMax H3 / WAND 生视频 `content` 结构本地校验**：H3 须且仅 1 个非空 text、多模态参考生不可仅输入音频；WAND 至少 1 个非空 text、`image_url` / `video_url` / `audio_url` 元素须带与类型匹配的 `role`；两者素材元素的 `<type>.url` 不可为空（原先均到上游才 400）。
- **MiniMax 同步语音合成 `text` 上限对齐文档「< 10000」**：恰好 10000 字符原被本地放行，现上限 9999。
- **b64_json 图片结果按文件头识别格式并以正确扩展名落盘**：MiniMax 生图 / Seedream 的 `data:image/*` 结果 MIME 以实际字节为准（响应未带或误带 `output_format` 时不再臆测），`--output` 落盘由 `.bin` 改为 `.png` / `.jpg` / `.webp` / `.gif`。
- **超时 / 中断指引里的重试命令不再回显明文凭证**：`--api-key` / `--secret-id` / `--secret-key`（含 `=` 写法）的值替换为 `<API_KEY>` 等占位符；含 shell 元字符的参数一并加引号。
- **`+gen` 识别接口 ID 时跳过选项值**：`thcli +gen --model X <接口> --prompt …` 原把 `X` 当接口 ID，导致接口字段 flag 未挂载、报「--prompt 必填」。
- **`--retry 0` 可用**：帮助写明 0 = 不重试，但原校验要求正数；现收非负整数，且 `--dry-run` 下同样校验。
- **收 Base64 的媒体字段遇到不存在的本地路径本地拦截**：如 `--images '["./typo.png"]'` 原被当字符串原样发给上游，现提示文件不存在（URL / 裸 Base64 不受影响）。
- **`--json` / `--lang` 等全局选项可写在 `+gen <接口>` 之后**：原报 unknown option（全局选项此前只补到叶子命令，`+gen` 主命令带子命令而漏挂）。
- **提交失败指引不再一律断言「未提交」**：只有连接建立前失败（DNS / 拒绝连接 / 不可达 / TLS 证书）才提示可安全重试；同步接口超时或连接中断改为提示「可能已生成并计费」，异步接口提示先 `+gen tasks` 确认；`resource create` 同理提示可能产生重复资源。响应体读到一半断开也归入网络错误。
- **内联数据结果不再丢失**：未指定 `--output` 时，data URL 结果（hex 音频 / b64 图片）自动存到 `./thcli-output/` 并提示；「链接约 12 小时失效」提示只在存在未下载的远程地址时出现。
- **下载失败不影响任务记录**：终态先写入本地记录再下载；下载失败时报错附结果地址与可复制的重下命令。
- **任务记录补 Key 别名与 contents 类提示词**：`--alias` 记入 `gen-tasks.jsonl`，`+gen status` / `+gen tasks` 未显式给 `--alias` 时沿用提交时的别名（`--api-key` 临时 Key 不记）；`contents` / `content` / `messages` 接口的提示词取文本块，不再为空；`tasks --json` 增加 `Alias`。
- **`+gen status --output` 不带 `--wait` 且任务未结束时提示**：原静默忽略；现说明未下载并给出 `--wait --output` 命令。
- **`+gen tasks` 刷新单次查询超时 20 秒**：原沿用 30 分钟宽超时，某个地域网络不通会把列表卡住。
- **Kling 图生视频补 `settings.dynamic_range`**：v4 的 HDR 原被本地报「未知字段」（文生 / 全能已支持）；同时补 v4 图片单张 ≤30MB 本地校验（原按族级 50MB 放行）。
- **MiniMax H3 `extra.prompt_expansion_mode` 非 h3-max 不再本地拦截**：调用指南写明其他模型传入会被忽略。
- **白模视频失败原因读取 `error_message`**：原任务失败只显示通用文案。
- **同步语音识别 `--input-url` 与 `--data` 可同时传**：调用指南写明同时传以 `data` 为准，原本地报「只能传一个」；两者仍须至少传一个。同传时请求体只保留 `data`（不再把 `input_url` 一并发出去），并打印「以 --data 为准、已忽略 --input-url」提示；`--json --dry-run` 的输出带 `Notice` 字段。
- **语音识别 `--source` 改收 `zh` / `en` 等语种代码**：原本地只放行 WAND 语言表里的地区代码（`zh-CN` / `en-US` …），调用指南写法 `zh` 被拦；实测 `wand-asr-v1` 传 `zh-CN` / `en-US` 上游报 502001，`zh` / `en` 两个模型均可用。现不再本地限定取值。
- **hex 音频结果在未声明格式时按文件头识别**：MiniMax 音乐响应不带格式，`audio_setting.format=wav` / `pcm` 的结果原被存成 `.mp3`；复刻 / 设计的试听音频同样受益。
- **移除 Vidu `--wm-position`**：调用指南写明 TokenHub 不支持该参数。
- **移除混元生视频的 8192 字符提示词本地上限**：调用指南未给出该上限。

## [1.0.2] - 2026-10-28

### 新增

- **+gen 排障**：`+gen` 调用失败时与 `+chat` 一样输出错误说明、错误码、修复建议与 Request ID（原来只抛原始 JSON），
  未开后付费（`401007` / `401008`）直接提示 `thcli models activate <本次模型>`；错误说明按当前语言取中 / 英文。
  `thcli doctor model --id <模型>` 新增 `--area` / `--alias`，对 +gen 模型追加按量调用诊断：对应的 +gen 接口；沿请求链路查模型是否下线（预下线提示迁移）、
  与模型同名的默认接入点是否运行（VIRTUAL / INACTIVE 带停止原因给出恢复办法）、能否计费（剩余免费额度或已开后付费，有免费额度时不再误报未开后付费）；
  本地按量 Key（与 +gen 同样按 --area / --alias 定位）按打码前后缀对上云端那把（不取明文），检查启用状态、范围是否含该模型、额度是否用完，
  给出逐接口的 `+gen` 写法与补齐步骤（扩大 Key 范围的命令直接带齐现有绑定目标）；非 +gen 模型保持原有输出。
  `+gen` 报 Key、范围、后付费类错误（401002 / 401006 / 401007 / 401008 / 403002）时附一行可直接执行的上述诊断命令。
  `401006` 的说明补上「Key 的可访问范围不含该模型」（实测网关对范围外模型返回 401006），`401002` 补上「Key 已停用」，
  `401001` 的修复命令改为 `chat-config set`（原 `auth set --type` 不存在）。
- **厂商错误码**：按《厂商错误码说明》收录 PixVerse / Kling / Vidu / MiniMax / MiniMax H3 的错误码（含平台侧按厂商格式返回的值），
  `+gen` 在提交期（HTTP 非 2xx，或 2xx 但响应是厂商错误格式）与生成期（任务失败）都按厂商字段定位错误，
  输出厂商原文、厂商错误码说明、修复建议与 Request ID（此前提交失败只打原始 JSON、生成期失败拿不到原因）；
  `+gen resource`（Kling 主体 / 音色）同样按 Kling 错误码表展示。
  网关错误补读 `upstream_code` / `upstream_status`、限流的 `Retry-After`、Anthropic 协议的 `reqid`。
  `thcli doctor error <码>` 在平台码之外也查厂商码（同值码跨厂商全部列出），`--vendor <厂商>` 列出某厂商全部收录。
- **生成**：`thcli +gen <接口ID> --<字段> <值>`，参数按接口组织、flag 名即官方请求体字段名；共 33 个接口，
  覆盖混元 / Seedream / WAND / Vidu / Kling / PixVerse / MiniMax 的生图、生视频、3D、世界模型与语音、音乐（按量计费）。
  子命令：`apis [接口ID]`（接口列表 / 单接口完整参数）、`status <接口ID> <任务ID>`、`tasks`、`resource`（Kling 主体 / 音色）；
  `thcli +gen <接口ID> --help` 只输出该接口的用法与参数，`thcli +gen help <子命令|接口ID>` 同义。
  任意字段都可用 `--param key=value`（字符串）/ `key:=json`（JSON）或 `--body <json|@文件>` 覆盖，优先级：接口参数 < `--param` < `--body`；
  `--dry-run` 只打印最终请求。异步任务自动轮询，`--output` 下载结果；同步接口发请求前打印"正在生成"提示。
- 配套 skills：生成类 `thcli-image` / `thcli-video` / `thcli-audio` / `thcli-world`（随仓库 `skills/` 发布）。
- 本机提交过的异步生成任务记在 `~/.thcli/gen-tasks.jsonl`（0600，不含 Key 与结果地址）；`+gen tasks` 列出本机任务
  并自动刷新未完成的状态（最多 4 个并发，跳过提交超过 24 小时的），用来找回任务 ID；
  `+gen status <接口ID> <任务ID>` 对本机任务可省 `--model`，并沿用提交时的账号 / 站点 / 地域。

### 变更

- `+chat --anthropic` 不再要求 `--plan`：按量走 `/v1/messages`，与 `--plan` 同用仍走 `/plan/anthropic/v1/messages`。
- 数据面鉴权头统一为 `Authorization: Bearer`（含 Anthropic 协议，另带 `anthropic-version`），不再发 `x-api-key`。
  `+chat`、`+gen`、`equip` 验证共用 `core/data-plane.ts`。
- `+chat` / `+gen` 新增 `--verbose`：把实际请求（URL、请求头、请求体）与原始响应打到 stderr，Key 打码、Base64 截断。
- `+chat --json`（非流式）：输出网关原始响应（思考内容 / 回答 / usage 都在内），便于脚本与 Agent 解析；与 `--stream` 同用会报错（SSE 拼不出完整 JSON）。
- `+chat` 非流式请求超时 120 秒（`AbortSignal.timeout`），超时给出明确提示；流式不设总时限，避免误杀长回答。
- `+chat --input` 可重复（多图 / 多视频），支持视频理解（`video_url`）与公网 URL 透传；
  Responses 通道的图片改为文档规定的 `input_image` 结构。
- `+chat --search` 的联网搜索按协议选写法：Chat 端点（按量 chat 与 `--plan` 套餐通道）用 `web_search_options`，
  Responses 端点用 `tools`。
- 错误码表收录 `AuthFailure.UnauthorizedOperation`。

## [1.0.1] - 2026-10-14

### 新增

- **个人版套餐**：`thcli plan personal`（通用 / Hy Token Plan）——持有状态、可用模型、套餐详情、
  用量趋势（`usage tokens` / `usage credits`，`--range today|7day|30day` 默认 7day，或 `--from/--to`；
  粒度随跨度自动：≤3 天出分钟级总量 / 输入 / 输出，更长按日只出总量）、
  逐次调用明细 `records`（含 RequestID），共享 API Key 的查看 / 重置。
  套餐 / 模型 / 共享 Key / 调用明细都在 tokenhub 产品下，按 `product` 参数区分系列；
  用量趋势走云监控的 `TpEPkg*` 指标。调用明细时间为 RFC3339（`--from/--to` 同格式）。
  购买 / 续费 / 升配 / 建删 Key 涉及开通购买，打印控制台链接。
- **Agent 一键接入**：`thcli equip`。两条路径：`thcli equip install [tool...]` 只把 Agent 程序装到本机
  （`npm install -g`），不登录、不选通道 / Key / 模型、不写任何配置（help 里排在最前）；裸 `thcli equip [tool...]`
  完整接入——缺程序的先装，再写服务地址、API Key、模型列表。另有 `equip list`（支持的工具与检测结果）、
  `equip restore`（按台账还原配置）。
  支持 Claude Code、Codex、CodeBuddy Code、OpenCode、OpenClaw、Kimi Code、Pi、WorkBuddy、Kilo Code 写配置，
  Cursor、Cline、Roo Code、Trae 打印界面入口与填写项（按官方接入文档）；模型列表按云 API → 官方文档 → 内置快照回退；
  写前备份、台账可还原。Agent 用的 Key 从云端列表选择 / 新建 / 粘贴或 `--api-key` 传入，与 thcli 本地 Key 互不相干；
  模型按所选 Key 的绑定范围列出，交互多选（第一个为默认），Claude Code 的 fable / opus / sonnet / haiku 档位按所选顺序填写；
  完整接入时所选 Agent 未安装会询问后用 `npm install -g <包名>` 安装最新版（与官方一致，不改 Agent 自己的自动更新）；是否已安装以 `<命令> --version` 的输出判断；
  WorkBuddy 等桌面应用未安装时不写配置，提示先下载安装再接入。
  Codex 的 Key 写在 `config.toml` 的 `experimental_bearer_token`（0600），不设环境变量、不改 shell rc。
  Codex 另写一份只含所选 TokenHub 模型的模型目录（`model_catalog_json`），`/model` 菜单里只出现这些模型；接入后自动重启 Codex 后台服务（app-server daemon），IDE 插件 / 桌面端新会话即用新配置。
  Kilo Code 写 `~/.config/kilo/kilo.jsonc`；Pi 同时写默认模型（`settings.json`）；界面型 Agent（Cursor、Cline、Roo Code、Trae）只打印入口与填写项，不问写入确认。
  某个 Agent 写到一半失败时，本次写过的文件自动恢复原样；界面型 Agent 只显示打码 Key，确认后才显示完整 Key。
  企业专业版的模型取自所在地域的 `DescribeTokenPlanModelList`（只含在线模型），轻享版为 `auto`。
- 配套 skills（thcli-agent）在 tokenhub-cli-skills 仓库发布。

### 变更

- `auth login` 会打印当前站点与云 API 地域，并给出切换命令（`site use` / `profile set --region`），便于登录时核对是否站错了。
- 管控面客户端抽出公共骨架，两个产品共用同一套凭证刷新与调用日志。

### 修复

- **`+connect` 漏掉 Codex**：Codex 的 skills 目录改为 `~/.codex/skills`（尊重 `CODEX_HOME`），装了 Codex 即可注入；
  重复执行 `+connect` 会为之后新装的 Agent 补注入，已注入的不重复。
- **`plan models` 取不到模型**：改用 `DescribeTokenPlanModelList`（无参），输出专业版固定模型清单
  （模型 ID / 名称 / 状态 / 能力标签）。**不再要求 `--team-id`**——该清单所有专业版套餐一致，与套餐无关；
  轻享版只有 Auto。单把 Key 的可用范围仍可用 `plan key update --allowed-models` 配置。

## [1.0.0]

### 新增

- 首次开源发布。
- **短命令别名**：提供 `thcli` 与 `th` 两个等价命令，`th auth login` = `thcli auth login`。
- **模型**：列表、搜索、横向对比、价格查询。
- **API 密钥**：创建、查看、调整可访问范围与额度。
- **在线推理服务**：列表、详情、后付费开关。
- **对话**：文本与多模态推理，支持流式输出。
- **用量**：按模型 / 服务 / 密钥维度统计，趋势图，导出 CSV。
- **监控**：文本与非文本模型的服务健康度指标。
- **诊断**：`thcli doctor` 检查凭证、服务、模型、套餐，并解释错误码。
- **Agent Skills**：`thcli +connect` 注入 skills，让本地 AI Agent 用自然语言
  驱动 CLI。
- 中英双语界面（`--lang` 或 `thcli lang` 切换）。
