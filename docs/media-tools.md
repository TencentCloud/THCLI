[English](./media-tools.en.md) | 简体中文

# 媒体处理工具（`tools` / `+tool`）

通过 TokenHub 网关的媒体处理接口，对**图片 / 视频 / 音频**做 AI 处理：超分、抠图、扩图、擦除、转码、增强、插帧、打码、翻译配音、降噪、人声分离等。

| 命令 | 用途 |
|---|---|
| `tools list` / `tools get --id <tool_id>` | 查询当前工具目录，查看规格与价格 |
| `tools pricing` / `tools search [需求]` / `tools compare <id1,id2>` | 查询价格、按需求搜索、对比工具 |
| `tools free <id或all>` / `tools activate <id或all>` | 领取免费额度或开启按量付费；建议先用 `--dry-run` 预览 |
| `+tool <tool_id> …` / `+tool task <tool_id> <task_id>` | 提交媒体任务或查询结果 |

`tools` 走管控面，默认只查询工具目录，无需 `--type Tool`。`list` 和 `pricing` 支持 `--ids`、`--names`、`--tags`、`--limit`、`--offset`，加 `--json` 可查看结构化结果。是否能领取免费额度或开通计费，以服务端为准。`+tool` 走数据面；本机可调用的子命令和参数以 `thcli +tool --help` 为准。

---

## 1. 快速上手

```shell
# 1. 查询工具目录（加 --json 获取结构化结果）
thcli tools list

# 2. 准备数据面 API Key
thcli key create --name mykey --scope all       # 在云端创建一把 Key
thcli chat-config set --value <明文>             # 存到本机，供 +chat / +tool 调用

# 3. 提交任务（默认异步，立即返回 task_id）
thcli +tool image-cutout https://example.com/a.png --version 1.0-flash

# 4. 取结果
thcli +tool task image-cutout <task_id>
```

> `+tool` 与 `+chat` 用的是**同一把数据面 API Key**（本地存在 `chat-config`）。
> 若你已为 `+chat` 配过，第 2 步可跳过。

输入地址可以是公网 `http(s)` URL 或 base64 data URL（如 `data:image/png;base64,...`）。HTTP(S) 地址须能被网关公网访问。音频工具的位置参数对应 `audio_url`；处理视频音轨用 `--video-url`，两者同时指定时只发送视频地址。音频工具用 base64 时须使用音频 MIME 类型。

---

## 2. 异步（默认）与同步等待

Tool 接口本身**全是异步任务**（提交 → 轮询）。媒体任务耗时可能很长（视频 / 音频几小时都可能），
所以 CLI **默认不帮你等**——提交后立即返回 `task_id`，由你决定何时取结果。

### 异步（默认）

```shell
thcli +tool image-erase-1.0 https://example.com/a.png --prompt "擦除右下角的文字"
```

```
已提交: task_id=221073-ProcessImageAsync-xxx          ← stderr（任何模式都会打，见下）
已创建任务
  task_id:    221073-ProcessImageAsync-xxx
  request_id: 8f3a...                                  ← stdout

查询：thcli +tool task image-erase-1.0 221073-ProcessImageAsync-xxx
```

> **提交成功后，`task_id` 会无条件打到 stderr**（含 `--json` 模式）。这样即使进程随后
> 被外部超时杀掉、或你只捕获了 stdout，也能从 stderr 找回 `task_id`，任务不会变成
> 「在跑、扣了额度、却查不到」的孤儿。Agent 尤其应当捕获 stderr。

### 同步等待（`--wait`）

想一条命令直接拿结果时加 `--wait`：提交后 CLI 内部轮询到终态，打印结果地址。

```shell
thcli +tool image-super-resolution https://example.com/a.png --mode percent --percent 2 --wait
```

`--timeout` 从成功提交任务后开始计时，是整个轮询阶段的等待上限，包含查询请求、读取响应和轮询休眠，不包含提交请求本身。到期后中止当前查询并以退出码 `1` 停止等待，不再发起新的查询。远端媒体任务不会被取消，仍可用 `+tool task <tool_id> <task_id>` 查看结果。

> **Agent 慎用 `--wait`**：请把 `--timeout` 设为小于 shell/agent 的单命令超时，并为提交请求预留时间；保留 stderr 中的 `task_id`，以便进程被中断后继续查询。

### 查询任务

```shell
thcli +tool task <tool_id> <task_id>
```

只查**一次快照**、不轮询，打印当前状态（可能仍是 `in_progress`）；已完成则同时给出结果地址。`<tool_id>` 用提交时那个（同一工具的任务查询路径不同）。要一次拿到终态结果用提交时的 `--wait`。

---

## 3. 通用选项

所有工具都支持：

| 选项 | 说明 |
|---|---|
| `--wait` | 同步等待：提交后轮询到终态并打印结果（**默认异步，只提交**） |
| `--interval <sec>` | 轮询间隔，默认 `3`；休眠不超过剩余轮询时间 |
| `--timeout <sec>` | 提交成功后的整体轮询等待上限（秒，含查询、读响应和休眠，不含提交请求），**仅 `--wait` 生效**。默认图片 `600` / 视频音频 `1800` |
| `--alias <alias>` | API Key 别名，默认 `default` |
| `--area <area>` | 地域，默认 `gz` |
| `--api-key <key>` | 临时指定 API Key（默认取本地 chat-config） |

全局选项（`--json` / `--profile` / `--site` / `--region` / `--lang` 等）在所有命令上都可用，见主 README。

---

## 4. 工具清单

### 图片工具（`image-*`）

| tool_id | 能力 | 必填参数 |
|---|---|---|
| `image-super-resolution` | 图片超分（放大 / 高清化） | 场景相关，见下 |
| `image-outpainting` | AI 扩图（换宽高比 / 补画布） | 宽高，或单边搭配 `--aspect-ratio` |
| `image-cutout` | AI 抠图（去背景，输出透明底） | `--version` |
| `image-erase-1.0` | 图片擦除 | `--prompt` |
| `image-repair` | 图片修复 | 无 |
| `image-beauty-1.0` | 图片美颜 | `--prompt` |

图片工具都可用 `--media-name`、`--class-id`、`--expire-time` 设置输出媒资，对应请求中的 `output_config`。不传则不发送该对象；过期时间使用 ISO 8601。

### 视频工具（`video-*`）

| tool_id | 能力 | 必填参数 |
|---|---|---|
| `video-transcode` | 极速高清转码 / 压缩 | 无 |
| `video-enhance-premium` | 大模型增强（生成式画质增强） | 无 |
| `video-interpolate-frames` | 插帧（补帧到目标帧率） | `--fps` |
| `video-enhance-color` | 色彩增强（调色） | 无 |
| `video-erase` | 擦除（去字幕等） | 无 |
| `video-privacy-mask` | 隐私打码（人脸 / 车牌模糊） | 无 |
| `dubbing` | AI 翻译配音 | `--dst-language` |

### 音频工具（`audio-*`）

| tool_id | 能力 | 必填参数 |
|---|---|---|
| `audio-denoise` | 降噪 | 无 |
| `audio-separate` | 人声背景声分离 | `--track` |

> 图片增强（`image-enhance`）当前网关**未上线**。

> 各工具的参数说明以 `thcli +tool <tool_id> --help` 为准；名称、描述与价格见 `thcli tools get --id <tool_id>`。

---

## 5. 各工具参数

### 5.1 图片超分 `image-super-resolution`

按场景组合 `--mode` 与尺寸参数：

| 场景 | 参数 |
|---|---|
| 按倍率 | `--mode percent --percent 2`（放大 2 倍） |
| 指定分辨率 | `--mode fixed`，尺寸用 `--width` / `--height`（精确宽高），或用 `--long-side` / `--short-side`（约束单边，另一边等比缩放） |
| 自适应 | `--mode aspect --short-side 1440` |

```shell
thcli +tool image-super-resolution https://example.com/a.png --mode percent --percent 2
thcli +tool image-super-resolution https://example.com/a.png --mode fixed --width 1920 --height 1080
```

- `--type`：`standard` / `super` / `ultra`（默认）/ `fidelity_v2`。
- 尺寸参数范围为 1～10240 像素；指定 `--percent` 时至少为 1。

### 5.2 图片扩图 `image-outpainting`

必须提供宽高，或任选一边搭配宽高比。宽高各为 128～4096 像素；两边都指定时短边不能超过 2048，此时不使用宽高比。

```shell
thcli +tool image-outpainting https://example.com/a.png --width 1280 --height 720
thcli +tool image-outpainting https://example.com/a.png --aspect-ratio 16:9 --width 1280
```

- `--aspect-ratio`：`1:1` `3:2` `2:3` `3:4` `4:3` `4:5` `5:4` `9:16` `16:9` `21:9`

### 5.3 图片抠图 `image-cutout`

```shell
thcli +tool image-cutout https://example.com/a.png --version 1.0-flash
```

`--version` 必填，仅接受 `1.0-lite`（速度优先）或 `1.0-flash`（兼顾质量与速度）。

### 5.4 图片擦除 `image-erase-1.0`

```shell
thcli +tool image-erase-1.0 https://example.com/a.png --prompt "擦除右下角的文字"
```

`--prompt` 必填，描述要擦除的内容。任务失败后，先查看原因，不要直接重试相同请求。

### 图片修复 `image-repair` 和美颜 `image-beauty-1.0`

`image-repair` 无专用参数；`image-beauty-1.0` 必须用 `--prompt` 描述美颜要求。

```shell
thcli +tool image-repair https://example.com/a.png
thcli +tool image-beauty-1.0 https://example.com/a.png --prompt "均匀肤色，保留自然纹理"
```

### 5.5 视频转码 `video-transcode`

```shell
thcli +tool video-transcode https://example.com/a.mp4 --codec H265
thcli +tool video-transcode https://example.com/a.mp4 --resolution 1920x1080 --compress-type ultra_compress
thcli +tool video-transcode https://example.com/a.mp4 --remove-audio
```

输出分辨率 `--resolution` 格式为 `宽x高`（各边 128～8192 像素），`--max-video-bitrate` 为 128～35000 kbps。`ultra_compress` 额外计费，且指定输出分辨率时短边须大于 480 像素。

| 帧率参数 | 取值与说明 |
|---|---|
| `--fps` | 正整数；不传则使用源帧率。带 `--fps-denominator` 时作为分子 |
| `--fps-denominator` | 可选的正整数分母；指定时须同时提供 `--fps` |

不传分母时，`--fps` 为 1～120 的整数；传分母时，实际帧率 `fps / fps_denominator` 须在 1～120 之间，分子可大于 120。两项原样发送，未指定的字段不补发。

```shell
thcli +tool video-transcode https://example.com/a.mp4 --fps 30000 --fps-denominator 1001
```

封装与编码矩阵适用于 `video-transcode`、`video-enhance-premium`、`video-interpolate-frames`、`video-enhance-color`。`--container` 和 `--codec` 均不区分大小写。未指定封装时默认 `MP4`；未指定编码时，`WEBM` 默认 `VP9`，其他封装默认 `H264`。缺省值由服务端应用，CLI 不补发。不支持的组合会在提交前报 `InvalidParameterValue.Codec`。

| `--container` | 可选 `--codec` |
|---|---|
| `MP4` | `H264`、`H265`、`AV1` |
| `FLV` | `H264`、`H265` |
| `HLS` | `H264`、`H265` |
| `MOV` | `H264`、`H265` |
| `TS` | `H264`、`H265` |
| `WEBM` | `AV1`、`VP8`、`VP9` |
| `MKV` | `H264`、`H265`、`AV1`、`VP8`、`VP9` |
| `MXF` | `H264`、`MPEG2`、`H264_INTRA` |

### 5.6 视频大模型增强 `video-enhance-premium`

```shell
thcli +tool video-enhance-premium https://example.com/a.mp4 --level Standard
```

输出规格可选，帧率默认 30；`--level` 仅支持 `Standard`，不传也使用这一档。`--fps` 为正整数；可搭配正整数 `--fps-denominator` 指定分数帧率，实际帧率须为 1～120。传分母时须同时传 `--fps`，不传分母时按整数帧率处理。

### 5.7 视频插帧 `video-interpolate-frames`

```shell
thcli +tool video-interpolate-frames https://example.com/a.mp4 --fps 60
thcli +tool video-interpolate-frames https://example.com/a.mp4 --fps 30000 --fps-denominator 1001
```

- `--fps`（**必填**）：正整数目标帧率；搭配分母时作为分子。
- `--fps-denominator`：可选的正整数分母。不传时 `--fps` 须为 1～120；传入时 `fps / fps_denominator` 须在 1～120 之间。
- 其他输出规格可选；指定 `--resolution` 时短边不能超过 2160。

### 5.8 视频色彩增强 `video-enhance-color`

```shell
thcli +tool video-enhance-color https://example.com/a.mp4 --level Strong
```

参数均可选：输出规格 + `--level`（`Weak`（默认，不传即此）/ `Normal` / `Strong`）。`--fps` 不传则使用源帧率；可搭配正整数 `--fps-denominator` 指定分数帧率，实际帧率须为 1～120。传分母时须同时传正整数 `--fps`，不传分母时按整数帧率处理。

### 5.9 视频擦除 `video-erase`

```shell
thcli +tool video-erase https://example.com/a.mp4 --version 1.0-premium
```

- `--version`：`1.0-lite`（默认，只擦字幕）/ `1.0-premium`（大模型自动识别）。

### 5.10 视频隐私打码 `video-privacy-mask`

```shell
thcli +tool video-privacy-mask https://example.com/a.mp4 --target FacePlate --effect Mosaic
```

- `--target`：`Face`（默认，仅人脸）/ `FacePlate`（人脸+车牌）
- `--effect`：`Blur`（默认）/ `Mosaic`

### 5.11 AI 翻译配音 `dubbing`

```shell
thcli +tool dubbing https://example.com/a.mp4 --dst-language en
```

`--dst-language` **必填**，传入下表所列的目标语言代码，例如 `ja` 或 `pt-BR`。源语言自动识别，配音模型使用默认档。

| 配音语种 | 代码 |
|---|---|
| 南非荷兰语 (Afrikaans) | `af` |
| 阿拉伯语 (Arabic) | `ar` |
| 埃及阿语 (Egyptian Arabic) | `ar-EG` |
| 亚美尼亚语 (Armenian) | `hy` |
| 阿塞拜疆语 (Azerbaijani) | `az` |
| 波斯尼亚语 (Bosnian) | `bs` |
| 保加利亚语 (Bulgarian) | `bg` |
| 缅甸语 (Burmese) | `my` |
| 粤语 (Cantonese) | `yue` |
| 加泰罗尼亚语 (Catalan) | `ca` |
| 中文 (Chinese) | `zh` |
| 克罗地亚语 (Croatian) | `hr` |
| 捷克语 (Czech) | `cs` |
| 丹麦语 (Danish) | `da` |
| 荷兰语 (Dutch) | `nl` |
| 英语 (English) | `en` |
| 爱沙尼亚语 (Estonian) | `et` |
| 菲律宾语 (Filipino (Tagalog)) | `fil` |
| 芬兰语 (Finnish) | `fi` |
| 法语 (French) | `fr` |
| 德语 (German) | `de` |
| 希腊语 (Greek) | `el` |
| 希伯来语 (Hebrew) | `he` |
| 印地语 (Hindi) | `hi` |
| 匈牙利语 (Hungarian) | `hu` |
| 冰岛语 (Icelandic) | `is` |
| 印度尼西亚语 (Indonesian) | `id` |
| 意大利语 (Italian) | `it` |
| 日语 (Japanese) | `ja` |
| 韩语 (Korean) | `ko` |
| 拉脱维亚语 (Latvian) | `lv` |
| 马其顿语 (Macedonian) | `mk` |
| 马来语 (Malay) | `ms` |
| 普通话 (Mandarin Chinese) | `cmn` |
| 马拉地语 (Marathi) | `mr` |
| 蒙古语 (Mongolian) | `mn` |
| 尼泊尔语 (Nepali) | `ne` |
| 挪威语 (Norwegian) | `no` |
| 波斯语 (Persian) | `fa` |
| 波兰语 (Polish) | `pl` |
| 葡萄牙语 (Portuguese) | `pt` |
| 巴西葡语 (Brazilian Portuguese) | `pt-BR` |
| 罗马尼亚语 (Romanian) | `ro` |
| 俄语 (Russian) | `ru` |
| 斯洛伐克语 (Slovak) | `sk` |
| 斯洛文尼亚语 (Slovenian) | `sl` |
| 西班牙语 (Spanish) | `es` |
| 墨西哥西语 (Mexican Spanish) | `es-MX` |
| 斯瓦希里语 (Swahili) | `sw` |
| 瑞典语 (Swedish) | `sv` |
| 塔吉克语 (Tajik) | `tg` |
| 泰米尔语 (Tamil) | `ta` |
| 泰语 (Thai) | `th` |
| 藏语 (Tibetan) | `bo` |
| 土耳其语 (Turkish) | `tr` |
| 乌克兰语 (Ukrainian) | `uk` |
| 乌尔都语 (Urdu) | `ur` |
| 维吾尔语 (Uyghur) | `ug` |
| 乌兹别克语 (Uzbek) | `uz` |
| 越南语 (Vietnamese) | `vi` |
| 祖鲁语 (Zulu) | `zu` |

### 5.12 音频降噪 `audio-denoise`

```shell
thcli +tool audio-denoise https://example.com/a.mp3 --container mp3
```

两个音频工具共用输出规格。`--container` 默认 `m4a`，`--codec` 不传时使用下表的首个值：

| `--container` | `--codec` 可选值 |
|---|---|
| `m4a` | `aac`、`mp3`、`ac3` |
| `mp3` | `mp3` |
| `flac` | `flac` |
| `ogg` | `vorbis`、`flac` |
| `wav` | `pcm16` |

`--sample-rate`：`44100`（默认）、`22050`、`32000`、`48000` 或 `16000`（仅 `wav`）。

### 5.13 人声背景声分离 `audio-separate`

```shell
thcli +tool audio-separate https://example.com/a.mp3 --track Vocal
thcli +tool audio-separate --video-url https://example.com/a.mp4 --track Vocal --track Sound
```

- `--track` 必填，支持 `Vocal`（人声）、`Background`（背景声）、`Sound`（音效），或 `Sound` 与前两者之一组合。`Vocal` 与 `Background` 不能同时传。
- `--scene`：`Normal`（默认）或 `Music`。`Music` 不支持 `Sound`，且仅在单独选择 `Vocal` 时改变分离行为。

---

## 6. 输出

- **默认（异步）stdout**：`task_id` + `request_id`（`--json` 时为 `{task_id, status, request_id}`）
- **`--wait` 成功 stdout**：结果地址（`output.file_url`）；`--json` 时为网关原始响应
- **stderr**：提交后**无条件**打印 `task_id`；`--wait` 下还有进度与错误信息
- **退出码**：`0` 成功 / `1` 参数或业务错误 / `130` 用户中断

`--wait` 成功示例（`--json`）：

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

> 视频 / 音频工具的查询响应，`output` 只含 `file_url`（不含 `file_id` / `file_type` / `media_name`）。

失败时 `status` 为 `failed`，`error` 给出原因：

```json
{"task_id": "...", "status": "failed", "error": {"code": "InternalError", "message": "..."}}
```

---

## 7. 状态与错误

### 状态机

| 状态值 | 是否终态 | 描述 |
|---|---|---|
| `queued` | 否 | 已排队 |
| `in_progress` | 否 | 处理中 |
| `completed` | 是 | 成功，`output` 有内容 |
| `failed` | 是 | 失败，看 `error` |

### 错误码

| HTTP | type | 含义 |
|---|---|---|
| 400 | `invalid_request_error` | 参数错误：地址缺失/非法、枚举非法、必填缺失、未知字段、task_id 不存在 |
| 401 | `invalid_api_key` | apikey 缺失或无效 |
| 404 | `not_found` | 路径不存在 |
| 405 | `method_not_allowed` | 方法不允许 |
| 429 | `rate_limit_exceeded` | QPS 超限 |
| 429 | `quota_exceeded` | 配额用尽 |
| 500 | `server_error` | 服务内部错误 |

已知错误码会附上原因与修复建议；未知码可用 `thcli doctor error <code>` 查。

> 参数错误在网关侧就被拦下（不消耗额度、不产生任务）。

---

## 8. 注意事项

- 处理完成后把 `output.file_url` 交给用户。
- 失败时如实转达原因，**不要重试同一个请求**（参数错误重试也不会成功）。
- 多步处理（如先抠图再扩图）时，把上一步的 `output.file_url` 作为下一步的输入地址传入。
- 不要并发轮询同一个任务；一个任务一个轮询循环。
- base64 内容不要打进日志或回显。
- 限频：提交默认 `20 QPS`、查询默认 `100 QPS`（per appid）。

---

## 9. 相关资源

- 各工具参数以 `thcli +tool <tool_id> --help` 为准
