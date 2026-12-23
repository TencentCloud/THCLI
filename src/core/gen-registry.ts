/**
 * 生图 / 生视频 / 生 3D / 语音的接口注册表（数据面，Bearer API Key）。
 *
 * 组织方式：thcli +gen <接口> --<字段>。每个接口的参数集合以官方调用指南
 * （tools/文档参数表.xlsx、tools/actions）为准：请求体顶层字段 = 一个 flag，
 * flag 名即字段名（下划线换连字符）；数组传 JSON 数组、对象传 JSON 对象。
 * 没有公共参数、没有自动组装：CLI 写什么字段，请求体里就是什么字段。
 * 任意字段（含已收录的）都可用 --param key=value / key:=json 或 --body 覆盖；覆盖关系：接口参数 < --param < --body。
 *
 * 纯函数：不发请求、不读写文件（本地文件编码由命令层按 ParamSpec.media 处理）。
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { AUDIO_MIME, dataUrlOf } from "./chat-content.js";
import { UNSAFE_KEYS } from "./config.js";
import { lang, t } from "./i18n.js";
import type { VendorId } from "./gen-errors.js";

/** 生成类别 */
export type MediaKind = "image" | "video" | "3d" | "audio";

/** 归一化后的任务状态 */
export type TaskState = "queued" | "running" | "succeeded" | "failed";

/**
 * 本地文件的编码方式（字段值是本地路径时生效；URL / Base64 原样传）：
 *   dataUrl  data:<mime>;base64,...
 *   raw      裸 Base64，不带 data: 前缀
 *   urlOnly  只收公网 URL，本地文件直接拦截
 */
type MediaEncoding = "dataUrl" | "raw" | "urlOnly";

/** 查询请求：GET 路径，或 POST 路径 + 体 */
export interface QuerySpec {
  method: "GET" | "POST";
  path: string;
  body?: Record<string, unknown>;
}

/** 归一化后的任务结果 */
export interface TaskResult {
  state: TaskState;
  urls: string[];
  /** 3D 的预览图等附属地址 */
  extraUrls: string[];
  /** 文本结果（如语音转写正文；--output 时落盘 .txt） */
  texts?: string[];
  /** 附带元数据（如克隆/设计音色返回的 voice_id） */
  meta?: Record<string, string>;
  error?: string;
}

/** 内联双语文案（帮助文本就近维护，随当前语言取值） */
type ParamText = { zh: string; en: string };

/** 对象 / 数组参数里的一个子字段（help 属性树与校验） */
export interface ParamField {
  /** 字段名（请求体里的键） */
  key: string;
  /** object / array / json 不逐层校验类型，object / array 声明了 fields 时在 help 里展开结构 */
  type: "string" | "number" | "integer" | "boolean" | "json" | "object" | "array";
  desc: ParamText;
  required?: boolean;
  choices?: readonly (string | number)[];
  min?: number;
  max?: number;
  /** 嵌套结构的子字段（如 content[].image_url{url}） */
  fields?: ParamField[];
  /** 适用模型（缺省 = 接口全部模型）；仅对 object 参数的直接子字段生效（如 Kling settings.multi_shot 仅 V3） */
  models?: string[];
  /** 仅当所在对象（或其祖先对象）中 field 的值等于 values 之一时该字段适用（如 hy-image v3.5 content[].is_generate 仅 role=tool） */
  appliesWhen?: { field: string; values: Array<string | number | boolean> };
  /** choices 中只服务受限模型的取值：校验照常放行，展示时隐藏（如 content[].type 的 draft_task） */
  restrictedChoices?: readonly (string | number)[];
}

/** 字段值里的本地文件编码规则 */
export interface MediaSpec {
  /** image：按族的格式 / 大小约束编码图片（视频文件只收 URL）；media：音频 / 视频；
   *  auto：图片或视频均可，按文件扩展名分派——图片走族的 formats/sizeLimit，音视频走本规则的 formats/maxBytes
   *  （如 Kling omni 的 contents[].url 同时承载首尾帧图与 feature/base 视频） */
  type: "image" | "media" | "auto";
  encoding: MediaEncoding;
  /** 对象 / 对象数组里承载文件的子路径（点路径，数组自动逐项展开）；缺省 = 值本身（字符串或字符串数组） */
  keys?: string[];
  /** 音视频本地文件的扩展名白名单（不带点，如 mp3）；缺省 = 全部已知音视频格式。图片用族的 formats */
  formats?: string[];
  /** 音视频本地文件的原始字节上限；缺省不限。图片用族的 sizeLimit */
  maxBytes?: number;
}

/** 接口参数：请求体的一个顶层字段 */
export interface ParamSpec {
  /** flag 名：字段名下划线换连字符（--negative-prompt） */
  flag: string;
  /** 请求体字段名（negative_prompt） */
  path: string;
  /** value=单值；object=JSON 对象；array=JSON 数组 */
  kind: "value" | "object" | "array";
  /** value 的取值类型；缺省按 JSON 智能解析（数字 / 布尔 / 字符串） */
  valueType?: "string" | "number" | "boolean";
  /** value 的枚举 */
  choices?: readonly (string | number)[];
  desc: ParamText;
  /** object 的子字段 / array 的元素对象字段 */
  fields?: ParamField[];
  /** 必填：true = 所有模型；模型列表 = 仅这些模型必填 */
  required?: boolean | string[];
  /** 适用模型（缺省 = 接口全部模型）；其它模型传了在本地报错 */
  models?: string[];
  /** 字段值可以是本地文件时的编码规则；数组 = 不同子路径不同规则（如 vidu subjects：images 可本地、videos 仅 URL） */
  media?: MediaSpec | MediaSpec[];
  /** flag 未传时仍写入请求体的默认值（如 minimax 音频的 output_format=url：hex 内联 base64，长音频会超响应体上限被上游拒）。
   *  函数形式接收同一接口里排在前面、已收集的请求体字段（如 sync_tts 的 stream=true 时不注入 url——流式仅支持 hex），返回 undefined 表示本次不注入。
   *  全模型统一且不得与 models 同用；未来需按模型分派时，改为 model→value 并把注入挪到最终 model 确定之后 */
  default?: string | number | boolean | ((body: Obj) => string | number | boolean | undefined);
}

type Obj = Record<string, unknown>;

/** 一个模型族：同一厂商同一任务体系（共享查询 / 结果解析） */
export interface FamilySpec {
  /** 族标识 */
  id: string;
  kind: MediaKind;
  /** 该族包含的模型 ID（精确匹配） */
  models: string[];
  /** 同步族：提交即返回结果，不轮询 */
  sync: boolean;
  /** 本地图片的原始字节上限（十进制）；缺省不限（与网关请求体上限对齐） */
  sizeLimit?: number;
  /** 本地图片允许的格式（MIME 子类型，如 jpeg/png）；缺省不限 */
  formats?: string[];
  /** prompt / text 的长度上限（code point 数，族内模型取最大者）；缺省不校验 */
  maxPromptChars?: number;
  /** 单接口族的参数集合 */
  params?: ParamSpec[];
  /** 多接口族：接口名 → 接口参数集合与校验 */
  apis?: Record<string, ApiSpec>;
  /** 官方调用指南；族对应多份文档时全部列出（如语音识别的 Hy / WAND 同步 + 异步） */
  doc: string | string[];
  /** 请求体结构 / 协议说明（help 展示） */
  requestNote?: ParamText;
  /** 模型厂商：按其错误格式与错误码表解析失败原因（《厂商错误码说明》）；平台自研模型不填 */
  vendor?: VendorId;
  /**
   * 族内需平台侧按账号开通才能调用的模型（models 的子集）。
   * 只影响「展示」——清单 / 帮助 / 报错不主动列出它们；校验仍按全量 models，
   * 显式 --model 指定照常提交。见 RESTRICTED_MODELS 与 visibleModels。
   */
  restricted?: string[];
  /** 请求体最终合并后（含 --param/--body）、校验前的规整：把输入别名归一到上游字段名（如白模的 image_url → url） */
  normalizeBody?(body: Obj): void;
  /** 请求体最终合并后（含 --param/--body）的族级校验；返回错误文案 */
  validateBody?(body: Obj): string | undefined;
  /** 从提交响应里取任务 ID（同步族不用） */
  taskIdOf?(resp: Obj): string | undefined;
  query?(model: string, taskId: string): QuerySpec;
  /** 从提交（同步）或查询（异步）响应里归一化结果 */
  parse(resp: Obj): TaskResult;
}

/** 多接口族里的一个接口 */
interface ApiSpec {
  /** 官方支持该接口的模型白名单（缺省 = 族内全部模型） */
  models?: string[];
  params: ParamSpec[];
  normalizeBody?(body: Obj): void;
  validateBody?(body: Obj): string | undefined;
}

// ---------------------------------------------------------------- 取值工具

/** 按点路径取值：pick(resp, "data.task_id") */
export function pick(obj: unknown, dotted: string): unknown {
  let cur: unknown = obj;
  for (const key of dotted.split(".")) {
    if (cur === null || typeof cur !== "object") {
      return undefined;
    }
    cur = (cur as Obj)[key];
  }
  return cur;
}

export function str(value: unknown): string | undefined {
  if (typeof value === "string" && value) return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

/** 依次尝试多个路径，取第一个非空字符串 */
function firstStr(obj: unknown, ...paths: string[]): string | undefined {
  for (const p of paths) {
    const v = str(pick(obj, p));
    if (v) return v;
  }
  return undefined;
}

/** 从数组里收集某字段的 URL */
function urlsOf(list: unknown, field = "url"): string[] {
  if (!Array.isArray(list)) return [];
  return list.map((x) => str((x as Obj)?.[field])).filter((u): u is string => Boolean(u));
}

/** 错误信息：OpenAI 风格 error.message、厂商的 message / ErrMsg / task_status_msg / error_message */
function errorOf(resp: unknown): string | undefined {
  const message = firstStr(resp, "error.message", "task.error.message", "task_status_msg", "failed_reason", "error_message", "ErrMsg", "base_resp.status_msg", "message");
  const code = firstStr(resp, "error.code", "task.error.code");
  // 码与信息都给：信息是给人看的（如「资源不足。」），码便于对照厂商错误码文档。
  // 裸 message 放最低优先级兜底：Kling 视频族把失败原因写在 data[].message（文档 1323 行），族解析传的是 data[0]。
  return code && message ? `${message} (${code})` : message ?? code;
}

/**
 * 状态值归一化。厂商枚举五花八门（succeed / success / Success / completed / 1 …），
 * 用一张映射表收口；表外值一律按 running 处理——宁可多轮询几次，也不误报成功/失败。
 * 例外：unknown（Hy 世界模型，任务异常态）按失败处理，避免一直轮询到超时。
 */
const STATE_MAP: Record<string, TaskState> = {
  queued: "queued",
  queueing: "queued",
  created: "queued",
  submitted: "queued",
  pending: "queued",
  preparing: "running",
  running: "running",
  processing: "running",
  in_progress: "running",
  succeeded: "succeeded",
  succeed: "succeeded",
  success: "succeeded",
  completed: "succeeded",
  failed: "failed",
  fail: "failed",
  cancelled: "failed",
  expired: "failed",
  timeouted: "failed",
  incomplete: "failed",
  unknown: "failed",
};

export function normalizeState(raw: unknown): TaskState {
  return STATE_MAP[String(raw ?? "").trim().toLowerCase()] ?? "running";
}

function result(state: TaskState, urls: string[], resp: unknown, extraUrls: string[] = []): TaskResult {
  return { state, urls, extraUrls, error: state === "failed" ? errorOf(resp) : undefined };
}

/**
 * 解析提交 / 查询响应，并兜底平台错误信封。
 * 网关有时回 HTTP 200 但响应体是 {"error":{"code":"server_error","message":"ok"}}（如 Kling 生图查询），
 * 族的 parse 找不到状态字段会按 running 处理，导致一直轮询到超时、任务列表永远显示 running。
 * 解析结果未到终态、且带非空错误信封时，按失败处理。
 */
export function parseResponse(family: FamilySpec, resp: Obj): TaskResult {
  const parsed = family.parse(resp);
  if (parsed.state === "succeeded" || parsed.state === "failed") return parsed;
  const error = resp["error"];
  if (!error || typeof error !== "object" || Array.isArray(error)) return parsed;
  const code = str((error as Obj)["code"]);
  if (code === "0") return parsed;
  if (!code && !str((error as Obj)["message"])) return parsed;
  const type = str((error as Obj)["type"]);
  const reason = errorOf(resp);
  return { state: "failed", urls: [], extraUrls: [], error: type && reason ? `${reason} [${type}]` : reason ?? type };
}

/** 同步族：有结果即成功，带 error 即失败 */
function syncResult(urls: string[], resp: unknown): TaskResult {
  if (urls.length) return result("succeeded", urls, resp);
  return { state: "failed", urls: [], extraUrls: [], error: errorOf(resp) ?? t("gen.result.noUrl") };
}

/**
 * b64 图片的 MIME：按文件头识别（PNG / JPEG / WEBP / GIF），识别不出时用声明格式 fmt
 * （响应里的 output_format 并非所有厂商都在字段表里承诺，以实际字节为准）。
 */
function imageMimeOf(b64: string, fmt: string | undefined): string {
  const head = Buffer.from(b64.slice(0, 24), "base64");
  if (head.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return "image/png";
  if (head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (head.toString("latin1", 0, 4) === "GIF8") return "image/gif";
  const f = (fmt ?? "png").toLowerCase();
  return f === "jpg" || f === "jpeg" ? "image/jpeg" : `image/${f}`;
}

/**
 * seedream 的结果提取：url 形式优先；response_format=b64_json 时结果在 data[].b64_json
 * （文档 110 行），按文件头（缺省按 data[].output_format，再缺省 png）拼成 data URL，下载层按 MIME 落盘。
 */
function b64UrlsOf(data: unknown): string[] {
  const urls = urlsOf(data);
  if (urls.length || !Array.isArray(data)) return urls;
  const out: string[] = [];
  for (const item of data as Obj[]) {
    const b64 = str(item["b64_json"]);
    if (!b64) continue;
    out.push(dataUrlOf(imageMimeOf(b64, str(item["output_format"])), b64));
  }
  return out;
}

/** 有值即「传了」（空串 / 空数组按未传） */
function has(body: Obj, key: string): boolean {
  const v = body[key];
  if (v === undefined || v === null || v === "") return false;
  return !(Array.isArray(v) && v.length === 0);
}

/** 字段组恰好传一个；返回错误文案 */
function exactlyOne(body: Obj, keys: string[], what: string): string | undefined {
  const n = keys.filter((k) => has(body, k)).length;
  if (n === 1) return undefined;
  const flags = keys.map((k) => `--${k.replace(/_/g, "-")}`).join(" / ");
  return t(n === 0 ? "gen.check.needOne" : "gen.check.onlyOne", { what, flags });
}

/** 至少一个（文档「或 … 或 … 至少传一个」形态）：全缺才报错，多个并存交给上游裁决 */
function atLeastOne(body: Obj, keys: string[], what: string): string | undefined {
  return keys.some((k) => has(body, k))
    ? undefined
    : t("gen.check.needOne", { what, flags: keys.map((k) => `--${k.replace(/_/g, "-")}`).join(" / ") });
}

// ---------------------------------------------------------------- 参数声明工具

const kebab = (path: string): string => path.replace(/_/g, "-");
const T = (zh: string, en: string): ParamText => ({ zh, en });
/** flag 缺省 = 字段名下划线换连字符；仅当它与 +gen 运行时选项同名（RESERVED_FLAGS）时显式改名 */
type Extra = Partial<Omit<ParamSpec, "path" | "kind" | "desc">>;
const spec = (path: string, kind: ParamSpec["kind"], desc: ParamText, extra: Extra = {}): ParamSpec => ({
  flag: kebab(path),
  path,
  kind,
  desc,
  ...extra,
});
/** 字符串字段 */
const S = (path: string, desc: ParamText, extra: Extra = {}) => spec(path, "value", desc, { valueType: "string", ...extra });
/** 数字字段 */
const N = (path: string, desc: ParamText, extra: Extra = {}) => spec(path, "value", desc, { valueType: "number", ...extra });
/** 布尔字段 */
const B = (path: string, desc: ParamText, extra: Extra = {}) => spec(path, "value", desc, { valueType: "boolean", ...extra });
/** 智能标量（数字或字符串，如 series_amount 的 2~9 / auto） */
const J = (path: string, desc: ParamText, extra: Extra = {}) => spec(path, "value", desc, extra);
/** 数组字段 */
const A = (path: string, desc: ParamText, extra: Extra = {}) => spec(path, "array", desc, extra);
/** 对象字段 */
const O = (path: string, desc: ParamText, fields: ParamField[], extra: Extra = {}) => spec(path, "object", desc, { fields, ...extra });
/** 子字段 */
const F = (key: string, type: ParamField["type"], desc: ParamText, extra: Partial<Omit<ParamField, "key" | "type" | "desc">> = {}): ParamField => ({
  key,
  type,
  desc,
  ...extra,
});

/** 本地文件编码规则 */
const IMG = (encoding: MediaEncoding, keys?: string[]): MediaSpec => ({ type: "image", encoding, keys });
const MEDIA = (encoding: MediaEncoding, keys?: string[], limits: { formats?: string[]; maxBytes?: number } = {}): MediaSpec => ({
  type: "media",
  encoding,
  keys,
  ...limits,
});
/** 图片或视频均可（按扩展名分派）：图片走族的 formats/sizeLimit，音视频走 limits 的 formats/maxBytes */
const AUTO = (encoding: MediaEncoding, keys?: string[], limits: { formats?: string[]; maxBytes?: number } = {}): MediaSpec => ({
  type: "auto",
  encoding,
  keys,
  ...limits,
});

/** 提示词（默认必填，extra.required 可覆盖） */
const PROMPT = (desc = T("提示词", "Prompt"), extra: Extra = {}) => S("prompt", desc, { required: true, ...extra });

// ---------------------------------------------------------------- 图像

/** 混元生图 size 校验：WxH 格式 + 宽高范围 + 面积上限（在 --param/--body 合并后执行，旁路也拦） */
function hyImageSizeCheck(minSide: number, maxSide: number, maxArea: number, areaLabel: string): (body: Obj) => string | undefined {
  return (body) => {
    const v = str(body["size"]);
    if (!v) return undefined;
    const m = /^(\d+)x(\d+)$/.exec(v);
    if (!m) return t("gen.check.sizeFormat", { value: v });
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (w < minSide || w > maxSide || h < minSide || h > maxSide) {
      return t("gen.check.sizeSide", { value: v, min: minSide, max: maxSide });
    }
    if (w * h > maxArea) return t("gen.check.sizeArea", { value: v, max: areaLabel });
    return undefined;
  };
}

const HY_IMAGE_V35: FamilySpec = {
  id: "hy-image-v3.5",
  kind: "image",
  models: ["hy-image-v3.5-preview"],
  sync: true,
  sizeLimit: 20_000_000,
  formats: ["jpeg", "png"],
  params: [
    A("messages", T("多轮会话内容（时间从旧到新，最后一条 role=user 为本轮生图指令）", "Multi-turn messages (oldest first; the last role=user is this turn's instruction)"), {
      required: true,
      media: IMG("dataUrl", ["content.image_url.url"]),
      fields: [
        F("role", "string", T("角色：user=本轮指令 / assistant=历史回复 / tool=工具结果回灌", "Role: user=this turn / assistant=past reply / tool=tool result replay"), { required: true, choices: ["user", "assistant", "tool"] }),
        F("content", "array", T("消息内容块（text 文本 / image_url 图片）", "Content blocks (text / image_url)"), {
          fields: [
            F("type", "string", T("块类型", "Block type"), { required: true, choices: ["text", "image_url"] }),
            F("text", "string", T("文本（type=text）", "Text (type=text)")),
            F("image_url", "object", T("图片（type=image_url；url 可为本地文件）", "Image (type=image_url; url may be a local file)"), {
              fields: [F("url", "string", T("图片地址", "Image URL"))],
            }),
            F("is_generate", "boolean", T("生成结果标记（仅 role=tool 消息可传：标记该图是上一轮 generate 工具产出）", "Generated-result flag (role=tool only: marks the image as the previous generate tool output)"), {
              appliesWhen: { field: "role", values: ["tool"] },
            }),
          ],
        }),
        F("reasoning", "string", T("思考内容（仅 role=assistant 多轮回灌）", "Reasoning (role=assistant replay only)")),
        F("tool_calls", "json", T("工具调用（仅 role=assistant 多轮回灌）", "Tool calls (role=assistant replay only)")),
        F("tool_call_id", "string", T("工具调用 ID（仅 role=tool，须与上一条 assistant.tool_calls[i].id 一致）", "Tool call ID (role=tool only; must match the previous assistant.tool_calls[i].id)")),
      ],
    }),
    S("size", T("宽x高，宽高 [256,8192]，面积 ≤16777216", "WxH, sides [256,8192], area <= 16777216")),
    N("seed", T("随机种子 [0, 2^63-1]（0 或不传 = 随机）", "Random seed [0, 2^63-1] (0/absent = random)")),
    N("generate_max_pixels", T("目标面积档位（1K/1.5K 默认/2K；非档位值服务端按最近面积归档；仅未传 size 时生效）", "Target area tier (1K/1.5K default/2K; non-tier values are snapped to the nearest tier server-side; only when size is absent)")),
    N("resize_max_pixels", T("参考图面积上限（像素数，超出等比缩放；默认 1048576）", "Reference image area cap (pixels; default 1048576)")),
    S("session", T("会话 ID（多轮编辑一致性调度）", "Session ID (consistent scheduling across turns)")),
    S("footnote", T("水印内容，右下角，≤16 字符", "Watermark text, bottom-right, <=16 chars")),
    O("use_search_tool", T("外部搜索增强（默认关闭）", "External search enhancement (off by default)"), [F("value", "boolean", T("开关", "On/off"))]),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/135745",
  validateBody: (body) => {
    const sizeErr = hyImageSizeCheck(256, 8192, 16_777_216, "16777216")(body);
    if (sizeErr) return sizeErr;
    // is_generate 仅 role=tool 消息可传（文档 2.3：其它场景不传）
    const messages = (Array.isArray(body["messages"]) ? body["messages"] : []) as Obj[];
    for (const m of messages) {
      if (m?.["role"] === "tool") continue;
      const blocks = (Array.isArray(m?.["content"]) ? m["content"] : []) as Obj[];
      if (blocks.some((b) => b?.["is_generate"] !== undefined && b["is_generate"] !== null)) {
        return t("gen.rule.hy.isGenerateToolOnly");
      }
    }
    return undefined;
  },
  requestNote: T(
    'Chat/Messages 协议，messages 为多轮会话（最后一条 role=user 是本轮指令）。示例：\n--messages \'[{"role":"user","content":[{"type":"text","text":"一只猫"},{"type":"image_url","image_url":{"url":"./ref.png"}}]}]\'\n多轮编辑：把上轮响应的 assembled_history 原样写进 --messages 再追加本轮 user 消息',
    'Chat/Messages protocol; messages is a multi-turn session (the last role=user is this turn). Example:\n--messages \'[{"role":"user","content":[{"type":"text","text":"a cat"},{"type":"image_url","image_url":{"url":"./ref.png"}}]}]\'\nMulti-turn edit: put the previous assembled_history into --messages and append this turn\'s user message',
  ),
  parse: (resp) => {
    const url = str(pick(resp, "choices.0.delta.image.url"));
    return syncResult(url ? [url] : [], resp);
  },
};

const SEEDREAM_V55 = ["seedream-image-v5.5"];

const SEEDREAM: FamilySpec = {
  id: "seedream",
  maxPromptChars: 600,
  kind: "image",
  models: ["seedream-image-v5.5", "seedream-image-v5.0-pro", "seedream-image-v5.0-flash"],
  sync: true,
  sizeLimit: 30_000_000,
  formats: ["jpeg", "png", "webp", "bmp", "tiff", "gif", "heic", "heif"],
  params: [
    PROMPT(T("文本提示词（≤600 字符，中文建议 ≤300 字）", "Prompt (<=600 chars)")),
    A("images", T("参考图（≤10 张；URL 或本地文件）", "Reference images (<=10; URL or local file)"), { media: IMG("dataUrl") }),
    S("size", T("尺寸档位（1K/1.5K/2K）或宽x高", "Size tier (1K/1.5K/2K) or WxH")),
    B("layer_decomposition", T("图层拆分", "Layer decomposition")),
    O("optimize_prompt_options", T("提示词优化配置", "Prompt optimization options"), [
      F("mode", "string", T("优化模式（fast 不支持 v5.5 / flash）", "Mode (fast is not supported by v5.5 / flash)"), { choices: ["standard", "fast"] }),
    ]),
    S("output_format", T("输出格式", "Output format"), { choices: ["png", "jpeg"] }),
    S("background", T("透明底（图生图编辑：输入须为 1 张含透明像素的 PNG，输出须 png，与图层拆分互斥；auto 仅 v5.5，由模型按提示词与 output_format 自动判断）", "Transparent background (image-editing: input must be 1 PNG containing transparent pixels, output png, mutually exclusive with layer decomposition; auto: v5.5 only, model decides from prompt and output_format)"), { choices: ["transparent", "opaque", "auto"] }),
    S("response_format", T("返回方式", "Response format"), { choices: ["url", "b64_json"] }),
    B("watermark", T("水印（右下角「AI 生成」）", 'Watermark ("AI generated" bottom-right)')),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/136609",
  validateBody: (body) => {
    const model = str(body["model"]) ?? "";
    const n = Array.isArray(body["images"]) ? body["images"].length : 0;
    if (n > 10) return t("gen.rule.seedream.tooManyImages", { max: "10" });
    const mode = str((body["optimize_prompt_options"] as Obj | undefined)?.["mode"]);
    if (mode === "fast" && (SEEDREAM_V55.includes(model) || model === "seedream-image-v5.0-flash")) {
      return t("gen.rule.seedream.fastUnsupported");
    }
    if (body["background"] === "auto" && !SEEDREAM_V55.includes(model)) return t("gen.rule.seedream.autoV55");
    if (body["background"] === "transparent") {
      if (body["layer_decomposition"] === true) return t("gen.rule.seedream.transparentLayer");
      if (n !== 1) return t("gen.rule.seedream.transparentImages", { n: String(n) });
      if (body["output_format"] === "jpeg") return t("gen.rule.seedream.transparentJpeg");
    }
    return undefined;
  },
  parse: (resp) => syncResult(b64UrlsOf(resp["data"]), resp),
};

const WAND_IMAGE: FamilySpec = {
  id: "wand-image",
  maxPromptChars: 8192,
  kind: "image",
  models: ["wand-vega-image-lite", "wand-vega-image-flash", "wand-vega-image-pro", "wand-vega-image-1.5-pro"],
  sync: false,
  sizeLimit: 20_000_000,
  formats: ["png", "jpeg"],
  params: [
    PROMPT(T("文本提示词（≤8192 字符）", "Prompt (<=8192 chars)")),
    A("input", T("多模态输入（图生图 / 参考图，0~10 张，URL 或本地文件，单张 ≤20MB）", "Multimodal input (image-to-image / reference, 0-10 images, URL or local file, each <=20MB)"), {
      media: IMG("dataUrl", ["content.image_url"]),
      fields: [
        F("content", "array", T("输入块", "Input blocks"), {
          fields: [
            F("type", "string", T("块类型", "Block type"), { choices: ["input_image"] }),
            F("image_url", "string", T("图片地址（URL 或本地文件）", "Image (URL or local file)")),
          ],
        }),
      ],
    }),
    S("size", T("输出尺寸，宽x高", "Output size, WxH")),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/137203",
  taskIdOf: (resp) => firstStr(resp, "task_id", "id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/vega-images/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => result(normalizeState(resp["status"]), urlsOf(resp["data"]), resp),
};

const VIDU_IMAGE: FamilySpec = {
  id: "vidu-image",
  vendor: "vidu",
  maxPromptChars: 2000,
  kind: "image",
  models: ["vidu-image-q2"],
  sync: false,
  sizeLimit: 15_000_000,
  formats: ["jpeg", "png", "webp"],
  params: [
    PROMPT(T("文本提示词（≤2000 字符）", "Prompt (<=2000 chars)")),
    A("images", T("参考图（0~7 张，URL 或本地文件）", "Reference images (0~7; URL or local file)"), { media: IMG("dataUrl") }),
    S("aspect_ratio", T("宽高比（默认 16:9）", "Aspect ratio (default 16:9)"), { choices: ["16:9", "9:16", "1:1", "3:4", "4:3", "21:9", "2:3", "3:2", "auto"] }),
    S("resolution", T("分辨率（默认 1080p）", "Resolution (default 1080p)"), { choices: ["1080p", "2K", "4K"] }),
    N("seed", T("随机种子（0 或不传 = 随机）", "Random seed (0/absent = random)")),
    S("callback_url", T("任务状态回调地址（POST）", "Task state callback URL (POST)")),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/135746",
  taskIdOf: (resp) => firstStr(resp, "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/vidu-image/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => result(normalizeState(resp["state"]), urlsOf(resp["creations"]), resp),
};

const KLING_IMAGE_SINGLE = ["kling-image-v3"];
const KLING_IMAGE_LIST = ["kling-image-o1", "kling-image-v3-omni"];

const KLING_IMAGE: FamilySpec = {
  id: "kling-image",
  vendor: "kling",
  maxPromptChars: 2500,
  kind: "image",
  models: ["kling-image-v3", "kling-image-o1", "kling-image-v3-omni"],
  sync: false,
  sizeLimit: 10_000_000,
  formats: ["jpeg", "png"],
  params: [
    PROMPT(T("正向提示词（≤2500 字符）", "Prompt (<=2500 chars)")),
    S("negative_prompt", T("负向提示词（≤2500 字符，仅文生图）", "Negative prompt (<=2500 chars; text-to-image only)"), { models: KLING_IMAGE_SINGLE }),
    S("image", T("参考图（单张，URL 或本地文件；传了即图生图）", "Reference image (single; URL or local file; makes it image-to-image)"), {
      models: KLING_IMAGE_SINGLE,
      media: IMG("raw"),
    }),
    A("image_list", T("参考图列表（最多 10 张，URL 或本地文件）", "Reference image list (up to 10; URL or local file)"), {
      models: KLING_IMAGE_LIST,
      media: IMG("raw"),
    }),
    A("element_list", T("主体参考列表（图片 + 主体 ≤ 10）", "Element references (images + elements <= 10)"), {
      fields: [F("element_id", "string", T("主体 ID（+gen resource kling-element create 产出）", "Element ID (from +gen resource kling-element create)"), { required: true })],
    }),
    S("aspect_ratio", T("宽高比（auto 仅 o1 / v3-omni 且传了 image_list）", "Aspect ratio (auto: o1 / v3-omni with image_list only)"), { choices: ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9", "auto"] }),
    S("resolution", T("清晰度（默认 1k；4k 仅 v3-omni）", "Resolution (default 1k; 4k is v3-omni only)"), { choices: ["1k", "2k", "4k"] }),
    N("n", T("生成数量 [1, 9]（默认 1；result_type=series 时无效）", "Image count [1, 9] (default 1; ignored for series)")),
    O("watermark_info", T("水印结果开关", "Watermarked result switch"), [F("enabled", "boolean", T("是否同时生成含水印结果", "Also generate a watermarked result"))]),
    S("result_type", T("单图 / 组图（默认 single；series 仅 v3-omni）", "Single / series (default single; series is v3-omni only)"), {
      choices: ["single", "series"],
      models: KLING_IMAGE_LIST,
    }),
    J("series_amount", T("组图数量：2~9 或 auto（默认 4；仅 result_type=series 生效）", "Series amount: 2~9 or auto (default 4; only for result_type=series)"), {
      models: ["kling-image-v3-omni"],
      choices: ["2", "3", "4", "5", "6", "7", "8", "9", "auto"],
    }),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/138803",
  validateBody: (body) => {
    const model = str(body["model"]) ?? "";
    if (has(body, "negative_prompt") && has(body, "image")) {
      return t("gen.rule.klingImage.negativePrompt");
    }
    if (body["aspect_ratio"] === "auto" && (model === "kling-image-v3" || !has(body, "image_list"))) {
      return t("gen.rule.klingImage.autoRatio");
    }
    if (body["resolution"] === "4k" && model !== "kling-image-v3-omni") return t("gen.rule.klingImage.res4k");
    if (body["result_type"] === "series" && model === "kling-image-o1") {
      return t("gen.rule.klingImage.series");
    }
    const amount = body["series_amount"];
    if (amount !== undefined && amount !== "auto") {
      const n = Number(amount);
      if (!Number.isInteger(n) || n < 2 || n > 9) return t("gen.rule.klingImage.seriesAmount");
    }
    return undefined;
  },
  taskIdOf: (resp) => firstStr(resp, "data.task_id", "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/kling-image/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => {
    // 查询响应有时裹在 data 里，有时直接在顶层（文档两种示例都有）
    const body = (resp["data"] && typeof resp["data"] === "object" ? resp["data"] : resp) as Obj;
    // 单图在 task_result.images；组图（result_type=series）在 task_result.series_images（此时 images 为空数组）
    const urls = [...urlsOf(pick(body, "task_result.images")), ...urlsOf(pick(body, "task_result.series_images"))];
    // 水印版本（watermark_info.enabled=true 时返回）放 extras，与原图分开
    const wmUrls = [...urlsOf(pick(body, "task_result.images"), "watermark_url"), ...urlsOf(pick(body, "task_result.series_images"), "watermark_url")];
    return result(normalizeState(body["task_status"]), urls, body, wmUrls);
  },
};

/**
 * HiDream 生图（智象未来）：文生与图生编辑两个接口，同步调用（文档口径 30~120 秒，超时建议 ≥300s）。
 * edits 的 images 支持 data URL 内联：本地文件按 dataUrl 编码，Base64 合计 ≤100MB（原始文件合计 ≤75MB，二者为 3/4 换算等价）。
 */
const HIDREAM_SIZES = ["2048x2048", "2304x1728", "1728x2304", "2560x1440", "1440x2560", "2496x1664", "1664x2496"];
const HIDREAM_SIZE = S("size", T(
  "生成尺寸（7 档预设，原生 2K：1:1 / 4:3 / 3:4 / 16:9 / 9:16 / 3:2 / 2:3；缺省 auto 由模型自适应）",
  "Output size (7 native-2K presets: 1:1 / 4:3 / 3:4 / 16:9 / 9:16 / 3:2 / 2:3; default auto, model-adaptive)",
), { choices: [...HIDREAM_SIZES, "auto"] });
const HIDREAM_IMAGE: FamilySpec = {
  id: "hidream-image",
  maxPromptChars: 5000,
  kind: "image",
  models: ["hidream-image-o1-1.5", "hidream-image-o1-1.5-edit"],
  sync: true,
  sizeLimit: 20_000_000,
  formats: ["png", "jpeg", "jpg", "bmp", "tiff", "webp", "gif"],
  apis: {
    generations: {
      models: ["hidream-image-o1-1.5"],
      params: [
        PROMPT(T("文本提示词（≤5000 字符，擅长中英文与数字的文字渲染、复杂版式与多主体控制）", "Prompt (<=5000 chars; strong at CJK/numeric text rendering, complex layouts and multi-subject control)")),
        HIDREAM_SIZE,
      ],
    },
    edits: {
      models: ["hidream-image-o1-1.5-edit"],
      params: [
        PROMPT(T("编辑意图提示词（≤5000 字符，自然语言指令：换风格 / 调色 / 增删元素 / 换背景 / 改写文字）", "Edit-intent prompt (<=5000 chars; natural-language instructions: restyle / recolor / add-remove elements / swap background / rewrite text)")),
        A("images", T("参考图 1~6 张（公网 URL 或本地文件，本地自动转 Base64 data URL；png/jpeg/jpg/bmp/tiff/webp/gif、单图 ≤20MB、全部合计原始 ≤75MB / Base64 ≤100MB；多张可锁定人物 / 商品 / IP 外观保持主体一致）", "Reference images, 1-6 (public URLs or local files auto-inlined as Base64 data URLs; png/jpeg/jpg/bmp/tiff/webp/gif, each <=20MB, <=75MB raw / 100MB Base64 in total; multiple images keep the subject consistent)"), {
          required: true,
          media: IMG("dataUrl"),
        }),
        HIDREAM_SIZE,
      ],
      validateBody: (body) => {
        const images = body["images"];
        if (Array.isArray(images) && (images.length < 1 || images.length > 6)) {
          return t("gen.rule.hidream.imageCount", { count: images.length });
        }
        // Base64 合计 ≤100MB（⟺ 原始文件合计 ≤75MB，3/4 换算）
        if (Array.isArray(images)) {
          let b64Total = 0;
          for (const img of images) {
            if (typeof img === "string" && img.startsWith("data:")) {
              const comma = img.indexOf(",");
              b64Total += comma >= 0 ? img.length - comma - 1 : 0;
            }
          }
          if (b64Total > 100_000_000) {
            return t("gen.rule.hidream.imagesTotal", { mb: Math.round(b64Total / 100_000) / 10 });
          }
        }
        return undefined;
      },
    },
  },
  doc: "https://cloud.tencent.com/document/product/1823/140689",
  parse: (resp) => syncResult(urlsOf(resp["data"]), resp),
};

const MINIMAX_IMAGE_PARAMS: ParamSpec[] = [
  PROMPT(T("图片描述 / 编辑意图（≤32000 字符，空白会被上游拒绝；关闭 Prompt 增强时只读取约前 4096 token）", "Image description / edit intent (<=32000 chars; blank is rejected upstream; only ~first 4096 tokens are read when prompt enhancement is off)")),
  N("n", T("生成数量（1~10，默认 1）", "Count (1-10, default 1)")),
  S("size", T("尺寸（宽x高：面积 655360~20000000 像素、宽高比 1:3~3:1；或 auto；为宽x高时不能再传 --aspect-ratio / --image-area）", "Size (WxH: area 655360~20000000 px, ratio 1:3~3:1; or auto; --aspect-ratio / --image-area cannot be set with an explicit WxH)")),
  S("aspect_ratio", T("宽高比 X:Y（X / Y 为 1~300 的整数，比值 1:3~3:1；仅 size 缺省或 auto 时可传，默认 auto）", "Aspect ratio X:Y (X / Y integers 1~300, ratio 1:3~3:1; only when size is absent or auto; default auto)")),
  S("area", T("面积档位（请求体字段 area；默认 4K；仅 size 缺省或 auto 时可传，宽高由服务端按宽高比计算）", "Area tier (request field area; default 4K; only when size is absent or auto; dimensions computed from the aspect ratio)"), { flag: "image-area", choices: ["1K", "2K", "4K"] }),
  S("output_format", T("输出格式（默认 jpeg）", "Output format (default jpeg)"), { choices: ["jpeg", "png", "webp"] }),
  S("response_format", T("返回方式（默认 url）", "Response format (default url)"), { choices: ["url", "b64_json"] }),
  N("output_compression", T("压缩质量（0~100，默认 95，仅 jpeg / webp 有效）", "Compression quality (0-100, default 95; jpeg / webp only)")),
  B("aigc_watermark", T("AIGC 可见水印（默认不加水印）", "AIGC visible watermark (off by default)")),
  B("disable_prompt_enhanced", T("关闭 Prompt 增强（默认开启增强）", "Disable prompt enhancement (enhancement on by default)")),
];

const MINIMAX_IMAGE: FamilySpec = {
  id: "minimax-image",
  vendor: "minimax",
  maxPromptChars: 32000,
  kind: "image",
  models: ["minimax-image-h3", "minimax-image-h3-highspeed"],
  sync: true,
  apis: {
    generation: { params: MINIMAX_IMAGE_PARAMS },
    edits: {
      params: [
        A("images", T("参考图 1~16 张（元素为 {\"image_url\"|\"url\"}，公网 URL 或本地文件自动转 data URL；多图场景模型综合所有参考图编辑）", "Reference images, 1-16 (each {\"image_url\"|\"url\"}; public URL or local file auto-inlined as a data URL; multiple images are combined for editing)"), {
          media: IMG("dataUrl", ["image_url", "url"]),
          fields: [
            F("image_url", "string", T("图片地址（与 url 二选一）", "Image address (either this or url)")),
            F("url", "string", T("图片地址（与 image_url 二选一）", "Image address (either this or image_url)")),
          ],
        }),
        ...MINIMAX_IMAGE_PARAMS,
      ],
      validateBody: (body) => {
        const images = body["images"];
        if (Array.isArray(images)) {
          if (images.length < 1 || images.length > 16) return t("gen.rule.minimaxImage.imageCount", { count: String(images.length) });
          if (images.some((x) => {
            const o = x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : undefined;
            return !o || !(str(o["image_url"]) || str(o["url"]));
          })) {
            return t("gen.rule.minimaxImage.imageShape");
          }
        }
        return undefined;
      },
    },
  },
  doc: "https://cloud.tencent.com/document/product/1823/140911",
  validateBody: (body) => {
    const n = Number(body["n"]);
    if (body["n"] !== undefined && (!Number.isInteger(n) || n < 1 || n > 10)) return t("gen.rule.minimaxImage.badN", { n: JSON.stringify(body["n"]) });
    const oc = Number(body["output_compression"]);
    if (body["output_compression"] !== undefined && (!Number.isInteger(oc) || oc < 0 || oc > 100)) {
      return t("gen.rule.minimaxImage.badCompression", { n: JSON.stringify(body["output_compression"]) });
    }
    const size = str(body["size"]);
    if (size && size !== "auto") {
      if (has(body, "aspect_ratio") || has(body, "area")) return t("gen.rule.minimaxImage.sizeExclusive");
      const m = /^(\d+)x(\d+)$/.exec(size);
      const w = m ? Number(m[1]) : 0;
      const h = m ? Number(m[2]) : 0;
      if (!m || w * h < 655_360 || w * h > 20_000_000 || Math.max(w, h) / Math.min(w, h) > 3) {
        return t("gen.rule.minimaxImage.badSize", { size });
      }
    }
    const ar = str(body["aspect_ratio"]);
    if (ar) {
      const m = /^(\d+):(\d+)$/.exec(ar);
      const x = m ? Number(m[1]) : 0;
      const y = m ? Number(m[2]) : 0;
      if (!m || x < 1 || x > 300 || y < 1 || y > 300 || Math.max(x, y) / Math.min(x, y) > 3) {
        return t("gen.rule.minimaxImage.badRatio", { ratio: ar });
      }
    }
    return undefined;
  },
  parse: (resp) => {
    const data = resp["data"];
    const urls = urlsOf(data);
    if (urls.length || !Array.isArray(data)) return syncResult(urls, resp);
    const fmt = str(resp["output_format"]) ?? "jpeg";
    return syncResult(
      (data as Obj[]).map((item) => {
        const b64 = str(item["b64_json"]);
        return b64 ? dataUrlOf(imageMimeOf(b64, str(item["output_format"]) ?? fmt), b64) : "";
      }).filter(Boolean),
      resp,
    );
  },
};

// ---------------------------------------------------------------- 视频

const HY_VIDEO: FamilySpec = {
  id: "hy-video",
  kind: "video",
  models: ["hy-video-v1.5"],
  sync: false,
  sizeLimit: 10_000_000,
  formats: ["jpeg", "png"],
  params: [
    S("prompt", T("提示词（文生必填，图生可选）", "Prompt (required for text-to-video)")),
    S("negative_prompt", T("负向提示词", "Negative prompt")),
    S("image", T("首帧图 Base64（可传本地文件，自动转 data URL 前缀；与 image_url 二选一）", "First-frame image Base64 (local file allowed, data-URL prefixed; either this or image_url)"), { media: IMG("dataUrl") }),
    S("image_url", T("首帧图公网 URL（与 image 二选一）", "First-frame image public URL (either this or image)"), { media: IMG("urlOnly") }),
    N("n", T("输出视频数量", "Number of videos")),
    N("duration", T("视频时长（秒，当前固定 5）", "Duration in seconds (currently fixed at 5)")),
    S("aspect_ratio", T("宽高比（仅文生）", "Aspect ratio (text-to-video only)"), { choices: ["16:9", "9:16", "1:1", "4:3", "3:4"] }),
    S("resolution", T("清晰度（固定 720p）", "Resolution (fixed 720p)")),
    B("revise", T("提示词智能改写", "Smart prompt rewrite")),
    B("moderation", T("内容审核开关", "Content moderation")),
    N("seed", T("随机种子", "Random seed")),
    S("footnote", T("水印内容，≤16 字符", "Watermark text, <=16 chars")),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/137202",
  validateBody: (body) => {
    const hasImage = has(body, "image") || has(body, "image_url");
    if (has(body, "image") && has(body, "image_url")) return t("gen.rule.hyVideo.onlyOneImage");
    if (!hasImage && !has(body, "prompt")) return t("gen.rule.hyVideo.needInput");
    if (hasImage && has(body, "aspect_ratio")) return t("gen.rule.hyVideo.ratioT2vOnly");
    return undefined;
  },
  taskIdOf: (resp) => firstStr(resp, "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/hunyuan-video/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => result(normalizeState(resp["status"]), urlsOf(resp["videos"]), resp),
};

/** Kling 的 contents 数组字段 */
const KLING_CONTENT_FIELDS = (types: string[], extra: ParamField[] = [], urlDesc?: ParamText): ParamField[] => [
  F("type", "string", T("素材类型", "Block type"), { required: true, choices: types }),
  F("text", "string", T("提示词（type=prompt）", "Prompt text (type=prompt)")),
  F("url", "string", urlDesc ?? T("图片 / 视频素材（图片可为本地文件，视频仅 URL）", "Image / video material (image may be a local file; video URL only)")),
  F("element_id", "string", T("主体 ID（type=element）", "Element ID (type=element)")),
  ...extra,
  F("id", "string", T("素材索引 ID（多素材引用）", "Block index ID (multi-block reference)")),
];

const KLING_OPTIONS = O("options", T("通用配置", "Options"), [
  F("external_task_id", "string", T("自定义任务 ID（账号内唯一）", "Custom task ID (unique per account)")),
  F("watermark_info", "object", T("水印结果开关", "Watermarked result switch"), { fields: [F("enabled", "boolean", T("开关", "On/off"))] }),
]);

// ---- Kling 生视频（以《Kling 生视频调用指南》为准，文档 1823/135742） ----
const KV4 = "kling-video-v4";
const KV4_FLASH = "kling-video-v4-flash";
const KV3 = "kling-video-v3";
const KV3_TURBO = "kling-video-v3-turbo";
const KV26 = "kling-video-v2.6";
const KV25_TURBO = "kling-video-v2.5-turbo";
const KV3_OMNI = "kling-video-v3-omni";
const KO1 = "kling-video-o1";
const KMC30 = "kling-video-motion-control-v3.0";

const KLING_SET_RESOLUTION = F("resolution", "string", T("清晰度（v4 / V3 / V3-Omni：720p / 1080p / 4k；v4-flash 仅 720p；其余 720p / 1080p。默认 v4 1080p，其余 720p）", "Resolution (v4 / V3 / V3-Omni: 720p / 1080p / 4k; v4-flash: 720p only; others 720p / 1080p. Default 1080p for v4, 720p otherwise)"), { choices: ["720p", "1080p", "4k"] });
const KLING_SET_DYNAMIC_RANGE = F("dynamic_range", "string", T("动态范围（仅 v4：sdr 默认；hdr 需 resolution 显式为 1080p 或 4k，其余清晰度或默认值传 hdr 返回 400）", "Dynamic range (v4 only: sdr default; hdr requires resolution explicitly 1080p or 4k, other values or default with hdr returns 400)"), { models: [KV4], choices: ["sdr", "hdr"] });
const KLING_SET_RATIO = F("aspect_ratio", "string", T("画面宽高比（21:9 仅 v4 / v4-flash；默认 16:9）", "Aspect ratio (21:9: v4 / v4-flash only; default 16:9)"), { choices: ["16:9", "9:16", "1:1", "21:9"] });
const KLING_SET_RATIO_OMNI = F("aspect_ratio", "string", T("画面宽高比（21:9 / adaptive 仅 v4 / v4-flash，默认 adaptive；V3-Omni / O1 默认 16:9，无首帧时必填）", "Aspect ratio (21:9 / adaptive: v4 / v4-flash only, defaults to adaptive; V3-Omni / O1 default 16:9, required without a first frame)"), { choices: ["16:9", "9:16", "1:1", "21:9", "adaptive"] });
const KLING_SET_DURATION = F("duration", "integer", T("时长秒（v4 3~30；v4-flash 3~20；V3 / V3-Turbo / V3-Omni 3~15；O1 3~10；V2.6 / V2.5-Turbo 5 或 10；v4 系默认 10，其余 5）", "Duration sec (v4 3~30; v4-flash 3~20; V3 / V3-Turbo / V3-Omni 3~15; O1 3~10; V2.6 / V2.5-Turbo 5 or 10; v4 family defaults to 10, others 5)"));
const KLING_SET_MULTI_SHOT = (models: string[]) => F("multi_shot", "boolean", T("多镜头（默认 true）", "Multi-shot (default true)"), { models });
const KLING_SET_AUDIO = (choices: string[], desc: ParamText, models?: string[]) => F("audio", "string", desc, { choices, models });

/** 时长取值：区间（含端点，整数）或离散枚举 */
const KLING_DURATION: Record<string, { min: number; max: number } | number[]> = {
  [KV4]: { min: 3, max: 30 },
  [KV4_FLASH]: { min: 3, max: 20 },
  [KV3]: { min: 3, max: 15 },
  [KV3_TURBO]: { min: 3, max: 15 },
  [KV3_OMNI]: { min: 3, max: 15 },
  [KO1]: { min: 3, max: 10 },
  [KV26]: [5, 10],
  [KV25_TURBO]: [5, 10],
};

/** 各素材类型的必带字段 */
const KLING_BLOCK_NEEDS: Record<string, string[]> = {
  prompt: ["text"],
  first_frame: ["url"],
  middle_frame: ["url"],
  last_frame: ["url"],
  refer_image: ["url"],
  feature_video: ["url"],
  base_video: ["url"],
  image: ["url"],
  video: ["url"],
  style_refer_image: ["url"],
  subject_refer_image: ["url"],
  element: ["element_id"],
  voice: ["voice_id", "id"],
};

const blocksOf = (body: Obj): Obj[] => (Array.isArray(body["contents"]) ? (body["contents"] as Obj[]) : []).filter((b) => b && typeof b === "object");
const settingsOf = (body: Obj): Obj => {
  const s = body["settings"];
  return s && typeof s === "object" && !Array.isArray(s) ? (s as Obj) : {};
};

/** 中英加权提示词配额：英文 ÷ enMax + 非英文 ÷ otherMax ≤ 1（纯英文 / 纯非英文自然落在各自上限内） */
function klingQuotaError(text: string, enMax: number, otherMax: number, key: string, model: string): string | undefined {
  const chars = [...text];
  const en = chars.filter((c) => c.codePointAt(0)! < 128).length;
  const other = chars.length - en;
  return en / enMax + other / otherMax > 1 ? t("gen.rule.kling.promptQuota", { key, model, en, other, enMax, otherMax }) : undefined;
}

/**
 * 视频提示词长度：v4 系中英加权（26000 / 11000）；long 内的模型 ≤3072；其余 ≤2500。
 * long 按接口给：文生 [V3]、全能 [V3-Omni]、图生 []（图生 contents[].text 统一 ≤2500）
 */
function klingPromptError(model: string, text: string, key: string, long: string[]): string | undefined {
  if (model === KV4 || model === KV4_FLASH) return klingQuotaError(text, 26000, 11000, key, model);
  const len = [...text].length;
  const max = long.includes(model) ? 3072 : 2500;
  return len > max ? t("gen.check.tooLong", { key, len, max, model }) : undefined;
}

/** 视频 contents[].text 的长度校验（供 klingBlocksError） */
const klingVideoPrompt = (model: string, long: string[] = []) => (text: string) => klingPromptError(model, text, "contents[].text", long);

/**
 * contents 通用（视频 / 生图 v4 共用）：素材类型白名单、必带字段、text 只能放 type=prompt 块、id 唯一；
 * type=prompt 块的文本交 promptError 校验
 */
function klingBlocksError(model: string, blocks: Obj[], allowed: string[], promptError: (text: string) => string | undefined): string | undefined {
  const ids = new Set<string>();
  for (const b of blocks) {
    const type = String(b["type"] ?? "");
    if (!allowed.includes(type)) return t("gen.rule.kling.typeUnsupported", { type: type || "?", model, types: allowed.join(" / ") });
    for (const field of KLING_BLOCK_NEEDS[type] ?? []) {
      if (!has(b, field)) return t("gen.rule.kling.blockField", { type, field });
    }
    // Kling 1201：text 挂在素材块上会被识别为「没有 prompt 块」，报 prompt must have non-blank text
    if (type !== "prompt" && typeof b["text"] === "string" && b["text"].trim()) {
      return t("gen.rule.kling.textOnlyPrompt", { type });
    }
    const id = str(b["id"]);
    if (id) {
      if (ids.has(id)) return t("gen.rule.kling.dupId", { id });
      ids.add(id);
    }
    if (type === "prompt") {
      const err = promptError(str(b["text"]) ?? "");
      if (err) return err;
    }
  }
  return undefined;
}

/** settings 通用：4k / 1080p / 21:9 / adaptive 的模型限定、时长取值 */
function klingSettingsError(model: string, s: Obj): string | undefined {
  if (s["resolution"] === "4k" && model !== KV4 && model !== KV3 && model !== KV3_OMNI) return t("gen.rule.kling.res4k", { model });
  if (s["resolution"] === "1080p" && model === KV4_FLASH) return t("gen.rule.kling.flash720p");
  if (s["dynamic_range"] === "hdr" && s["resolution"] !== "1080p" && s["resolution"] !== "4k") return t("gen.rule.kling.hdrNeedsHd");
  const ratio = s["aspect_ratio"];
  if ((ratio === "21:9" || ratio === "adaptive") && model !== KV4 && model !== KV4_FLASH) return t("gen.rule.kling.ratioV4Only", { ratio, model });
  const spec = KLING_DURATION[model];
  if (spec && s["duration"] !== undefined) {
    const d = Number(s["duration"]);
    const okd = Array.isArray(spec) ? spec.includes(d) : Number.isInteger(d) && d >= spec.min && d <= spec.max;
    if (!okd) return t("gen.rule.kling.duration", { model, allowed: Array.isArray(spec) ? spec.join(" / ") : `${spec.min}~${spec.max}` });
  }
  return undefined;
}

const countOf = (types: string[], ...want: string[]): number => types.filter((x) => want.includes(x)).length;

/**
 * v4 系图片单张 ≤30MB（族级 sizeLimit 50MB 不适用）：本地文件已被编码为 data URL，
 * 按 Base64 载荷长度估算原始字节（误差 ≤2B）；远程 URL 大小由服务端校验
 */
const klingV4ImageTooLarge = (blocks: Obj[]): boolean =>
  blocks.some((b) => {
    if (!["first_frame", "middle_frame", "last_frame", "refer_image"].includes(String(b["type"]))) return false;
    const u = typeof b["url"] === "string" ? (b["url"] as string) : "";
    return /^data:image\//i.test(u) && Math.floor(((u.length - u.indexOf(",") - 1) * 3) / 4) > 30_000_000;
  });

function klingParse(resp: Obj): TaskResult {
  // 查询响应是 data 数组（每项一个任务），也兼容单对象
  const data = resp["data"];
  const item = (Array.isArray(data) ? data[0] : data ?? resp) as Obj;
  return result(normalizeState(item["status"] ?? item["task_status"]), urlsOf(item["outputs"]), item);
}

const KLING_VIDEO: FamilySpec = {
  id: "kling-video",
  vendor: "kling",
  // 族级上限取最大者（v4 纯英文 26000）；按模型的精确上限（v4 中英加权 / V3 3072 / 其余 2500）在 validateBody 里校验
  maxPromptChars: 26000,
  kind: "video",
  models: [KV4, KV4_FLASH, KV3, KV3_TURBO, KV26, KV25_TURBO],
  sync: false,
  sizeLimit: 50_000_000,
  formats: ["jpeg", "png"],
  doc: "https://cloud.tencent.com/document/product/1823/135742",
  apis: {
    "text-to-video": {
      params: [
        PROMPT(T("提示词（v4 系：纯英文 ≤26000 / 纯非英文 ≤11000，混合按 英文÷26000+非英文÷11000≤1；V3 ≤3072 且支持多镜头语法；V3-Turbo / V2.6 / V2.5-Turbo ≤2500）", "Prompt (v4 family: English <=26000 / non-English <=11000, mixed: en/26000+other/11000<=1; V3 <=3072 with multi-shot syntax; V3-Turbo / V2.6 / V2.5-Turbo <=2500)")),
        O("settings", T("输出配置（v4 系 / V3-Turbo / V2.5-Turbo 仅 resolution / aspect_ratio / duration）", "Output settings (v4 family / V3-Turbo / V2.5-Turbo: resolution / aspect_ratio / duration only)"), [
          KLING_SET_RESOLUTION,
          KLING_SET_RATIO,
          KLING_SET_DURATION,
          KLING_SET_MULTI_SHOT([KV3]),
          KLING_SET_AUDIO(["native", "off"], T("音频（native 原生音频 / off 默认；V2.6 native 仅 1080p）", "Audio (native / off by default; V2.6 native requires 1080p)"), [KV3, KV26]),
          KLING_SET_DYNAMIC_RANGE,
        ]),
        KLING_OPTIONS,
      ],
      validateBody: (body) => {
        const model = str(body["model"]) ?? "";
        const s = settingsOf(body);
        if (typeof body["prompt"] === "string") {
          const err = klingPromptError(model, body["prompt"], "prompt", [KV3]);
          if (err) return err;
        }
        const err = klingSettingsError(model, s);
        if (err) return err;
        if (model === KV26 && s["audio"] === "native" && s["resolution"] !== "1080p") return t("gen.rule.kling.v26Native1080p");
        return undefined;
      },
    },
    "image-to-video": {
      params: [
        A("contents", T("参考素材集合（须含 prompt 与 first_frame；v4 支持 middle_frame，尾帧可选（V3-Turbo 除外）；v4-flash 仅 prompt / first_frame；element 仅 V3 ≤3 个；voice 仅 V2.6 ≤2 个；图片 url 可为本地文件，v4 单张 ≤30MB）", "Reference blocks (prompt and first_frame required; v4 supports middle_frame, last_frame optional (not V3-Turbo); v4-flash: prompt / first_frame only; element: V3 only, <=3; voice: V2.6 only, <=2; image url may be a local file, v4 <=30MB each)"), {
          required: true,
          media: IMG("dataUrl", ["url"]),
          fields: KLING_CONTENT_FIELDS(["prompt", "first_frame", "middle_frame", "last_frame", "element", "voice"], [F("voice_id", "string", T("音色 ID（type=voice，需同时给 id）", "Voice ID (type=voice; id required too)"))]),
        }),
        O("settings", T("输出配置（图生无 aspect_ratio，画幅跟随首帧）", "Output settings (no aspect_ratio; follows the first frame)"), [
          KLING_SET_RESOLUTION,
          KLING_SET_DURATION,
          KLING_SET_MULTI_SHOT([KV3]),
          KLING_SET_AUDIO(["native", "off"], T("音频（native / off 默认；引用音色时不能为 off；V2.6 native 仅 1080p）", "Audio (native / off by default; cannot be off with a voice; V2.6 native requires 1080p)"), [KV3, KV26]),
          KLING_SET_DYNAMIC_RANGE,
        ]),
        KLING_OPTIONS,
      ],
      validateBody: (body) => {
        const model = str(body["model"]) ?? "";
        const s = settingsOf(body);
        const blocks = blocksOf(body);
        if (model === KV4 && klingV4ImageTooLarge(blocks)) return t("gen.rule.kling.v4ImageMax30m");
        const types = blocks.map((b) => String(b["type"]));
        const allowed: Record<string, string[]> = {
          [KV4]: ["prompt", "first_frame", "middle_frame", "last_frame"],
          [KV4_FLASH]: ["prompt", "first_frame"],
          [KV3]: ["prompt", "first_frame", "last_frame", "element"],
          [KV26]: ["prompt", "first_frame", "last_frame", "voice"],
          [KV3_TURBO]: ["prompt", "first_frame"],
          [KV25_TURBO]: ["prompt", "first_frame", "last_frame"],
        };
        const err = klingBlocksError(model, blocks, allowed[model] ?? [], klingVideoPrompt(model)) ?? klingSettingsError(model, s);
        if (err) return err;
        if (!types.includes("prompt") || !types.includes("first_frame")) return t("gen.rule.kling.i2vNeedPromptFrame");
        if (countOf(types, "first_frame") > 1 || countOf(types, "middle_frame") > 1 || countOf(types, "last_frame") > 1) return t("gen.rule.kling.oneFrameEach");
        if (countOf(types, "element") > 3) return t("gen.rule.kling.tooMany", { type: "element", max: 3 });
        if (countOf(types, "voice") > 2) return t("gen.rule.kling.tooMany", { type: "voice", max: 2 });
        if (types.includes("voice") && (s["audio"] === undefined || s["audio"] === "off")) return t("gen.rule.kling.voiceNeedsAudio");
        const lastFrame = types.includes("last_frame");
        if (model === KV26 && lastFrame && s["resolution"] !== undefined && s["resolution"] !== "720p") return t("gen.rule.kling.v26Frames720p");
        if (model === KV26 && s["audio"] === "native" && s["resolution"] !== "1080p") return t("gen.rule.kling.v26Native1080p");
        if (model === KV25_TURBO && lastFrame && s["resolution"] !== "1080p") return t("gen.rule.kling.v25Frames1080p");
        return undefined;
      },
    },
  },
  taskIdOf: (resp) => firstStr(resp, "data.task_id", "data.id", "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/kling/tasks/${encodeURIComponent(id)}` }),
  parse: klingParse,
};

/**
 * Kling 全能视频（omni-video）：v4 / v4-flash / V3-Omni / O1。
 * 族 models 只放 V3-Omni / O1（模型 ID 全局唯一，v4 系归 kling-video 族）；接口白名单在 APIS 里单独加 v4 / v4-flash。
 */
const KLING_VIDEO_OMNI: FamilySpec = {
  id: "kling-video-omni",
  vendor: "kling",
  // contents[].text 的按模型上限在 validateBody 里校验（顶层无 prompt）
  maxPromptChars: 26000,
  kind: "video",
  models: [KV3_OMNI, KO1],
  sync: false,
  sizeLimit: 50_000_000,
  formats: ["jpeg", "png"],
  params: [
    A("contents", T("多模态参考素材集合（V3-Omni / O1：图片 / 视频 url 均可为本地文件，图片 jpg/jpeg/png ≤50MB，视频 mp4/mov ≤75MB；v4 / v4-flash：视频 URL ≤300MB / 本地 mp4/mov ≤75MB，图片 ≤30MB ≤10 张，参考视频 ≤5 段，主体 ≤7，音色 ≤3（v4-flash 不支持 middle_frame / last_frame / voice），素材合计 ≤15，可在 prompt 中以 @image_1 / @video_1 / @element_1 引用）", "Multimodal reference blocks (V3-Omni / O1: image / video url may be local files, image jpg/jpeg/png <=50MB, video mp4/mov <=75MB; v4 / v4-flash: video URL <=300MB or local mp4/mov <=75MB, images <=30MB and <=10, videos <=5, elements <=7, voices <=3 (v4-flash: no middle_frame / last_frame / voice), <=15 in total; reference as @image_1 / @video_1 / @element_1)"), {
      required: true,
      media: AUTO("dataUrl", ["url"], { formats: ["mp4", "mov"], maxBytes: 75_000_000 }),
      fields: KLING_CONTENT_FIELDS(
        ["prompt", "first_frame", "middle_frame", "last_frame", "refer_image", "feature_video", "base_video", "element", "voice"],
        [F("voice_id", "string", T("音色 ID（type=voice，需同时给 id，prompt 中以 @id 引用）", "Voice ID (type=voice; id required too, referenced as @id)"))],
        T("图片 / 视频素材（V3-Omni / O1 / v4 均可为本地文件，视频 mp4/mov ≤75MB；v4 URL 视频 ≤300MB，图片本地 ≤30MB）", "Image / video material (V3-Omni / O1 / v4: local files allowed, video mp4/mov <=75MB; v4 URL video <=300MB, local images <=30MB)"),
      ),
    }),
    O("settings", T("输出配置（V3-Omni / O1 无首帧时 aspect_ratio 必填，含参考视频场景；v4 / v4-flash 另支持 audio（native / original），不支持 multi_shot）", "Output settings (V3-Omni / O1: aspect_ratio required without a first frame, reference videos included; v4 / v4-flash also support audio (native / original), no multi_shot)"), [
      KLING_SET_RESOLUTION,
      KLING_SET_RATIO_OMNI,
      KLING_SET_DURATION,
      KLING_SET_MULTI_SHOT([KV3_OMNI]),
      KLING_SET_AUDIO(["native", "original", "off"], T("音频（v4 / v4-flash：native / original，默认 native；V3-Omni：native / original / off，默认 off；O1：original / off，默认 off；original=保留参考视频原声）", "Audio (v4 / v4-flash: native / original, default native; V3-Omni: native / original / off, default off; O1: original / off, default off; original keeps the reference video's sound)")),
      KLING_SET_DYNAMIC_RANGE,
    ]),
    KLING_OPTIONS,
  ],
  doc: "https://cloud.tencent.com/document/product/1823/135742",
  requestNote: T(
    '视频编辑 / 视频参考示例（无首帧时 settings.aspect_ratio 必填，参考视频场景也一样）：\n--contents \'[{"type":"prompt","text":"把背景换成夜景"},{"type":"base_video","url":"https://…/in.mp4"}]\' --settings \'{"aspect_ratio":"16:9"}\'\n参考视频（feature_video / base_video）的像素宽高比（SAR）须严格为 1:1，否则报 PAR should be 1:1；先转码：ffmpeg -i in.mp4 -vf setsar=1 -c:a copy out.mp4',
    'Video edit / reference example (settings.aspect_ratio is required without a first frame, reference videos included):\n--contents \'[{"type":"prompt","text":"night background"},{"type":"base_video","url":"https://…/in.mp4"}]\' --settings \'{"aspect_ratio":"16:9"}\'\nReference videos (feature_video / base_video) need a sample aspect ratio (SAR) of exactly 1:1, otherwise "PAR should be 1:1"; re-encode first: ffmpeg -i in.mp4 -vf setsar=1 -c:a copy out.mp4',
  ),
  validateBody: (body) => {
    const model = str(body["model"]) ?? "";
    const s = settingsOf(body);
    const blocks = blocksOf(body);
    const types = blocks.map((b) => String(b["type"]));
    const all = ["prompt", "first_frame", "middle_frame", "last_frame", "refer_image", "feature_video", "base_video", "element", "voice"];
    const err = klingBlocksError(model, blocks, all, klingVideoPrompt(model, [KV3_OMNI])) ?? klingSettingsError(model, s);
    if (err) return err;
    if (countOf(types, "first_frame") > 1 || countOf(types, "middle_frame") > 1 || countOf(types, "last_frame") > 1) return t("gen.rule.kling.oneFrameEach");
    if (types.includes("last_frame") && !types.includes("first_frame")) return t("gen.rule.kling.lastNeedsFirst");
    const images = countOf(types, "first_frame", "middle_frame", "last_frame", "refer_image");
    const videos = countOf(types, "feature_video", "base_video");
    const elements = countOf(types, "element");
    const voices = countOf(types, "voice");

    if (model === KV4 || model === KV4_FLASH) {
      // v4 / v4-flash：支持 base_video 视频编辑与 settings.audio（native / original，默认 native）
      if (model === KV4_FLASH && types.some((x) => x === "middle_frame" || x === "last_frame" || x === "voice")) {
        return t("gen.rule.omni.flashBlocks");
      }
      if (s["audio"] === "off") return t("gen.rule.omni.v4AudioOff");
      if (klingV4ImageTooLarge(blocks)) return t("gen.rule.kling.v4ImageMax30m");
      if (images > 10) return t("gen.rule.kling.tooMany", { type: "image", max: 10 });
      if (videos > 5) return t("gen.rule.kling.tooMany", { type: "feature_video", max: 5 });
      // 调用指南另有「有视频角色主体时，视频角色主体与参考视频合计 ≤5」：element 块只有 element_id、
      // 不区分图片/视频主体，本地无从判定，交服务端校验（主体 ≤7 已在下方拦截）
      if (elements > 7) return t("gen.rule.kling.tooMany", { type: "element", max: 7 });
      if (voices > 3) return t("gen.rule.kling.tooMany", { type: "voice", max: 3 });
      if (images + videos + elements + voices > 15) return t("gen.rule.kling.v4TotalMax");
      return undefined;
    }

    // V3-Omni / O1：aspect_ratio 仅在有首帧时可省（画幅跟随首帧）；feature_video 参考、base_video 编辑都必填
    if (!types.includes("first_frame") && !has(s, "aspect_ratio")) {
      const video = types.find((x) => x === "feature_video" || x === "base_video");
      return video ? t("gen.rule.omni.ratioWithVideo", { video }) : t("gen.rule.omni.ratioNoFirstFrame");
    }
    if (videos > 1) return t("gen.rule.kling.tooMany", { type: "feature_video / base_video", max: 1 });
    if (types.includes("feature_video") && types.includes("last_frame")) return t("gen.rule.kling.featureNoLastFrame");
    if (types.includes("base_video")) {
      if (types.includes("first_frame") || types.includes("last_frame")) return t("gen.rule.kling.baseNoFrames");
      if (s["multi_shot"] === true) return t("gen.rule.kling.baseNoMultiShot");
      if (s["audio"] === "native") return t("gen.rule.kling.baseNoNative");
    }
    const refMax = videos ? 4 : 7;
    if (countOf(types, "refer_image") + elements > refMax) return t("gen.rule.kling.referMax", { max: refMax });
    if (voices > 2) return t("gen.rule.kling.tooMany", { type: "voice", max: 2 });
    if (voices && (s["audio"] === undefined || s["audio"] === "off")) return t("gen.rule.kling.voiceNeedsAudio");
    if (model === KO1) {
      if (s["audio"] === "native") return t("gen.rule.kling.o1Audio");
      if (types.includes("last_frame") && (types.includes("refer_image") || elements)) return t("gen.rule.kling.o1FramesExclusive");
      // O1：除提示词与首帧外没有其他参考（参考图 / 尾帧 / 主体 / 视频）时，时长只支持 5 / 10
      const onlyPromptOrFirstFrame = types.every((x) => x === "prompt" || x === "first_frame");
      if (onlyPromptOrFirstFrame && s["duration"] !== undefined && ![5, 10].includes(Number(s["duration"]))) return t("gen.rule.omni.o1Duration");
    }
    if (model === KV3_OMNI && types.includes("feature_video")) {
      if (s["audio"] !== undefined && s["audio"] !== "off") return t("gen.rule.kling.featureAudioOff");
      if (s["multi_shot"] === false) return t("gen.rule.kling.featureMultiShot");
    }
    return undefined;
  },
  taskIdOf: (resp) => firstStr(resp, "data.task_id", "data.id", "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/kling/tasks/${encodeURIComponent(id)}` }),
  parse: klingParse,
};

/** Kling 动作控制：形象参考图 + 动作参考视频 */
const KLING_MOTION_CONTROL: FamilySpec = {
  id: "kling-motion-control",
  vendor: "kling",
  maxPromptChars: 2500,
  kind: "video",
  models: ["kling-video-motion-control-v3.0", "kling-video-motion-control-v2.6"],
  sync: false,
  sizeLimit: 50_000_000,
  formats: ["jpeg", "png"],
  params: [
    A("contents", T("参考素材合集（须含 type=image 形象图与 type=video 动作视频，图片 / 视频 url 均可为本地文件，视频 mp4/mov ≤75MB；element 仅 v3.0 且最多 1 个，需同时给 id；prompt ≤2500）", "Reference blocks (type=image character image and type=video motion video required, image / video url may be local files, video mp4/mov <=75MB; element: v3.0 only, at most 1, id required; prompt <=2500)"), {
      required: true,
      media: AUTO("dataUrl", ["url"], { formats: ["mp4", "mov"], maxBytes: 75_000_000 }),
      fields: KLING_CONTENT_FIELDS(
        ["prompt", "image", "video", "element"],
        [],
        T("图片 / 视频素材（均可为本地文件，视频 mp4/mov ≤75MB）", "Image / video material (local files allowed, video mp4/mov <=75MB)"),
      ),
    }),
    O("settings", T("输出配置（无 duration，输出时长跟随动作视频）", "Output settings (no duration; follows the motion video)"), [
      F("character_orientation", "string", T("人物朝向：image 与形象图一致（参考视频 ≤10s）/ video 与动作视频一致（≤30s）；引用主体时只能 video", "Character orientation: image (motion video <=10s) / video (<=30s); must be video with an element"), { required: true, choices: ["image", "video"] }),
      KLING_SET_AUDIO(["original", "off"], T("音频（original 保留参考视频原声，默认 / off 无声）", "Audio (original keeps the reference sound, default / off silent)")),
      F("resolution", "string", T("清晰度（默认 720p）", "Resolution (default 720p)"), { choices: ["720p", "1080p"] }),
    ], { required: true }),
    KLING_OPTIONS,
  ],
  doc: "https://cloud.tencent.com/document/product/1823/135742",
  validateBody: (body) => {
    const model = str(body["model"]) ?? "";
    const blocks = blocksOf(body);
    const types = blocks.map((b) => String(b["type"]));
    if (!types.includes("image")) return t("gen.rule.motion.needImage");
    if (!types.includes("video")) return t("gen.rule.motion.needVideo");
    const allowed = model === KMC30 ? ["prompt", "image", "video", "element"] : ["prompt", "image", "video"];
    const err = klingBlocksError(model, blocks, allowed, klingVideoPrompt(model));
    if (err) return err;
    if (countOf(types, "element") > 1) return t("gen.rule.kling.tooMany", { type: "element", max: 1 });
    if (blocks.some((b) => b["type"] === "element" && !has(b, "id"))) return t("gen.rule.kling.blockField", { type: "element", field: "id" });
    if (types.includes("element") && settingsOf(body)["character_orientation"] !== "video") return t("gen.rule.motion.elementOrientation");
    return undefined;
  },
  taskIdOf: (resp) => firstStr(resp, "data.task_id", "data.id", "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/kling/tasks/${encodeURIComponent(id)}` }),
  parse: klingParse,
};

// ---- Kling 生图 v4 / v4-long（contents + settings 组织参数，共用 kling-image 查询） ----

const KI4 = "kling-image-v4";
const KI4_LONG = "kling-image-v4-long";
const KI4_TYPES = ["prompt", "refer_image", "element"];
const KI4_LONG_TYPES = ["prompt", "refer_image", "style_refer_image", "subject_refer_image"];
const KI4_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9", "auto"];

/** 生图 v4 contents：非空、至少一个 type=prompt 且文本非空、提示词中英加权配额，其余同 klingBlocksError */
function klingImageContentsError(model: string, blocks: Obj[], allowed: string[], enMax: number, otherMax: number): string | undefined {
  if (!blocks.length) return t("gen.rule.klingImageV4.contentsEmpty");
  const err = klingBlocksError(model, blocks, allowed, (text) =>
    text.trim() ? klingQuotaError(text, enMax, otherMax, "contents[].text", model) : t("gen.rule.klingImageV4.promptEmpty"),
  );
  if (err) return err;
  return blocks.some((b) => b["type"] === "prompt") ? undefined : t("gen.rule.klingImageV4.needPrompt");
}

const KLING_IMAGE_V4_OPTIONS = O("options", T("通用配置（callback_url / external_task_id 暂不支持，请勿传入）", "Options (callback_url / external_task_id are not supported yet; do not pass them)"), [
  F("watermark_info", "object", T("水印结果开关（默认 false）", "Watermarked result switch (default false)"), { fields: [F("enabled", "boolean", T("开关", "On/off"))] }),
]);

const KLING_IMAGE_V4: FamilySpec = {
  id: "kling-image-v4",
  vendor: "kling",
  kind: "image",
  models: [KI4, KI4_LONG],
  sync: false,
  sizeLimit: 30_000_000,
  formats: ["jpeg", "png"],
  doc: "https://cloud.tencent.com/document/product/1823/138803",
  apis: {
    "image-generation": {
      models: [KI4],
      params: [
        A("contents", T("参考素材合集（须至少含一个 type=prompt 元素；refer_image 图片与 element 主体合计 ≤10；url 支持公网 URL 或本地文件（jpg/jpeg/png ≤30MB，宽高 ≥300px，宽高比 2:5~5:2，本地文件转 Base64）；素材设 id 后可在提示词中以 @id 引用）", "Reference blocks (at least one type=prompt; refer_image + element <=10; url accepts a public URL or local file (jpg/jpeg/png <=30MB, >=300px per side, ratio 2:5~5:2, local files become Base64); set an id to reference it as @id in the prompt)"), {
          required: true,
          media: IMG("raw", ["url"]),
          fields: [
            F("type", "string", T("素材类型：prompt 提示词 / refer_image 参考图 / element 主体库主体（图片与主体合计 ≤10，提示词不占参考名额）", "Block type: prompt / refer_image / element (images + elements <=10; prompts do not count)"), { required: true, choices: KI4_TYPES }),
            F("text", "string", T("提示词（type=prompt 时必填非空；纯英文 ≤50000 / 纯非英文 ≤21000，混合按 英文÷50000+非英文÷21000≤1）", "Prompt (required non-empty for type=prompt; English <=50000 / non-English <=21000, mixed: en/50000+other/21000<=1)"), { appliesWhen: { field: "type", values: ["prompt"] } }),
            F("url", "string", T("参考图（type=refer_image；公网 URL 或本地文件，jpg/jpeg/png ≤30MB，宽高 ≥300px，宽高比 2:5~5:2）", "Reference image (type=refer_image; public URL or local file, jpg/jpeg/png <=30MB, >=300px per side, ratio 2:5~5:2)"), { appliesWhen: { field: "type", values: ["refer_image"] } }),
            F("element_id", "string", T("主体库主体 ID（type=element；仅支持多图主体）", "Element ID from the subject library (type=element; multi-image subjects only)"), { appliesWhen: { field: "type", values: ["element"] } }),
            F("id", "string", T("素材索引 ID（提示词中以 @id 引用，同一任务内唯一）", "Block index ID (referenced as @id, unique within a task)"), { appliesWhen: { field: "type", values: ["refer_image", "element"] } }),
          ],
        }),
        O("settings", T("输出设置（默认 single / 2k / auto）", "Output settings (default single / 2k / auto)"), [
          F("result_type", "string", T("结果类型：single 单图（默认）/ series 系列组图", "Result type: single (default) / series"), { choices: ["single", "series"] }),
          F("n", "integer", T("单图模式张数 [1, 9]（默认 1；result_type=series 时无效）", "Images in single mode [1, 9] (default 1; ignored for series)"), { min: 1, max: 9 }),
          F("series_amount", "json", T("组图张数：2~10 或 auto（默认 4；仅 result_type=series 生效）", "Series amount: 2-10 or auto (default 4; series only)"), { choices: ["2", "3", "4", "5", "6", "7", "8", "9", "10", "auto"] }),
          F("resolution", "string", T("清晰度（默认 2k）", "Resolution (default 2k)"), { choices: ["2k", "4k", "8k"] }),
          F("aspect_ratio", "string", T("宽高比（默认 auto）", "Aspect ratio (default auto)"), { choices: KI4_RATIOS }),
        ]),
        KLING_IMAGE_V4_OPTIONS,
      ],
      validateBody: (body) => {
        const blocks = blocksOf(body);
        const err = klingImageContentsError(KI4, blocks, KI4_TYPES, 50_000, 21_000);
        if (err) return err;
        const refs = blocks.filter((b) => b["type"] === "refer_image" || b["type"] === "element").length;
        if (refs > 10) return t("gen.rule.klingImageV4.refsMax", { max: 10 });
        const s = settingsOf(body);
        const n = s["n"];
        if (n !== undefined && (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 9)) return t("gen.rule.klingImageV4.n");
        const amount = s["series_amount"];
        if (amount !== undefined && amount !== "auto") {
          if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 2 || amount > 10) return t("gen.rule.klingImageV4.seriesAmount");
        }
        return undefined;
      },
    },
    "long-image-generation": {
      models: [KI4_LONG],
      params: [
        A("contents", T("参考素材合集（非空，且须至少含一个 type=prompt 元素；不支持 element；ecommerce 用 refer_image 传 1~3 张商品图，webpage 用 style_refer_image 风格图 / subject_refer_image 主体图；url 支持公网 URL 或本地文件（jpg/jpeg/png ≤30MB，宽高 ≥300px，宽高比 2:5~5:2）；素材设 id 后可在提示词中以 @id 引用）", "Reference blocks (non-empty, at least one type=prompt; element is not supported; ecommerce takes 1-3 refer_image product images, webpage uses style_refer_image / subject_refer_image; url accepts a public URL or local file (jpg/jpeg/png <=30MB, >=300px per side, ratio 2:5~5:2); set an id to reference it as @id in the prompt)"), {
          required: true,
          media: IMG("raw", ["url"]),
          fields: [
            F("type", "string", T("素材类型：prompt 提示词 / refer_image 商品参考图（ecommerce）/ style_refer_image 风格参考图 / subject_refer_image 主体参考图（webpage）", "Block type: prompt / refer_image product image (ecommerce) / style_refer_image / subject_refer_image (webpage)"), { required: true, choices: KI4_LONG_TYPES }),
            F("text", "string", T("提示词（type=prompt 时必填非空；纯英文 ≤166000 / 纯非英文 ≤71000，混合按 英文÷166000+非英文÷71000≤1）", "Prompt (required non-empty for type=prompt; English <=166000 / non-English <=71000, mixed: en/166000+other/71000<=1)"), { appliesWhen: { field: "type", values: ["prompt"] } }),
            F("url", "string", T("参考图（refer_image / style_refer_image / subject_refer_image；公网 URL 或本地文件，jpg/jpeg/png ≤30MB）", "Reference image (refer_image / style_refer_image / subject_refer_image; public URL or local file, jpg/jpeg/png <=30MB)"), { appliesWhen: { field: "type", values: ["refer_image", "style_refer_image", "subject_refer_image"] } }),
            F("id", "string", T("素材索引 ID（提示词中以 @id 引用，同一任务内唯一）", "Block index ID (referenced as @id, unique within a task)"), { appliesWhen: { field: "type", values: ["refer_image", "style_refer_image", "subject_refer_image"] } }),
          ],
        }),
        O("settings", T("输出设置（skill 选电商详情页或网页设计）", "Output settings (skill selects ecommerce detail page or webpage design)"), [
          F("skill", "string", T("场景：ecommerce 电商详情页 / webpage 网页设计", "Scene: ecommerce detail page / webpage design"), { required: true, choices: ["ecommerce", "webpage"] }),
          F("length", "string", T("页面长度：short（约 2~5 功能页）/ medium（默认，约 6~10）/ long（约 11~18）；仅 skill=ecommerce 生效", "Page length: short (~2-5 sections) / medium (default, ~6-10) / long (~11-18); skill=ecommerce only"), { choices: ["short", "medium", "long"] }),
          F("resolution", "string", T("清晰度（默认 1k）", "Resolution (default 1k)"), { choices: ["1k", "2k"] }),
        ], { required: true }),
        KLING_IMAGE_V4_OPTIONS,
      ],
      validateBody: (body) => {
        const blocks = blocksOf(body);
        const err = klingImageContentsError(KI4_LONG, blocks, KI4_LONG_TYPES, 166_000, 71_000);
        if (err) return err;
        const s = settingsOf(body);
        const skill = str(s["skill"]) ?? "";
        if (!skill) return t("gen.rule.klingImageV4.longSkillRequired");
        if (skill !== "ecommerce" && skill !== "webpage") return t("gen.rule.klingImageV4.longSkillChoices");
        const count = (type: string) => blocks.filter((b) => b["type"] === type).length;
        if (skill === "ecommerce") {
          if (count("style_refer_image") || count("subject_refer_image")) return t("gen.rule.klingImageV4.longEcommerceRefs");
          const n = count("refer_image");
          if (n < 1 || n > 3) return t("gen.rule.klingImageV4.longEcommerceImages", { n });
        } else if (count("refer_image")) {
          return t("gen.rule.klingImageV4.longWebpageRef");
        }
        return undefined;
      },
    },
  },
  taskIdOf: (resp) => firstStr(resp, "data.id", "id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/kling-image/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => {
    // 查询响应 data 为数组（v3 系列是对象）：取首个任务，结果在 outputs[]
    const data = resp["data"];
    const item = (Array.isArray(data) ? data[0] : data ?? resp) as Obj | undefined;
    const outputs = item?.["outputs"];
    return result(normalizeState(item?.["status"] ?? item?.["task_status"]), urlsOf(outputs), item, urlsOf(outputs, "watermark_url"));
  },
};

// Vidu 四个接口的字段（按官方调用指南各接口的字段表）
const VIDU_DURATION = N("duration", T("时长秒（q4-preview 3~16；q3 系 1~16；q2 系 1~10）", "Duration sec (q4-preview: 3~16; q3: 1~16; q2: 1~10)"));
const VIDU_RESOLUTION = S("resolution", T("分辨率（2K / 4K 仅 q4-preview）", "Resolution (2K / 4K: q4-preview only)"), { choices: ["540p", "720p", "1080p", "2K", "4K"] });
const VIDU_RATIO = S("aspect_ratio", T("宽高比", "Aspect ratio"), { choices: ["16:9", "9:16", "3:4", "4:3", "1:1"] });
const VIDU_MOVEMENT = S("movement_amplitude", T("运动幅度（默认 auto；q2/q3 系、q4-preview 不生效）", "Movement amplitude (default auto; not for q2/q3/q4-preview)"), { choices: ["auto", "small", "medium", "large"] });
const VIDU_BGM = B("bgm", T("背景音乐（q3 系、q4-preview 不生效）", "Background music (not for q3/q4-preview)"));
const VIDU_AUDIO = B("audio", T("音画同出（q3 系、q4-preview；q3 默认 true）", "Audio-video output (q3 / q4-preview; default true on q3)"));
const VIDU_AUDIO_TYPE = S("audio_type", T("音频类型（audio=true 时必填，默认 all）", "Audio type (required when audio=true, default all)"), { choices: ["all", "speech_only", "sound_effect_only"] });
const VIDU_TAIL: ParamSpec[] = [
  N("seed", T("随机种子（0 或不传 = 随机）", "Random seed (0/absent = random)")),
  S("payload", T("透传参数（≤1,048,576 字符）", "Passthrough payload (<=1,048,576 chars)")),
  B("watermark", T("是否加水印（默认 false）", "Add watermark (default false)")),
  S("wm_url", T("自定义水印图 URL", "Custom watermark image URL")),
];
const VIDU_IS_REC = B("is_rec", T("推荐提示词（多耗 10 积分/任务）", "Recommended prompt (+10 credits/task)"));
const VIDU_IMAGES = (desc: ParamText, required: boolean) => A("images", desc, { required, media: IMG("dataUrl") });

const VIDU_VIDEO: FamilySpec = {
  id: "vidu-video",
  vendor: "vidu",
  maxPromptChars: 5000,
  kind: "video",
  models: ["vidu-video-q4-preview", "vidu-video-q3-turbo", "vidu-video-q3-pro", "vidu-video-q3", "vidu-video-q2", "vidu-video-q2-pro", "vidu-video-q2-turbo"],
  sync: false,
  sizeLimit: 15_000_000,
  formats: ["jpeg", "png", "webp"],
  doc: "https://cloud.tencent.com/document/product/1823/135756",
  apis: {
    "text-to-video": {
      models: ["vidu-video-q3-turbo", "vidu-video-q3-pro", "vidu-video-q2"],
      params: [
        PROMPT(T("提示词（≤5000 字符）", "Prompt (<=5000 chars)")),
        S("style", T("风格（默认 general；q2/q3 不生效）", "Style (default general; not for q2/q3)"), { choices: ["general", "anime"] }),
        VIDU_DURATION,
        VIDU_RATIO,
        VIDU_RESOLUTION,
        VIDU_MOVEMENT,
        VIDU_BGM,
        VIDU_AUDIO,
        VIDU_AUDIO_TYPE,
        ...VIDU_TAIL,
      ],
    },
    "image-to-video": {
      models: ["vidu-video-q4-preview", "vidu-video-q3-turbo", "vidu-video-q3-pro", "vidu-video-q2-pro", "vidu-video-q2-turbo"],
      params: [
        VIDU_IMAGES(T("首帧图（1 张，URL 或本地文件）", "First-frame image (1; URL or local file)"), true),
        S("prompt", T("提示词（≤5000 字符）", "Prompt (<=5000 chars)")),
        VIDU_AUDIO,
        VIDU_AUDIO_TYPE,
        S("voice_id", T("音色 ID（q3 系不生效）", "Voice ID (not for q3 series)")),
        VIDU_IS_REC,
        VIDU_BGM,
        VIDU_DURATION,
        VIDU_RESOLUTION,
        VIDU_MOVEMENT,
        ...VIDU_TAIL,
      ],
    },
    "start-end-to-video": {
      models: ["vidu-video-q3-turbo", "vidu-video-q3-pro", "vidu-video-q2-pro", "vidu-video-q2-turbo"],
      params: [
        VIDU_IMAGES(T("首尾帧（2 张，分辨率相近；URL 或本地文件）", "First and last frames (2, similar resolution; URL or local file)"), true),
        S("prompt", T("提示词（≤5000 字符）", "Prompt (<=5000 chars)")),
        VIDU_IS_REC,
        N("duration", T("时长秒（q3 系 1~16；q2 系 1~8）", "Duration sec (q3: 1~16; q2: 1~8)")),
        VIDU_RESOLUTION,
        VIDU_MOVEMENT,
        VIDU_AUDIO,
        VIDU_BGM,
        ...VIDU_TAIL,
      ],
    },
    "reference-to-video": {
      models: ["vidu-video-q4-preview", "vidu-video-q3-turbo", "vidu-video-q3", "vidu-video-q2-pro", "vidu-video-q2"],
      params: [
        A("subjects", T("主体集合（方式一；与 images/videos 二选一；prompt 中 @name 引用）", "Subjects (mode 1; either this or images/videos; referenced as @name)"), {
          media: [IMG("dataUrl", ["images"]), MEDIA("dataUrl", ["videos"], { formats: ["mp4", "avi", "mov"], maxBytes: 20_000_000 })],
          fields: [
            F("name", "string", T("主体名称（prompt 中 @name 引用）", "Subject name (@name in prompt)"), { required: true }),
            F("images", "array", T("主体图片（最多 3 张，URL 或本地文件；与 videos 二选一）", "Subject images (up to 3; URL or local file; either this or videos)")),
            F("videos", "array", T("主体视频（仅 q2-pro，URL 或本地文件；与 images 二选一）", "Subject videos (q2-pro only, URL or local file; either this or images)")),
            F("voice_id", "string", T("主体音色 ID（q3 系不生效）", "Subject voice ID (not for q3 series)")),
          ],
        }),
        VIDU_IMAGES(T("参考图（方式二，1~3 张，URL 或本地文件）", "Reference images (mode 2, 1~3; URL or local file)"), false),
        A("videos", T("参考视频（方式二，URL 或本地文件；仅 q2-pro）", "Reference videos (mode 2, URL or local file; q2-pro only)"), { models: ["vidu-video-q2-pro"], media: MEDIA("dataUrl", undefined, { formats: ["mp4", "avi", "mov"], maxBytes: 20_000_000 }) }),
        PROMPT(T("提示词（主体式 ≤5000；直参式 ≤2000）", "Prompt (subjects mode <=5000; direct mode <=2000)")),
        B("auto_subjects", T("智能主体库（默认 false）", "Smart subject library (default false)")),
        VIDU_AUDIO,
        VIDU_AUDIO_TYPE,
        N("duration", T("时长秒（q3 系 / q4-preview 3~16；q2-pro 0~10；q2 1~10）", "Duration sec (q3 / q4-preview: 3~16; q2-pro: 0~10; q2: 1~10)")),
        VIDU_RATIO,
        VIDU_RESOLUTION,
        VIDU_MOVEMENT,
        VIDU_BGM,
        ...VIDU_TAIL,
      ],
      validateBody: (body) => {
        const hasSubjects = has(body, "subjects");
        const hasMedia = has(body, "images") || has(body, "videos");
        if (hasSubjects === hasMedia) {
          return t("gen.rule.viduRef.exactlyOne");
        }
        // subjects[].videos 仅 q2-pro（TokenPlan 表格最终版 9-23）：其他模型本地先拦
        if (str(body["model"]) !== "vidu-video-q2-pro") {
          const subjects = (Array.isArray(body["subjects"]) ? body["subjects"] : []) as Obj[];
          const withVideos = subjects.some((s) => Array.isArray(s?.["videos"]) && (s["videos"] as unknown[]).length > 0);
          if (withVideos) return t("gen.rule.viduRef.videosQ2Pro");
        }
        return undefined;
      },
    },
  },
  taskIdOf: (resp) => firstStr(resp, "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/vidu/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => {
    // creations[].cover_url 是视频封面（文档 566 行）：结果的一部分，放 extras 与主视频分开
    const creations = resp["creations"];
    const covers = Array.isArray(creations) ? ((creations as Obj[]).map((c) => str(c["cover_url"])).filter(Boolean) as string[]) : [];
    return result(normalizeState(resp["state"]), urlsOf(creations), resp, covers);
  },
};

/** PixVerse 的数字状态：1 成功 / 5 生成中 / 6 已删除 / 7 审核失败 / 8 生成失败 */
function pixverseState(status: unknown): TaskState {
  const n = Number(status);
  if (n === 1) return "succeeded";
  if (n === 6 || n === 7 || n === 8) return "failed";
  return "running";
}

const PIX_PROMPT = PROMPT(T("提示词（≤5000 字符）", "Prompt (<=5000 chars)"));
const PIX_DURATION = N("duration", T("时长秒（v5.6：5/8/10；v6.0/v6.0-max/c1：1~15）", "Duration sec (v5.6: 5/8/10; v6.0/v6.0-max/c1: 1~15)"), { required: true });
const PIX_QUALITY = S("quality", T("清晰度", "Quality"), { required: true, choices: ["360p", "540p", "720p", "1080p"] });
const PIX_RATIO = S("aspect_ratio", T("宽高比（v6.0/v6.0-max/c1 额外支持 2:3/3:2/21:9）", "Aspect ratio (v6.0/v6.0-max/c1 also 2:3/3:2/21:9)"));
const PIX_CAMERA = S("camera_movement", T("运镜方式（如 zoom_in）", "Camera movement (e.g. zoom_in)"));
const PIX_SEED = N("seed", T("随机种子 0~2147483647", "Random seed 0~2147483647"));
const PIX_AUDIO = B("generate_audio_switch", T("生成音频（默认 false）", "Generate audio (default false)"));
const PIX_MULTI_CLIP = B("generate_multi_clip_switch", T("多镜头", "Multi-clip"), { models: ["pixverse-video-v6.0"] });
const PIX_IMG = (path: string, desc: ParamText, required = true) => S(path, desc, { required, media: IMG("dataUrl") });

const PIXVERSE: FamilySpec = {
  id: "pixverse",
  vendor: "pixverse",
  maxPromptChars: 5000,
  kind: "video",
  models: ["pixverse-video-v6.0", "pixverse-video-v6.0-max", "pixverse-video-c1", "pixverse-video-v5.6"],
  sync: false,
  sizeLimit: 20_000_000,
  formats: ["jpeg", "png", "webp"],
  doc: "https://cloud.tencent.com/document/product/1823/135325",
  apis: {
    "text-to-video": {
      params: [PIX_PROMPT, PIX_DURATION, PIX_QUALITY, PIX_RATIO, PIX_CAMERA, PIX_SEED, PIX_AUDIO, PIX_MULTI_CLIP],
    },
    "image-to-video": {
      params: [
        PIX_IMG("img_id", T("首帧图（URL 或本地文件，<20MB）", "First-frame image (URL or local file, <20MB)")),
        A("img_ids", T("多图模板图片数组（仅公网 URL，0~7 张）", "Multi-image template images (public URL only, 0-7)"), { media: IMG("urlOnly") }),
        PIX_PROMPT,
        PIX_DURATION,
        PIX_QUALITY,
        PIX_CAMERA,
        PIX_SEED,
        PIX_AUDIO,
        PIX_MULTI_CLIP,
      ],
    },
    "start-end-to-video": {
      params: [
        PIX_PROMPT,
        PIX_IMG("first_frame_img", T("首帧图（URL 或本地文件，<20MB）", "First frame (URL or local file, <20MB)")),
        PIX_IMG("last_frame_img", T("尾帧图（URL 或本地文件，<20MB）", "Last frame (URL or local file, <20MB)")),
        PIX_DURATION,
        PIX_QUALITY,
        PIX_SEED,
        PIX_AUDIO,
      ],
    },
    "reference-to-video": {
      params: [
        A("image_references", T("参考图数组（最多 7 项；prompt 中 @ref_name 引用）", "Reference images (up to 7; @ref_name in prompt)"), {
          required: true,
          media: IMG("dataUrl", ["img_id"]),
          fields: [
            F("img_id", "string", T("参考图（URL 或本地文件）", "Reference image (URL or local file)"), { required: true }),
            F("type", "string", T("参考图类型", "Reference type"), { choices: ["subject", "background"] }),
            F("ref_name", "string", T("参考图名称（≤30 字符）", "Reference name (<=30 chars)")),
          ],
        }),
        PIX_PROMPT,
        PIX_DURATION,
        PIX_QUALITY,
        PIX_RATIO,
        PIX_AUDIO,
        PIX_SEED,
      ],
    },
  },
  taskIdOf: (resp) => firstStr(resp, "Resp.video_id", "Resp.id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/pixverse/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => {
    const r = (resp["Resp"] ?? {}) as Obj;
    const url = str(r["url"]);
    return result(pixverseState(r["status"]), url ? [url] : [], resp);
  },
};

const MINIMAX_V1: FamilySpec = {
  id: "minimax-video",
  vendor: "minimax",
  maxPromptChars: 2000,
  kind: "video",
  models: ["minimax-video-v2.3", "minimax-video-v2.3-fast"],
  sync: false,
  sizeLimit: 20_000_000,
  formats: ["jpeg", "png", "webp"],
  params: [
    S("prompt", T("提示词（≤2000 字符，支持 [指令] 运镜语法）", "Prompt (<=2000 chars; supports [command] camera syntax)")),
    B("prompt_optimizer", T("自动优化提示词（默认 true）", "Auto-optimize prompt (default true)")),
    B("fast_pretreatment", T("缩短优化耗时（默认 false）", "Faster pretreatment (default false)")),
    N("duration", T("时长秒（768P：6/10；1080P：仅 6）", "Duration sec (768P: 6/10; 1080P: 6 only)")),
    S("resolution", T("分辨率（默认 768P）", "Resolution (default 768P)"), { choices: ["768P", "1080P"] }),
    B("aigc_watermark", T("AIGC 水印（默认 false）", "AIGC watermark (default false)")),
    S("first_frame_image", T("首帧图（URL 或本地文件；v2.3-fast 必填）", "First-frame image (URL or local file; required for v2.3-fast)"), {
      required: ["minimax-video-v2.3-fast"],
      media: IMG("dataUrl"),
    }),
    S("last_frame_image", T("尾帧图（URL 或本地文件；v2.3 首尾帧模式条件必选，与 first_frame_image 搭配；v2.3-fast 不支持）", "Last-frame image (URL or local file; required for v2.3 first-and-last-frame mode, paired with first_frame_image; not supported by v2.3-fast)"), {
      models: ["minimax-video-v2.3"],
      media: IMG("dataUrl"),
    }),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/135737",
  validateBody: (body) => {
    if (!has(body, "prompt") && !has(body, "first_frame_image")) return t("gen.rule.minimaxVideo.needInput");
    return undefined;
  },
  taskIdOf: (resp) => firstStr(resp, "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/minimax-video/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => {
    const url = str(pick(resp, "content.url"));
    return result(normalizeState(resp["status"]), url ? [url] : [], resp);
  },
};

/** content 数组字段（MiniMax H3 / WAND 生视频） */
const URL_OBJ = (desc: ParamText) => F("", "object", desc, { fields: [F("url", "string", T("地址", "URL"))] });
const CONTENT_FIELDS = (types: string[], roles: string[], media: Array<"image_url" | "video_url" | "audio_url">, restrictedTypes?: string[]): ParamField[] => [
  F("type", "string", T("素材类型", "Block type"), { required: true, choices: types, ...(restrictedTypes ? { restrictedChoices: restrictedTypes } : {}) }),
  F("text", "string", T("文本（type=text）", "Text (type=text)")),
  ...media.map((k) => ({ ...URL_OBJ(T(`${k}（type=${k}）`, `${k} (type=${k})`)), key: k })),
  F("role", "string", T("素材用途", "Material role"), { choices: roles }),
];

/**
 * content 数组内 text 块的长度校验：checkBody 的 maxPromptChars 只查顶层 prompt / text 键，
 * 数组内块不覆盖（kling 的 contents[].text 由 klingPromptError 拦，MiniMax H3 / WAND vega 需族级自拦）。
 */
const contentTextLengthCheck = (max: number): ((body: Obj) => string | undefined) => (body) => {
  const blocks = (Array.isArray(body["content"]) ? body["content"] : []) as Obj[];
  for (const b of blocks) {
    const text = typeof b?.["text"] === "string" ? b["text"] : undefined;
    if (text && [...text].length > max) {
      return t("gen.check.tooLong", { key: "content[].text", len: [...text].length, max, model: str(body["model"]) ?? "" });
    }
  }
  return undefined;
};

/** type → 允许的 role（WAND 生视频调用指南 type 与 role 组合表） */
const CONTENT_ROLES: Record<string, string[]> = {
  image_url: ["first_frame", "last_frame", "reference_image"],
  video_url: ["reference_video"],
  audio_url: ["reference_audio"],
};

/**
 * content 数组结构校验：text 块非空且数量合规（exactlyOneText = 仅一个）、素材块带非空 <type>.url，
 * requireRole 时素材块须带与 type 匹配的 role。
 */
const contentBlocksError = (body: Obj, opts: { exactlyOneText: boolean; requireRole: boolean }): string | undefined => {
  const blocks = (Array.isArray(body["content"]) ? body["content"] : []) as Obj[];
  let texts = 0;
  for (const b of blocks) {
    const type = String(b?.["type"] ?? "");
    if (type === "text") {
      texts++;
      if (!str(b["text"])?.trim()) return t("gen.rule.content.textEmpty");
      continue;
    }
    if (!CONTENT_ROLES[type]) continue;
    if (!str(pick(b, `${type}.url`))?.trim()) return t("gen.rule.content.urlEmpty", { type });
    if (!opts.requireRole) continue;
    const role = str(b["role"]);
    if (!role || !CONTENT_ROLES[type]!.includes(role)) {
      return t("gen.rule.content.roleMismatch", { type, roles: CONTENT_ROLES[type]!.join(" / ") });
    }
  }
  if (opts.exactlyOneText ? texts !== 1 : texts < 1) {
    return t(opts.exactlyOneText ? "gen.rule.content.oneText" : "gen.rule.content.needText", { count: texts });
  }
  return undefined;
};

const MINIMAX_V2: FamilySpec = {
  id: "minimax-video-v2",
  vendor: "minimax-h3",
  // content 内 text 块 ≤7000 字符
  maxPromptChars: 7000,
  kind: "video",
  models: ["minimax-video-h3", "minimax-video-h3-highspeed", "minimax-video-h3-lite", "minimax-video-h3-max"],
  sync: false,
  sizeLimit: 30_000_000,
  formats: ["jpeg", "png", "webp", "heic", "heif"],
  params: [
    A("content", T("多模态素材数组（文生仅一个 text 块；图片 / 视频 / 音频 url 可为本地文件）", "Multimodal blocks (text-only = one text block; image / video / audio url may be a local file)"), {
      required: true,
      media: [
        IMG("dataUrl", ["image_url.url"]),
        MEDIA("dataUrl", ["video_url.url"], { formats: ["mp4", "mov"], maxBytes: 50_000_000 }),
        MEDIA("dataUrl", ["audio_url.url"], { formats: ["wav", "mp3"], maxBytes: 15_000_000 }),
      ],
      fields: CONTENT_FIELDS(["text", "image_url", "video_url", "audio_url"], ["first_frame", "last_frame", "reference_image", "reference_video", "reference_audio"], ["image_url", "video_url", "audio_url"]),
    }),
    S("resolution", T("分辨率（h3：768P/2K；h3-highspeed/h3-lite/h3-max：480P/768P，不支持 2K，超出静默降级）", "Resolution (h3: 768P/2K; h3-highspeed/h3-lite/h3-max: 480P/768P, no 2K, silently downgraded when exceeded)"), { required: true }),
    N("duration", T("时长秒（h3/h3-highspeed/h3-lite：4~15；h3-max：5~15，不支持 4 秒，区间外静默回落 5）", "Duration sec (h3/h3-highspeed/h3-lite: 4~15; h3-max: 5~15, 4 s unsupported, out-of-range silently falls back to 5)"), { required: true }),
    S("ratio", T("宽高比（文生必填且不可 adaptive；图生跟随首帧；多模态参考默认 adaptive；h3-lite 多模态参考不支持 adaptive，提供时按 16:9 生成）", "Aspect ratio (required for text-to-video, not adaptive; image-to-video follows the frame; reference mode defaults to adaptive; h3-lite reference mode does not support adaptive, falls back to 16:9)"), {
      choices: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"],
    }),
    B("aigc_watermark", T("AIGC 水印（默认 false）", "AIGC watermark (default false)")),
    O("extra", T("扩展参数", "Extra options"), [
      F("prompt_expansion_mode", "string", T("提示词扩写模式（默认 balanced；仅 h3-max 生效，其余模型传入会被忽略）", "Prompt expansion mode (default balanced; h3-max only, ignored by other models)"), { choices: ["disabled", "balanced", "quality"] }),
    ]),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/135737",
  validateBody: (body) => {
    const content = (Array.isArray(body["content"]) ? body["content"] : []) as Obj[];
    const blockErr = contentBlocksError(body, { exactlyOneText: true, requireRole: false });
    if (blockErr) return blockErr;
    const textOnly = content.length > 0 && content.every((c) => c?.["type"] === "text");
    // 文生：ratio 必填，adaptive 会被服务端静默按 16:9 处理，本地先拦
    if (textOnly && (!has(body, "ratio") || body["ratio"] === "adaptive")) {
      return t("gen.rule.minimaxV2.ratio");
    }
    // 图生（first_frame / last_frame）与多模态参考生（reference_*）互斥（调用指南「注意」）
    const roles = new Set(content.map((c) => str(c?.["role"])).filter(Boolean));
    const hasFrame = roles.has("first_frame") || roles.has("last_frame");
    const hasRef = roles.has("reference_image") || roles.has("reference_video") || roles.has("reference_audio");
    if (hasFrame && hasRef) return t("gen.rule.minimaxV2.roles");
    // 多模态参考生不可仅输入音频
    const visual = content.some((c) => c?.["type"] === "image_url" || c?.["type"] === "video_url");
    if (!visual && content.some((c) => c?.["type"] === "audio_url")) return t("gen.rule.minimaxV2.audioOnly");
    // text 块长度（与族 maxPromptChars 同口径，checkBody 顶层键检查不覆盖数组内块）
    return contentTextLengthCheck(7000)(body);
  },
  taskIdOf: (resp) => firstStr(resp, "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/minimax-video-v2/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => {
    const url = str(pick(resp, "task.content.url"));
    return result(normalizeState(pick(resp, "task.status")), url ? [url] : [], resp);
  },
};

const WAND_TEXT_MAX = 8192;

// WAND 生视频（vega-videos）两套口径：1.0-lite 沿用原有校验；Pro 系列 / 1.5 Flash 按接入指引
const WAND_VEGA_LITE = "wand-vega-video-1.0-lite";
const WAND_VEGA_1_0_SERIES = ["wand-vega-video-1.0-pro", "wand-vega-video-1.0-pro-fast", "wand-vega-video-1.0-pro-mini"];
const WAND_VEGA_1_5_PRO = "wand-vega-video-1.5-pro";
const WAND_VEGA_1_5_FLASH = "wand-vega-video-1.5-flash";
const WAND_VEGA_1_5_SERIES = [WAND_VEGA_1_5_PRO, WAND_VEGA_1_5_FLASH];
/** Pro 系列 + 1.5 Flash（接入指引的 5 个模型，顺序同指引） */
const WAND_VEGA_PRO_SERIES = ["wand-vega-video-1.0-pro", WAND_VEGA_1_5_PRO, "wand-vega-video-1.0-pro-fast", "wand-vega-video-1.0-pro-mini", WAND_VEGA_1_5_FLASH];
const WAND_VEGA_RESOLUTIONS = ["480P", "720P", "1080P", "2K", "4K"];
const WAND_VEGA_LITE_RESOLUTIONS = ["768P", "1080P", "2K", "4K"];
/** content 内多个 text 元素按数组顺序拼接后的长度上限（Pro 系列 / 1.5 Flash） */
const WAND_VEGA_TEXT_MAX = 204_800;
const WAND_VEGA_DURATION: Record<string, { min: number; max: number }> = {
  "wand-vega-video-1.0-pro": { min: 4, max: 15 },
  "wand-vega-video-1.0-pro-fast": { min: 4, max: 15 },
  "wand-vega-video-1.0-pro-mini": { min: 4, max: 15 },
  [WAND_VEGA_1_5_PRO]: { min: 4, max: 30 },
  [WAND_VEGA_1_5_FLASH]: { min: 4, max: 30 },
};
const WAND_VEGA_OMNI_TYPES = ["auto", "reference", "edit", "extend"];
const WAND_VEGA_AUDIO_MODES = ["auto", "enable", "disable"];
const WAND_VEGA_OUTPUT_FORMATS = ["mp4", "mov"];
const WAND_VEGA_CONTENT_TYPES = ["text", "image_url", "video_url", "audio_url", "draft_task"];

/** Pro 系列 / 1.5 Flash 的请求体校验（接入指引）；1.0-lite 走原有 contentBlocksError 路径 */
function wandVegaBodyError(model: string, body: Obj): string | undefined {
  const resolution = body["resolution"];
  if (resolution !== undefined && (typeof resolution !== "string" || !WAND_VEGA_RESOLUTIONS.includes(resolution))) {
    return t("gen.rule.vega.badResolution", { model, choices: WAND_VEGA_RESOLUTIONS.join(" / ") });
  }
  const duration = body["duration"];
  const range = WAND_VEGA_DURATION[model]!;
  if (duration !== undefined && (typeof duration !== "number" || !Number.isInteger(duration) || (duration !== -1 && (duration < range.min || duration > range.max)))) {
    return t("gen.rule.vega.badDuration", { model, min: range.min, max: range.max });
  }
  const rawOpts = body["options"];
  if (rawOpts !== undefined && (rawOpts === null || typeof rawOpts !== "object" || Array.isArray(rawOpts))) {
    return t("gen.check.notObject", { label: "--options" });
  }
  const opts = (rawOpts ?? {}) as Obj;
  for (const [key, allowed] of [
    ["output_format", WAND_VEGA_OUTPUT_FORMATS],
    ["audio_mode", WAND_VEGA_AUDIO_MODES],
    ["omni_reference_task_type", WAND_VEGA_OMNI_TYPES],
  ] as Array<[string, string[]]>) {
    const v = opts[key];
    if (v !== undefined && (typeof v !== "string" || !allowed.includes(v))) {
      return t("gen.check.choices", { path: `options.${key}`, choices: allowed.join(", ") });
    }
  }
  if (opts["draft"] !== undefined && typeof opts["draft"] !== "boolean") return t("gen.check.boolean", { path: "options.draft" });
  const group = opts["asset_group_id"];
  if (group !== undefined) {
    if (typeof group !== "string") return t("gen.check.string", { path: "options.asset_group_id" });
    const bytes = Buffer.byteLength(group, "utf8");
    if (bytes > 64) return t("gen.rule.vega.assetGroupTooLong", { len: bytes });
  }

  const content = body["content"];
  if (!Array.isArray(content) || content.length === 0) return t("gen.rule.vega.contentRequired");
  const blocks = content as Obj[];
  const isDraftBlock = (b: unknown): boolean => Boolean(b && typeof b === "object" && (b as Obj)["type"] === "draft_task");
  if (blocks.some(isDraftBlock)) {
    // 正片：仅 1.5 Pro；只传一个 draft_task 元素；resolution 须显式 1080P / 4K；不带 duration / ratio / omni
    if (model !== WAND_VEGA_1_5_PRO) return t("gen.rule.vega.draftTaskModelOnly");
    if (blocks.length !== 1) return t("gen.rule.vega.draftTaskAlone");
    if (!str(pick(blocks[0], "draft_task.id"))?.trim()) return t("gen.rule.vega.draftTaskId");
    if (resolution !== "1080P" && resolution !== "4K") return t("gen.rule.vega.draftTaskResolution");
    if (body["duration"] !== undefined) return t("gen.rule.vega.draftTaskExtra", { field: "duration" });
    if (body["ratio"] !== undefined) return t("gen.rule.vega.draftTaskExtra", { field: "ratio" });
    if (opts["omni_reference_task_type"] !== undefined) return t("gen.rule.vega.draftTaskExtra", { field: "options.omni_reference_task_type" });
    if (opts["draft"] === true) return t("gen.rule.vega.draftTaskWithDraft");
    return undefined;
  }

  let textLen = 0;
  let hasFirst = false;
  let hasLast = false;
  let hasRefImage = false;
  let hasRefVideo = false;
  let hasRefAudio = false;
  for (const b of blocks) {
    if (!b || typeof b !== "object" || Array.isArray(b)) return t("gen.rule.vega.badType", { type: "?" });
    const type = str(b["type"]) ?? "";
    if (!WAND_VEGA_CONTENT_TYPES.includes(type)) return t("gen.rule.vega.badType", { type: type || "?" });
    if (type === "text") {
      const text = str(b["text"]) ?? "";
      if (!text.trim()) return t("gen.rule.content.textEmpty");
      textLen += [...text].length;
      continue;
    }
    if (!str(pick(b, `${type}.url`))?.trim()) return t("gen.rule.content.urlEmpty", { type });
    const role = str(b["role"]);
    if (!role || !CONTENT_ROLES[type]!.includes(role)) {
      return t("gen.rule.content.roleMismatch", { type, roles: CONTENT_ROLES[type]!.join(" / ") });
    }
    if (role === "first_frame") hasFirst = true;
    else if (role === "last_frame") hasLast = true;
    else if (role === "reference_image") hasRefImage = true;
    else if (role === "reference_video") hasRefVideo = true;
    else if (role === "reference_audio") hasRefAudio = true;
  }
  if (textLen > WAND_VEGA_TEXT_MAX) return t("gen.rule.vega.textTooLong", { len: textLen, max: WAND_VEGA_TEXT_MAX });
  // 首尾帧与参考素材不可混用；Pro 系列 / 1.5 Flash 不支持仅传尾帧
  if ((hasFirst || hasLast) && (hasRefImage || hasRefVideo || hasRefAudio)) return t("gen.rule.vega.mixFramesRef");
  if (hasLast && !hasFirst) return t("gen.rule.vega.lastNeedsFirst");
  // 1.0 系不可仅输入参考音频
  if (WAND_VEGA_1_0_SERIES.includes(model) && hasRefAudio && !hasRefImage && !hasRefVideo) return t("gen.rule.vega.audioOnly");
  // 样片须显式 resolution=480P
  if (opts["draft"] === true && resolution !== "480P") return t("gen.rule.vega.draftNeeds480p");
  // 全能参考：edit / extend 须含参考视频；ratio 须 adaptive 或不传；edit 还须 duration 显式 -1
  const omni = str(opts["omni_reference_task_type"]);
  if (omni === "edit") {
    if (!hasRefVideo) return t("gen.rule.vega.omniEditVideo");
    if (body["ratio"] !== undefined && body["ratio"] !== "adaptive") return t("gen.rule.vega.omniEditRatio");
    if (duration !== -1) return t("gen.rule.vega.omniEditDuration");
  } else if (omni === "extend") {
    if (!hasRefVideo) return t("gen.rule.vega.omniExtendVideo");
    if (body["ratio"] !== undefined && body["ratio"] !== "adaptive") return t("gen.rule.vega.omniExtendRatio");
  }
  return undefined;
}

const WAND_VIDEO: FamilySpec = {
  id: "wand-video",
  // 提示词上限（1.0-lite 调用指南口径）；content 内 text 块校验复用同一常量
  maxPromptChars: WAND_TEXT_MAX,
  kind: "video",
  models: [WAND_VEGA_LITE, ...WAND_VEGA_PRO_SERIES],
  // Pro 系列 / 1.5 Flash 需平台侧开白：只在显式指定时可用，不列入清单与帮助
  restricted: WAND_VEGA_PRO_SERIES,
  sync: false,
  params: [
    A("content", T(
      "多模态输入（至少 1 个元素；1.0-lite 须至少 1 个 text 块。图片与音频可传本地文件，自动内联为 data URL（音频须 2~15 秒）；视频素材仅公网 URL）",
      "Multimodal input (at least one element; 1.0-lite requires at least one text block. Images and audio may be local files, inlined as data URLs (audio 2-15 s); video materials public URL only)",
    ), {
      required: true,
      // 上游行为：image_url / audio_url 支持 data URL 内联（音频须 2000~15000 ms，否则 InvalidParameter）；
      // video_url 仅公网 URL（内联报 400）；裸 Base64（无 data: 前缀）报 400（scheme not supported）。
      media: [
        IMG("dataUrl", ["image_url.url"]),
        IMG("urlOnly", ["video_url.url"]),
        MEDIA("dataUrl", ["audio_url.url"], { formats: ["wav", "mp3"], maxBytes: 15_000_000 }),
      ],
      fields: [
        ...CONTENT_FIELDS(
          ["text", "image_url", "video_url", "audio_url", "draft_task"],
          ["first_frame", "last_frame", "reference_image", "reference_video", "reference_audio"],
          ["image_url", "video_url", "audio_url"],
          ["draft_task"],
        ),
        F("draft_task", "object", T("正片引用的样片（type=draft_task）", "Draft reference (type=draft_task)"), {
          models: [WAND_VEGA_1_5_PRO],
          fields: [F("id", "string", T("样片任务 ID", "Draft task ID"))],
        }),
      ],
    }),
    S("resolution", T("清晰度（取值随模型而定；1.0-lite：768P / 1080P / 2K / 4K）", "Resolution (allowed values depend on the model; 1.0-lite: 768P / 1080P / 2K / 4K)"), {
      choices: ["480P", "720P", "768P", "1080P", "2K", "4K"],
    }),
    S("ratio", T("宽高比（默认 adaptive，由模型或素材决定）", "Aspect ratio (default adaptive: decided by the model or input)"), {
      choices: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"],
    }),
    N("duration", T("时长秒（默认 5；1.0-lite 4~15）", "Duration sec (default 5; 1.0-lite 4-15)")),
    O("options", T("高级扩展参数", "Advanced options"), [
      F("return_last_frame", "boolean", T("同时返回尾帧图片（默认 false）", "Also return the last frame (default false)")),
      F("draft", "boolean", T("样片模式：低成本生成 480P 样片（须显式 resolution=480P；正片用 type=draft_task 提交）", "Draft mode: low-cost 480P preview (requires explicit resolution=480P; submit the final video with type=draft_task)"), { models: [WAND_VEGA_1_5_PRO] }),
      F("omni_reference_task_type", "string", T("全能参考任务类型（正片不可传）：auto 自动判定 / reference 参考生 / edit 视频编辑（ratio 须 adaptive 或不传、duration 须 -1）/ extend 视频延长", "Omni-reference task type (not for the final video): auto / reference / edit (ratio adaptive or omitted, duration -1) / extend"), { models: WAND_VEGA_1_5_SERIES, choices: ["auto", "reference", "edit", "extend"] }),
      F("asset_group_id", "string", T("素材分组 ID（≤64 字节）：请求中的参考图片自动上传并归档到该组", "Asset group ID (<=64 bytes): reference images in the request are uploaded and archived into this group"), { models: WAND_VEGA_PRO_SERIES }),
      F("audio_mode", "string", T("音频生成开关：auto（默认，由模型决定）/ enable / disable（成片不带音轨）", "Audio generation: auto (default, decided by the model) / enable / disable (no audio track)"), { models: WAND_VEGA_PRO_SERIES, choices: ["auto", "enable", "disable"] }),
      F("output_format", "string", T("成片文件格式：mp4（默认）/ mov", "Output container: mp4 (default) / mov"), { models: WAND_VEGA_PRO_SERIES, choices: ["mp4", "mov"] }),
    ]),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/138195",
  validateBody: (body) => {
    const model = str(body["model"]) ?? "";
    if (!WAND_VEGA_PRO_SERIES.includes(model)) {
      // 1.0-lite（及未知模型）保持原有校验：content 结构（至少 1 个非空 text、素材块 role 与 type 匹配）
      // + text 块长度 8192；resolution 可选范围沿用 lite 口径（480P / 720P 仅新模型支持）
      const resolution = body["resolution"];
      if (resolution !== undefined && !WAND_VEGA_LITE_RESOLUTIONS.includes(String(resolution))) {
        return t("gen.check.choices", { path: "--resolution", choices: WAND_VEGA_LITE_RESOLUTIONS.join(", ") });
      }
      return contentBlocksError(body, { exactlyOneText: false, requireRole: true }) ?? contentTextLengthCheck(WAND_TEXT_MAX)(body);
    }
    return wandVegaBodyError(model, body);
  },
  taskIdOf: (resp) => firstStr(resp, "id", "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/vega-videos/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => {
    const url = str(pick(resp, "content.video_url"));
    // options.return_last_frame=true 时结果附尾帧图片（文档 338-339 行），放 extras 与主视频分开
    const last = str(pick(resp, "content.last_frame_url"));
    return result(normalizeState(resp["status"]), url ? [url] : [], resp, last && last !== url ? [last] : []);
  },
};

// ---------------------------------------------------------------- WAND 白模视频（vega 预演 previs）

const WAND_PREVIS_LITE = "wand-vega-previs-1.0-lite";
const WAND_PREVIS_TEXT_MAX = 100_000;
const PREVIS_TYPES = ["text", "image_url", "blender_url"];

const WAND_PREVIS: FamilySpec = {
  id: "vega-previs",
  kind: "video",
  models: ["wand-vega-previs-1.0-pro", "wand-vega-previs-1.0-flash", WAND_PREVIS_LITE],
  sync: false,
  params: [
    A("contents", T("多模态输入（至少 1 个 type=text 元素；素材地址仅公网 URL，暂不支持 Base64 内联）", "Multimodal input (at least one type=text element; material URLs public only, no Base64 inline)"), {
      required: true,
      media: MEDIA("urlOnly", ["url", "image_url", "blender_url"]),
      fields: [
        F("type", "string", T("元素类型", "Element type"), { required: true, choices: PREVIS_TYPES }),
        F("text", "string", T("文本描述（type=text 时必填非空；多个 text 按数组顺序拼接，合计 ≤100000 字符）", "Text description (required non-empty for type=text; multiple text elements concatenated in array order, <=100000 chars total)")),
        F("url", "string", T("素材地址（type=image_url/blender_url 时必填；公网 URL ≤2048 字符；图片建议与成片同比例；lite 不支持 blender_url）", "Material URL (required for type=image_url/blender_url; public URL <=2048 chars; images should match the output ratio; lite does not support blender_url)")),
        // 调用指南参数表把地址字段写成 image_url / blender_url，示例用 url：两种写法都放行
        F("image_url", "string", T("素材地址（type=image_url 时使用，与 url 等价）", "Material URL (used when type=image_url; equivalent to url)")),
        F("blender_url", "string", T("素材地址（type=blender_url 时使用，与 url 等价）", "Material URL (used when type=blender_url; equivalent to url)")),
      ],
    }),
    O("settings", T("生成设置", "Generation settings"), [
      F("aspect_ratio", "string", T("画面宽高比（形如 16:9 / 9:16 / 1:1；≤16 字符且不含空格或控制字符，不支持的比例按默认生成；多轮追问不继承上一轮比例）", "Aspect ratio (e.g. 16:9 / 9:16 / 1:1; <=16 chars, no spaces/control chars; unsupported ratios fall back to default; multi-turn does not inherit the previous ratio)")),
      F("previous_task_id", "string", T("多轮追问：上一轮任务 ID（≤64 字符；须当前账号创建且已生成成功；不传为新一轮生成）", "Multi-turn: previous task ID (<=64 chars; must be created by the current account and already succeeded; omit for a new generation)")),
    ]),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/141292",
  // 调用指南参数表把素材地址写成与 type 同名的字段（image_url / blender_url），示例用 url：
  // 统一归一到 url，请求体只发 url
  normalizeBody: (body) => {
    const contents = body["contents"];
    if (!Array.isArray(contents)) return;
    for (const item of contents) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const o = item as Obj;
      const type = str(o["type"]);
      if (type !== "image_url" && type !== "blender_url") continue;
      if (o["url"] === undefined && o[type] !== undefined) o["url"] = o[type];
      delete o[type];
    }
  },
  validateBody: (body) => {
    const contents = body["contents"];
    if (!Array.isArray(contents) || contents.length === 0) return t("gen.rule.previs.contentsRequired");
    const texts: string[] = [];
    for (const item of contents) {
      const o = (item && typeof item === "object" ? item : {}) as Obj;
      const type = str(o["type"]) ?? "";
      if (!PREVIS_TYPES.includes(type)) return t("gen.rule.previs.badType", { type: type || "?" });
      if (type === "text") {
        const text = str(o["text"]) ?? "";
        if (!text.trim()) return t("gen.rule.previs.textRequired");
        texts.push(text);
      } else {
        const url = str(o["url"]) ?? "";
        if (!url) return t("gen.rule.previs.urlRequired", { type });
        if ([...url].length > 2048) return t("gen.rule.previs.urlTooLong");
        if (type === "blender_url" && str(body["model"]) === WAND_PREVIS_LITE) return t("gen.rule.previs.blenderLite");
      }
    }
    if (texts.length === 0) return t("gen.rule.previs.textBlockRequired");
    const total = [...texts.join("")].length;
    if (total > WAND_PREVIS_TEXT_MAX) return t("gen.rule.previs.textTooLong", { n: total });
    const s = (body["settings"] && typeof body["settings"] === "object" ? body["settings"] : {}) as Obj;
    const ratio = str(s["aspect_ratio"]) ?? "";
    if (ratio && ([...ratio].length > 16 || /[\s\u0000-\u001f\u007f]/.test(ratio))) return t("gen.rule.previs.badAspectRatio");
    const prev = str(s["previous_task_id"]) ?? "";
    if ([...prev].length > 64) return t("gen.rule.previs.previousTaskIdTooLong");
    return undefined;
  },
  taskIdOf: (resp) => firstStr(resp, "task_id"),
  query: (_m, id) => ({ method: "POST", path: "/v1/wand/videos/previs/query", body: { task_id: id } }),
  parse: (resp) => {
    const url = str(resp["video_url"]);
    const extras = [str(resp["blender_url"]), str(resp["brief_url"])].filter((u): u is string => Boolean(u));
    return result(normalizeState(resp["status"]), url ? [url] : [], resp, extras);
  },
};

// ---------------------------------------------------------------- 3D

const HY_3D_PRO = ["hy-3d-3.0", "hy-3d-3.1"];

const HY_3D: FamilySpec = {
  id: "hy-3d",
  kind: "3d",
  maxPromptChars: 1024,
  models: ["hy-3d-3.0", "hy-3d-3.1", "hy-3d-express"],
  sync: false,
  params: [
    S("prompt", T("文生 3D 提示词（≤1024 字符；与图片三选一，Sketch 模式可同传）", "Text-to-3D prompt (<=1024 chars; one of prompt/image, Sketch allows both)")),
    S("image_base64", T("输入图 Base64（可传本地文件；128~5000 边、≤6M）", "Input image Base64 (local file allowed; 128~5000 px, <=6M)"), { media: IMG("raw") }),
    S("image_url", T("输入图 URL（128~5000 边、≤8M）", "Input image URL (128~5000 px, <=8M)"), { media: IMG("urlOnly") }),
    A("multi_view_images", T("多视角参考图（每视角一张，总 <100M、单图 <8M）", "Multi-view images (one per view; total <100M, each <8M)"), {
      models: HY_3D_PRO,
      media: IMG("urlOnly", ["view_image_url"]),
      fields: [
        F("view_type", "string", T("视角", "View type"), { required: true, choices: ["left", "right", "back", "top", "bottom", "left_front", "right_front"] }),
        F("view_image_url", "string", T("该视角图片 URL（jpg/png）", "View image URL (jpg/png)"), { required: true }),
      ],
    }),
    B("enable_pbr", T("PBR 材质（默认 false；Geometry 不生效）", "PBR material (default false; not for Geometry)")),
    N("face_count", T("模型面数 [3000, 1500000]（默认 500000；LowPoly 不生效）", "Face count [3000, 1500000] (default 500000; not for LowPoly)"), { models: HY_3D_PRO }),
    S("generate_type", T("生成类型（默认 Normal；Sketch 允许提示词与图同传；3.1 不支持 LowPoly）", "Generation type (default Normal; Sketch allows prompt + image; LowPoly not on 3.1)"), {
      choices: ["Normal", "LowPoly", "Geometry", "Sketch"],
      models: HY_3D_PRO,
    }),
    S("polygon_type", T("多边形类型（默认 triangle；仅 LowPoly）", "Polygon type (default triangle; LowPoly only)"), { choices: ["triangle", "quadrilateral"], models: ["hy-3d-3.0"] }),
    // 服务端只认大写（传 stl 报「ResultFormat为stl，不在支持的模型格式列表[OBJ, GLB, STL, FBX, USDZ…]」）
    S("result_format", T("导出格式（3.0/3.1：额外 STL/USDZ/FBX；express：OBJ/GLB/STL/USDZ/FBX/MP4 任选其一）", "Export format (3.0/3.1: extra STL/USDZ/FBX; express: one of OBJ/GLB/STL/USDZ/FBX/MP4)"), {
      choices: ["STL", "USDZ", "FBX", "OBJ", "GLB", "MP4"],
    }),
    B("enable_geometry", T("单几何白模（默认 false；开启时不支持 OBJ，默认 GLB）", "Geometry-only white model (default false; no OBJ, defaults to GLB)"), { models: ["hy-3d-express"] }),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/137181",
  validateBody: (body) => {
    const hasImage = has(body, "image_url") || has(body, "image_base64");
    if (has(body, "image_url") && has(body, "image_base64")) return t("gen.rule.hy3d.onlyOneImage");
    if (!hasImage && !has(body, "prompt")) return t("gen.rule.hy3d.needInput");
    if (body["generate_type"] === "LowPoly" && str(body["model"]) === "hy-3d-3.1") return t("gen.rule.hy3d.noLowPoly");
    // pro（3.0/3.1）result_format 仅 STL/USDZ/FBX（obj/glb 为默认返回格式，MP4 仅 express 支持）
    if (body["result_format"] === "MP4" && str(body["model"]) !== "hy-3d-express") return t("gen.rule.hy3d.resultFormat");
    if (hasImage && has(body, "prompt") && body["generate_type"] !== "Sketch") {
      return t("gen.rule.hy3d.promptImageExclusive");
    }
    return undefined;
  },
  taskIdOf: (resp) => firstStr(resp, "id"),
  query: (model, id) => ({ method: "POST", path: "/v1/api/3d/query", body: { model, id } }),
  parse: (resp) => result(normalizeState(resp["status"]), urlsOf(resp["data"]), resp, urlsOf(resp["data"], "preview_image_url")),
};

/** 世界模型 360° 全景（同步） */
const WORLD2_PANORAMA: FamilySpec = {
  id: "hy-world2-panorama",
  maxPromptChars: 600,
  kind: "3d",
  models: ["hy-world2-panorama"],
  sync: true,
  params: [
    PROMPT(T("场景文本描述（≤600 字符）", "Scene description (<=600 chars)")),
    S("image_url", T("参考图（公网 URL，≥512×512、≤10M）", "Reference image (public URL, >=512x512, <=10M)"), { media: IMG("urlOnly") }),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/136578",
  parse: (resp) => {
    // 同步接口仍回 status，业务失败可能落在 HTTP 200 下
    const status = String(resp["status"] ?? "").trim().toLowerCase();
    if (status && status !== "succeeded") {
      return { state: "failed", urls: [], extraUrls: [], error: t("gen.result.statusFailed", { status }) };
    }
    const item = (Array.isArray(resp["data"]) ? resp["data"][0] : undefined) as Obj | undefined;
    const sr = str(item?.["super_resolution_image_url"]);
    const cover = str(item?.["cover_image_url"]);
    const main = sr ?? cover;
    if (!main) return { state: "failed", urls: [], extraUrls: [], error: errorOf(resp) ?? t("gen.result.noImage") };
    return { state: "succeeded", urls: [main], extraUrls: cover && cover !== sr ? [cover] : [] };
  },
};

/** 世界模型交互式 3D 场景（异步）：文本或单张参考图 → 可漫游场景 */
const WORLD2_SCENE: FamilySpec = {
  id: "hy-world2-scene",
  maxPromptChars: 600,
  kind: "3d",
  models: ["hy-world2-scene"],
  sync: false,
  params: [
    S("prompt", T("场景文本描述（≤600 字符；与 image_url 二选一）", "Scene description (<=600 chars; either this or image_url)")),
    S("image_url", T("公网图片 URL（≥512×512、≤10M；与 prompt 二选一）", "Public image URL (>=512x512, <=10M; either this or prompt)"), { media: IMG("urlOnly") }),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/136578",
  validateBody: (body) => exactlyOne(body, ["prompt", "image_url"], "world2-scene"),
  taskIdOf: (resp) => firstStr(resp, "id", "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/hunyuan-video/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => {
    const item = (Array.isArray(resp["data"]) ? resp["data"][0] : undefined) as Obj | undefined;
    // 场景一个结果携带多个文件：模型（3DGS / 点云 / 碰撞网格）+ 预览图 + 空间元数据
    const urls = ["scene_url", "point_url", "mesh_url", "mesh_simplified_url"]
      .map((f) => str(item?.[f]))
      .filter((u): u is string => Boolean(u));
    const extras = ["image_url", "super_resolution_image_url"]
      .map((f) => str(item?.[f]))
      .filter((u): u is string => Boolean(u));
    const meta: Record<string, string> = {};
    for (const f of ["position_info", "air_wall"]) {
      const value = item?.[f];
      if (value !== undefined && value !== null) meta[f] = typeof value === "string" ? value : JSON.stringify(value);
    }
    return {
      ...result(normalizeState(resp["status"]), urls, resp, extras),
      meta: Object.keys(meta).length ? meta : undefined,
    };
  },
};

// ---------------------------------------------------------------- 音频域

/** 声明的音频格式 → MIME（hex 结果转 data URL 时用）：按扩展名表取，pcmu_raw / pcmu_wav 分别归 pcm / wav */
function audioFormatMime(format: unknown): string | undefined {
  const f = str(format)?.toLowerCase();
  if (!f) return undefined;
  return AUDIO_MIME[`.${f === "pcmu_raw" ? "pcm" : f === "pcmu_wav" ? "wav" : f}`];
}

/** 长字符串是否纯 hex：逐字符扫描（正则 ^[0-9a-f]+$ 在数 MB hex 音频上会打爆 V8 调用栈） */
function isHexChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (!((c >= 48 && c <= 57) || (c >= 97 && c <= 102) || (c >= 65 && c <= 70))) return false;
  }
  return true;
}

/** 按文件头识别音频 MIME（MP3：ID3 标签或帧同步字；WAV：RIFF/WAVE；FLAC：fLaC），识别不出返回 undefined */
function sniffAudioMime(bytes: Buffer): string | undefined {
  if (bytes.toString("latin1", 0, 3) === "ID3" || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) return "audio/mpeg";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WAVE") return "audio/wav";
  if (bytes.toString("latin1", 0, 4) === "fLaC") return "audio/flac";
  return undefined;
}

/**
 * 音频结果归一：URL 原样；hex 转 data URL，让下载层统一按 URL 处理。
 * MIME 取声明格式 format，未声明时按文件头识别，再识别不出用 fallback（默认 audio/mpeg）。
 */
function audioOf(raw: unknown, format?: unknown, fallback = "audio/mpeg"): string | undefined {
  const text = str(raw);
  if (!text) return undefined;
  if (/^https?:\/\//i.test(text)) return text;
  if (text.length % 2 === 0 && isHexChars(text)) {
    const bytes = Buffer.from(text, "hex");
    const mime = audioFormatMime(format) ?? sniffAudioMime(bytes) ?? fallback;
    return dataUrlOf(mime, bytes.toString("base64"));
  }
  return undefined;
}

/** MiniMax 家族 base_resp 信封：status_code 非 0 即业务失败，返回错误文案 */
function minimaxErrorOf(resp: Obj): string | undefined {
  const base = resp["base_resp"] as Obj | undefined;
  if (base && base["status_code"] !== undefined && base["status_code"] !== null && Number(base["status_code"]) !== 0) {
    return errorOf(resp) ?? `base_resp status_code=${String(base["status_code"])}`;
  }
  return undefined;
}

/** 同步音频族的失败收口（信封失败 / 无结果） */
function audioFailed(resp: Obj, fallback: string): TaskResult {
  return { state: "failed", urls: [], extraUrls: [], error: minimaxErrorOf(resp) ?? errorOf(resp) ?? fallback };
}

/** 语音识别：同步直转与异步转写两个接口（参数见 APIS） */
const ASR: FamilySpec = {
  id: "asr",
  kind: "audio",
  models: ["hy-asr-3.0-preview", "wand-asr-v1"],
  sync: false,
  // 族内同步 / 异步接口覆盖 Hy 与 WAND 两家：四份文档全部列出（编号取自文档站语音识别分类页）
  doc: [
    "https://cloud.tencent.com/document/product/1823/135791",
    "https://cloud.tencent.com/document/product/1823/135792",
    "https://cloud.tencent.com/document/product/1823/135793",
    "https://cloud.tencent.com/document/product/1823/135794",
  ],
  taskIdOf: (resp) => firstStr(resp, "id", "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/asrproxy/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => {
    // 异步转写的查询响应带 status（queued / in_progress / completed / failed），未完成时还没有 output；同步直转不带 status
    const state = resp["status"] === undefined ? "succeeded" : normalizeState(resp["status"]);
    if (state !== "succeeded") return result(state, [], resp);
    const out = (resp["output"] ?? {}) as Obj;
    const text = str(out["text"]);
    const subtitleUrl = str(out["subtitle_url"]);
    if (!text && !subtitleUrl) return audioFailed(resp, t("gen.result.noText"));
    const source = str(out["source"]);
    const durationMs = out["duration_ms"];
    return {
      state: "succeeded",
      urls: subtitleUrl ? [subtitleUrl] : [],
      extraUrls: [],
      texts: text ? [text] : [],
      meta: {
        ...(source ? { language: source } : {}),
        ...(typeof durationMs === "number" ? { duration_ms: String(durationMs) } : {}),
      },
    };
  },
};

const ASR_SOURCE = S("source", T("识别语种（如 zh / en；缺省时自动检测）", "Source language (e.g. zh / en; auto-detected if absent)"));

/**
 * 天籁异步语音识别（Tenlai）：中英 + 31 种方言混合引擎，长音频（≤5 小时）转写。
 * 提交（input_url / data 二选一）返回数字任务 id；查询走 POST body（与 wand/asrproxy 的 GET 路径不同），
 * 结果在 output.text（带时间戳分行的全文），audio_duration 为音频总时长（秒）。
 */
const TENLAI_ASR: FamilySpec = {
  id: "tenlai-asr",
  kind: "audio",
  models: ["tenlai-asr-v1.0"],
  sync: false,
  doc: "https://cloud.tencent.com/document/product/1823/140154",
  apis: {
    create_rec_task: {
      params: [
        S("input_url", T("音视频文件公网 URL（≤5 小时；与 --data 二选一）", "Audio/video public URL (<=5h; either this or --data)"), { media: MEDIA("urlOnly") }),
        S("data", T("音频 Base64 ≤5MB，超出请用公网 URL（可传本地文件；与 --input-url 二选一）", "Audio Base64 <=5MB, use a public URL if larger (local file allowed; either this or --input-url)"), { media: MEDIA("raw", undefined, { maxBytes: 5_242_880 }) }),
      ],
      validateBody: (body) => exactlyOne(body, ["input_url", "data"], "create_rec_task"),
    },
  },
  taskIdOf: (resp) => str(resp["id"]),
  // 文档示例的任务 id 是数字（17256336078）：提交时存字符串、查询时转回数字
  query: (model, id) => ({ method: "POST", path: "/v1/tenlai/asrproxy/describe_task_status", body: { model, task_id: Number(id) } }),
  parse: (resp) => {
    const state = normalizeState(resp["status"]);
    if (state !== "succeeded") return result(state, [], resp);
    const out = (resp["output"] ?? {}) as Obj;
    const text = str(out["text"]);
    if (!text) return audioFailed(resp, t("gen.result.noText"));
    const duration = resp["audio_duration"];
    return { state: "succeeded", urls: [], extraUrls: [], texts: [text], meta: typeof duration === "number" ? { audio_duration: String(duration) } : undefined };
  },
};

const ASR_SYNC_PARAMS: ParamSpec[] = [
  S("input_url", T("音视频文件公网 URL（≤100MB / ≤30 分钟；与 data 至少传一个；同时传时以 data 为准，本字段不会发出）", "Audio/video public URL (<=100MB / <=30min; at least one of this and data; when both are set data wins and this field is not sent)"), { media: MEDIA("urlOnly") }),
  S("data", T("音频 Base64（可传本地文件，≤75MB；与 input_url 至少传一个；同时传时以本字段为准，input_url 不会发出）", "Audio Base64 (local file allowed, <=75MB; at least one of this and input_url; when both are set this wins and input_url is not sent)"), { media: MEDIA("raw", undefined, { maxBytes: 75_000_000 }) }),
  ASR_SOURCE,
  S("voice_encode_format", T("音频编码（默认 auto；下拉为文档列出的取值，其余编码请用 --body 直传）", "Audio encoding (default auto; listed values per docs, use --body for others)"), { choices: ["auto", "pcm", "wav", "ogg", "mp3"] }),
];

const ASR_ASYNC_PARAMS: ParamSpec[] = [
  S("input_url", T("音视频文件公网 URL（≤10 小时 / 10GB）", "Audio/video public URL (<=10h / 10GB)"), { required: true, media: MEDIA("urlOnly") }),
  ASR_SOURCE,
  S("subtitle_format", T("字幕格式（缺省 srt）", "Subtitle format (default srt)"), { choices: ["srt", "vtt"] }),
];

/** 语音合成（MiniMax TTS 六模型共用 sync_tts） */
const TTS: FamilySpec = {
  id: "minimax-tts",
  vendor: "minimax",
  maxPromptChars: 9_999,
  kind: "audio",
  models: ["minimax-speech-2.8-hd", "minimax-speech-2.8-turbo", "minimax-speech-2.6-hd", "minimax-speech-2.6-turbo", "minimax-speech-02-hd", "minimax-speech-02-turbo"],
  sync: true,
  params: [
    S("text", T("待合成文本（<10000 字符，支持停顿 / 发音标签）", "Text to synthesize (<10000 chars; pause / pronunciation tags)"), { required: true }),
    O("voice_setting", T("音色设置", "Voice settings"), [
      F("voice_id", "string", T("音色 ID", "Voice ID"), { required: true }),
      F("speed", "number", T("语速", "Speed"), { min: 0.5, max: 2 }),
      F("vol", "number", T("音量", "Volume"), { min: 0, max: 10 }),
      F("pitch", "integer", T("音调", "Pitch"), { min: -12, max: 12 }),
      F("emotion", "string", T("情感（2.8-hd / 2.8-turbo 不支持 whisper）", "Emotion (whisper is unsupported on 2.8-hd / 2.8-turbo)"), { choices: ["happy", "sad", "angry", "fearful", "disgusted", "surprised", "calm", "fluent", "whisper"] }),
      F("text_normalization", "boolean", T("数字 / 符号标准化", "Number/symbol normalization")),
      F("latex_read", "boolean", T("LaTeX 朗读", "Read LaTeX")),
    ], { required: true }),
    O("audio_setting", T("音频设置", "Audio settings"), [
      F("sample_rate", "integer", T("采样率", "Sample rate"), { choices: [8000, 16000, 22050, 24000, 32000, 44100] }),
      F("bitrate", "integer", T("码率", "Bitrate"), { choices: [32000, 64000, 128000, 256000] }),
      F("format", "string", T("格式", "Format"), { choices: ["mp3", "pcm", "flac", "wav", "pcmu_raw", "pcmu_wav", "opus"] }),
      F("channel", "integer", T("声道", "Channels"), { choices: [1, 2] }),
    ]),
    O("pronunciation_dict", T("发音词典", "Pronunciation dictionary"), [
      F("tone", "array", T("发音规则（字符串数组，格式 原文/替换内容，如 [\"处理/(chu3)(li3)\"]）", 'Rules (string array of original/replacement, e.g. ["处理/(chu3)(li3)"])')),
    ]),
    A("timbre_weights", T("混合音色权重（最多 4 种）", "Timbre blending weights (up to 4)"), {
      fields: [
        F("voice_id", "string", T("音色 ID", "Voice ID"), { required: true }),
        F("weight", "integer", T("权重", "Weight"), { required: true, min: 1, max: 100 }),
      ],
    }),
    S("language_boost", T("小语种 / 方言识别增强（可设 auto）", "Language boost (minor languages / dialects; auto allowed)")),
    O("voice_modify", T("声音效果器", "Voice effects"), [
      F("pitch", "integer", T("音调修饰", "Pitch shift"), { min: -100, max: 100 }),
      F("intensity", "integer", T("强度修饰", "Intensity"), { min: -100, max: 100 }),
      F("timbre", "integer", T("音色修饰", "Timbre shift"), { min: -100, max: 100 }),
      F("sound_effects", "string", T("音效", "Sound effects"), { choices: ["spacious_echo", "auditorium_echo", "lofi_telephone", "robotic"] }),
    ]),
    B("subtitle_enable", T("开启字幕（默认 false）", "Enable subtitles (default false)")),
    S("subtitle_type", T("字幕粒度（默认 sentence）", "Subtitle granularity (default sentence)"), { choices: ["sentence", "word"] }),
    B("stream", T("SSE 流式返回（默认 false；建议输入超过 5000 字符时开启，音频分段返回由 CLI 自动拼接为完整文件；流式仅支持 hex 输出）", "SSE streaming (default false; recommended for inputs over 5000 chars; audio chunks are stitched into one file by the CLI; streaming output is hex only)")),
    S("output_format", T("返回形式（非流式默认 url，CLI 直接下载；hex 内联 base64，长文本可能报 response size too large；--stream 流式固定 hex 分段）", "Output form (url by default when not streaming, downloaded by the CLI; hex inlines base64 and may hit response size too large; --stream always streams hex chunks)"), {
      choices: ["hex", "url"],
      // 上游约束：流式仅支持 hex（url 会被拒 400），stream=true 时不注入 url 默认
      default: (body) => (body["stream"] === true ? undefined : "url"),
    }),
    B("aigc_watermark", T("末尾添加音频节奏标识（默认 false）", "Append an audio watermark (default false)")),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/135796",
  validateBody: (body) => {
    if (body["stream"] === true && body["output_format"] === "url") return t("gen.rule.minimaxTts.streamHexOnly");
    return undefined;
  },
  parse: (resp) => {
    const envError = minimaxErrorOf(resp);
    if (envError) return { state: "failed", urls: [], extraUrls: [], error: envError };
    const data = (resp["data"] ?? {}) as Obj;
    const info = (resp["extra_info"] ?? {}) as Obj;
    const url = audioOf(data["audio"], info["audio_format"]);
    const subtitleFile = str(data["subtitle_file"]);
    if (!url) return audioFailed(resp, t("gen.result.noAudio"));
    return { state: "succeeded", urls: [url], extraUrls: subtitleFile ? [subtitleFile] : [] };
  },
};

/** 声音克隆（同步）：参考音频 → 可复用 voice_id + 试听音频 */
const VOICE_CLONE: FamilySpec = {
  id: "minimax-voice-clone",
  vendor: "minimax",
  kind: "audio",
  models: ["minimax-voice-clone"],
  sync: true,
  params: [
    S("audio_url", T("待复刻音频公网 URL（mp3/m4a/wav，建议 10 秒~5 分钟，≤20MB；与 audio_data / file_id 三选一）", "Source audio public URL (mp3/m4a/wav, 10s~5min recommended, <=20MB; one of audio_url / audio_data / file_id)"), { media: MEDIA("urlOnly") }),
    S("audio_data", T("待复刻音频 Base64（可传本地文件：mp3/m4a/wav，≤20MB；与 audio_url / file_id 三选一）", "Source audio Base64 (local file allowed: mp3/m4a/wav, <=20MB; one of audio_url / audio_data / file_id)"), {
      media: MEDIA("raw", undefined, { formats: ["mp3", "m4a", "wav"], maxBytes: 20_000_000 }),
    }),
    N("file_id", T("已上传复刻音频的文件 ID（与 audio_url / audio_data 三选一）", "Uploaded source-audio file ID (one of audio_url / audio_data / file_id)")),
    S("tts_model", T("试听用的语音合成模型（minimax-speech-*）", "Preview TTS model (minimax-speech-*)")),
    S("voice_id", T("自定义音色 ID（不传自动生成）", "Custom voice ID (auto-generated if absent)")),
    S("text", T("试听文本（≤1000 字符）", "Preview text (<=1000 chars)")),
    S("text_validation", T("样本预期文本（≤200 字符）", "Expected text of the sample (<=200 chars)")),
    N("accuracy", T("ASR 相似度阈值（默认 0.7）", "ASR similarity threshold (default 0.7)")),
    S("output_format", T("试听音频返回形式", "Preview audio form"), { choices: ["hex", "url"], default: "url" }),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/135798",
  validateBody: (body) => exactlyOne(body, ["audio_url", "audio_data", "file_id"], "voice clone"),
  parse: (resp) => {
    const envError = minimaxErrorOf(resp);
    if (envError) return { state: "failed", urls: [], extraUrls: [], error: envError };
    const voiceId = str(resp["voice_id"]);
    if (!voiceId) return audioFailed(resp, t("gen.result.noVoiceId"));
    const url = audioOf(resp["demo_audio"]);
    return { state: "succeeded", urls: url ? [url] : [], extraUrls: [], meta: { voice_id: voiceId } };
  },
};

/** 声音设计（同步）：自然语言描述 → voice_id + 试听音频 */
const VOICE_DESIGN: FamilySpec = {
  id: "minimax-voice-design",
  vendor: "minimax",
  kind: "audio",
  models: ["minimax-voice-design"],
  sync: true,
  params: [
    PROMPT(T("音色描述（性别 / 年龄 / 特征 / 情绪 / 场景）", "Voice description (gender / age / traits / mood / scene)")),
    S("preview_text", T("试听文本（≤500 字符）", "Preview text (<=500 chars)"), { required: true }),
    S("voice_id", T("自定义音色 ID（不传自动生成）", "Custom voice ID (auto-generated if absent)")),
    S("output_format", T("试听音频返回形式", "Preview audio form"), { choices: ["hex", "url"], default: "url" }),
    B("aigc_watermark", T("末尾添加音频节奏标识（默认 false）", "Append an audio watermark (default false)")),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/135797",
  parse: (resp) => {
    const envError = minimaxErrorOf(resp);
    if (envError) return { state: "failed", urls: [], extraUrls: [], error: envError };
    const voiceId = str(resp["voice_id"]);
    if (!voiceId) return audioFailed(resp, t("gen.result.noVoiceId"));
    const url = audioOf(resp["trial_audio"]);
    return { state: "succeeded", urls: url ? [url] : [], extraUrls: [], meta: { voice_id: voiceId } };
  },
};

/** AI 配音「支持语种」全量列表（文档 135800 附录，33 语种；匈牙利语为 hun——ISO 639-2/B，非常见的 hu） */
const DUB_LANGS = [
  "zh", "en", "ja", "de", "fr", "ko", "ru", "uk", "pt", "it", "es",
  "id", "nl", "tr", "fil", "ms", "el", "fi", "hr", "sk", "pl", "sv",
  "hi", "bg", "ro", "ar", "cs", "da", "ta", "hun", "vi", "th", "yue",
];

/** AI 配音（异步）：视频输入 → 翻译配音视频 */
const DUB: FamilySpec = {
  id: "wand-dubbing",
  kind: "audio",
  models: ["wand-dubbing-clone-v1", "wand-dubbing-clone-v2"],
  sync: false,
  params: [
    // 文档：支持 URL 或 Base64（Base64 须带 data:video/<格式>;base64, 前缀）
    S("input_url", T("待配音视频（URL 或本地文件；mp4/mov/m4v，≤45 分钟；本地文件 ≤75MB，URL ≤1GB）", "Source video (URL or local file; mp4/mov/m4v, <=45 min; local file <=75MB, URL <=1GB)"), {
      required: true,
      media: MEDIA("dataUrl", undefined, { formats: ["mp4", "mov", "m4v"], maxBytes: 75_000_000 }),
    }),
    S("src_language", T("源语言（默认 zh；33 语种见文档附录，匈牙利语为 hun）", "Source language (default zh; 33 languages per doc appendix, Hungarian is hun)"), { choices: DUB_LANGS }),
    S("dst_language", T("目标语言（默认 en；33 语种见文档附录，匈牙利语为 hun）", "Target language (default en; 33 languages per doc appendix, Hungarian is hun)"), { choices: DUB_LANGS }),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/135800",
  taskIdOf: (resp) => firstStr(resp, "id", "task_id"),
  query: (_m, id) => ({ method: "GET", path: `/v1/wand/dubbing/tasks/${encodeURIComponent(id)}` }),
  parse: (resp) => {
    const out = (resp["output"] ?? {}) as Obj;
    const url = str(out["result_url"]);
    return result(normalizeState(resp["status"]), url ? [url] : [], resp);
  },
};

/** 音乐生成 MiniMax（同步） */
const MINIMAX_MUSIC: FamilySpec = {
  id: "minimax-music",
  vendor: "minimax",
  maxPromptChars: 2000,
  kind: "audio",
  models: ["minimax-music-v3.0", "minimax-music-v2.6"],
  sync: true,
  params: [
    S("prompt", T("音乐描述（纯音乐时必填，≤2000 字符）", "Music description (required for instrumental, <=2000 chars)")),
    S("lyrics", T("歌词（人声歌曲必填，≤3500 字符，带 [Verse] 等标签）", "Lyrics (required for vocal songs, <=3500 chars, with tags like [Verse])")),
    B("lyrics_optimizer", T("按 prompt 自动写词（默认 false）", "Write lyrics from the prompt (default false)")),
    B("is_instrumental", T("纯音乐（默认 false）", "Instrumental (default false)")),
    S("output_format", T("返回形式：url 避免长音频 base64 超限", "Output form: url avoids base64 size limits on long audio"), { choices: ["hex", "url"], default: "url" }),
    O("audio_setting", T("音频输出配置", "Audio output settings"), [
      F("sample_rate", "integer", T("采样率", "Sample rate"), { choices: [16000, 24000, 32000, 44100] }),
      F("bitrate", "integer", T("码率", "Bitrate"), { choices: [32000, 64000, 128000, 256000] }),
      F("format", "string", T("格式", "Format"), { choices: ["mp3", "wav", "pcm"] }),
    ]),
    B("aigc_watermark", T("音频末尾加水印（默认 false）", "Append an audio watermark (default false)")),
  ],
  doc: "https://cloud.tencent.com/document/product/1823/135323",
  validateBody: (body) => {
    if (body["is_instrumental"] === true) return has(body, "prompt") ? undefined : t("gen.rule.minimaxMusic.instrumental");
    if (body["lyrics_optimizer"] === true) return has(body, "prompt") ? undefined : t("gen.rule.minimaxMusic.optimizer");
    if (!has(body, "lyrics")) return t("gen.rule.minimaxMusic.needLyrics");
    const len = [...(str(body["lyrics"]) ?? "")].length;
    if (len > MINIMAX_MUSIC_LYRICS_MAX) return t("gen.rule.minimaxMusic.lyricsTooLong", { len, max: MINIMAX_MUSIC_LYRICS_MAX });
    return undefined;
  },
  parse: (resp) => {
    const envError = minimaxErrorOf(resp);
    if (envError) return { state: "failed", urls: [], extraUrls: [], error: envError };
    const data = (resp["data"] ?? {}) as Obj;
    // 响应不带音频格式；可选格式 mp3 / wav 均有文件头，无文件头即 pcm
    const url = audioOf(data["audio"], undefined, "audio/pcm");
    if (!url) return audioFailed(resp, t("gen.result.noAudio"));
    return { state: "succeeded", urls: [url], extraUrls: [] };
  },
};

/** Mureka 歌词上限（歌词成曲） */
const MUREKA_LYRICS_MAX = 5000;

/** MiniMax 音乐歌词上限 */
const MINIMAX_MUSIC_LYRICS_MAX = 3500;

/** Mureka 提示词上限：歌词成曲的风格提示词与纯音乐提示词 1024；提示词成曲 2000 */
const MUREKA_PROMPT_MAX = 1024;

/** Mureka 生成数量：三接口共用，默认 1 且按首计费 */
const MUREKA_N = N("n", T("生成数量 [1, 3]（默认 1，按生成数量计费）", "Track count [1, 3] (default 1, billed per track)"));

/**
 * 音乐生成 Mureka（同步）：同一模型 mureka-music-v9，三种能力按接口区分——
 *   generation              歌词成曲（--lyrics 必填，风格提示词 ≤1024）
 *   easy-generation         提示词成曲（--prompt 必填 ≤2000，--styles 风格枚举）
 *   instrumental-generation 纯音乐（--prompt 必填 ≤1024）
 * 输出统一为 choices[].url（临时地址 12 小时）；n 默认 1 按生成数量计费。
 */
const MUREKA_MUSIC: FamilySpec = {
  id: "mureka-music",
  // 族级 2000 = 提示词成曲；歌词成曲 / 纯音乐 1024 在 APIS 注册处接口级覆盖（checkBody 与 Web 提示均取接口值）
  maxPromptChars: 2000,
  kind: "audio",
  models: ["mureka-music-v9"],
  sync: true,
  apis: {
    generation: {
      params: [
        S("lyrics", T("歌词（≤5000 字符，可用 [Intro]/[Verse]/[Pre-Chorus]/[Chorus]/[Bridge]/[Outro] 分段标签）", "Lyrics (<=5000 chars, section tags like [Intro]/[Verse]/[Chorus]/[Bridge]/[Outro])"), { required: true }),
        S("prompt", T("风格提示词（≤1024 字符，如 pop, emotional, female vocal）", "Style prompt (<=1024 chars, e.g. pop, emotional, female vocal)")),
        S("gender", T("人声性别倾向", "Vocal gender"), { choices: ["female", "male"] }),
        MUREKA_N,
      ],
      validateBody: (body) => {
        const lyrics = str(body["lyrics"]) ?? "";
        if ([...lyrics].length > MUREKA_LYRICS_MAX) return t("gen.rule.mureka.lyricsTooLong", { len: [...lyrics].length, max: MUREKA_LYRICS_MAX });
        return undefined;
      },
    },
    "easy-generation": {
      params: [
        S("prompt", T("提示词（描述歌曲内容、情绪与画面感，模型自动作词作曲演唱，≤2000 字符）", "Prompt describing the song's content, mood and imagery (<=2000 chars); the model writes lyrics and sings"), { required: true }),
        A("styles", T("风格枚举（pop/rock/jazz/r&b/edm/ambient/folk/latin/k-pop/j-pop/house/gospel/lo-fi，可选多个）", "Style enums (pop/rock/jazz/r&b/edm/ambient/folk/latin/k-pop/j-pop/house/gospel/lo-fi, multiple allowed)")),
        MUREKA_N,
      ],
    },
    "instrumental-generation": {
      params: [
        S("prompt", T("纯音乐提示词（风格与场景，无人声，≤1024 字符）", "Instrumental prompt (style and scene, no vocals, <=1024 chars)"), { required: true }),
        MUREKA_N,
      ],
    },
  },
  doc: "https://cloud.tencent.com/document/product/1823/138805",
  requestNote: T(
    '同一模型三种能力，按接口区分（提示词上限不同：歌词成曲风格提示词 / 纯音乐 1024，提示词成曲 2000）：\n歌词成曲：--lyrics $\'[Verse]\\n夏天的风\\n[Chorus]\\n吹过海边\' --prompt "pop, emotional, female vocal" --n 1\n提示词成曲：thcli +gen wand/mureka-music/easy-generation --prompt "一首明亮夏日氛围的情歌" --styles \'["pop"]\' --n 1\n纯音乐：thcli +gen wand/mureka-music/instrumental-generation --prompt "lo-fi, cozy, warm piano" --n 1',
    'One model, three capabilities, distinguished by api (prompt limits differ: 1024 for the style prompt of lyrics-to-song and for instrumental, 2000 for prompt-to-song):\nLyrics to song: --lyrics $\'[Verse]\\nsummer breeze\\n[Chorus]\\nover the sea\' --prompt "pop, emotional, female vocal" --n 1\nPrompt to song: thcli +gen wand/mureka-music/easy-generation --prompt "a bright summer love song" --styles \'["pop"]\' --n 1\nInstrumental: thcli +gen wand/mureka-music/instrumental-generation --prompt "lo-fi, cozy, warm piano" --n 1',
  ),
  validateBody: (body) => {
    const n = body["n"];
    if (n !== undefined && !(Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 3)) return t("gen.rule.mureka.badN", { n: JSON.stringify(n) });
    return undefined;
  },
  parse: (resp) => {
    // 同步调用但响应带 status（preparing/queued/running/streaming/reviewing/succeeded/failed/timeouted/cancelled）：
    // 业务失败可能落在 HTTP 200 下，failed_reason / timeouted 等要给出明确失败态
    const status = String(resp["status"] ?? "").trim().toLowerCase();
    if (status && status !== "succeeded") {
      return { state: "failed", urls: [], extraUrls: [], error: errorOf(resp) ?? t("gen.result.statusFailed", { status }) };
    }
    const urls = urlsOf(resp["choices"]);
    if (!urls.length) return { state: "failed", urls: [], extraUrls: [], error: errorOf(resp) ?? t("gen.result.noUrl") };
    // 无损版（响应示例带 flac_url，输出参数表未列）放 extras，与 mp3 主文件分开
    const flac = urlsOf(resp["choices"], "flac_url").filter((u) => !urls.includes(u));
    return result("succeeded", urls, resp, flac);
  },
};

/** 全部模型族 */
export const FAMILIES: FamilySpec[] = [
  HY_IMAGE_V35,
  SEEDREAM,
  WAND_IMAGE,
  VIDU_IMAGE,
  KLING_IMAGE,
  KLING_IMAGE_V4,
  HIDREAM_IMAGE,
  MINIMAX_IMAGE,
  HY_VIDEO,
  KLING_VIDEO,
  KLING_VIDEO_OMNI,
  KLING_MOTION_CONTROL,
  VIDU_VIDEO,
  PIXVERSE,
  MINIMAX_V1,
  MINIMAX_V2,
  WAND_VIDEO,
  WAND_PREVIS,

  HY_3D,
  WORLD2_PANORAMA,
  WORLD2_SCENE,
  ASR,
  TENLAI_ASR,
  TTS,
  VOICE_CLONE,
  VOICE_DESIGN,
  DUB,
  MINIMAX_MUSIC,
  MUREKA_MUSIC,
];

/** 按模型 ID 找族；kind 给了就只在该类别里找 */
export function familyOf(model: string): FamilySpec | undefined {
  return FAMILIES.find((f) => f.models.includes(model));
}

// ---------------------------------------------------------------- 受限（开白）模型的展示收敛
/**
 * 受限模型：平台侧按账号开白才能调用，**不在清单 / 帮助 / 报错里主动列出**——
 * 未开白的用户看到也用不了，列出来只会引发「为什么报错」的咨询。
 *
 * 由各族在 FamilySpec.restricted 里自行声明（models 的子集），此处汇总。
 * 只收敛「展示」，不收敛「可用性」：checkBody / apiSupportsModel 仍按全量 models 校验，
 * 所以用户显式 `--model <受限模型>` 照常提交，由服务端按开白结果裁决。
 *
 * 需要看全（开白客户、内部排障）时加 `--all`，或设 THCLI_SHOW_ALL_MODELS=1。
 */
export const RESTRICTED_MODELS: ReadonlySet<string> = new Set(FAMILIES.flatMap((f) => f.restricted ?? []));

/** 该模型是否为受限模型 */
export function isRestrictedModel(model: string): boolean {
  return RESTRICTED_MODELS.has(model);
}

/** 是否展示受限模型：命令行 --all 或环境变量 THCLI_SHOW_ALL_MODELS */
export function showAllModels(explicit = false): boolean {
  return explicit || Boolean(process.env["THCLI_SHOW_ALL_MODELS"]);
}

/**
 * 展示用的模型清单。过滤后为空时回退全量——整个接口都是受限模型的情况应当在
 * 接口层整体隐藏（尚未实现），而不是在这里显示一个空清单让用法行变成 `--model <>`。
 */
export function visibleModels(models: string[], showAll = false): string[] {
  if (showAll) return models;
  const open = models.filter((m) => !isRestrictedModel(m));
  return open.length ? open : models;
}

/** 该字段是否只服务受限模型（models 限定且全部受限）——展示时隐藏 */
function restrictedOnly(models: string[] | undefined): boolean {
  return Boolean(models?.length) && models!.every((m) => isRestrictedModel(m));
}

/** 展示用的子字段：剔除只服务受限模型的字段（递归） */
export function visibleFields(fields: ParamField[] | undefined, showAll = false): ParamField[] | undefined {
  if (!fields || showAll) return fields;
  return fields
    .filter((f) => !restrictedOnly(f.models))
    .map((f) => {
      const next = f.fields ? { ...f, fields: visibleFields(f.fields, showAll) } : { ...f };
      if (f.restrictedChoices?.length && f.choices) {
        next.choices = f.choices.filter((c) => !f.restrictedChoices!.includes(c));
      }
      return next;
    });
}

/** 展示用的接口参数：剔除只服务受限模型的字段，并递归收敛子字段 */
export function visibleParams(params: ParamSpec[], showAll = false): ParamSpec[] {
  if (showAll) return params;
  return params
    .filter((p) => !restrictedOnly(p.models))
    .map((p) => (p.fields ? { ...p, fields: visibleFields(p.fields, showAll) } : p));
}

// ---------------------------------------------------------------- 参数解析与校验

/** 校验单个子字段：类型 / 枚举 / 范围，返回错误文案 */
function checkField(path: string, field: ParamField, value: unknown): string | undefined {
  if (value === null || value === undefined) {
    return field.required ? t("gen.check.required", { path }) : undefined;
  }
  if (field.type === "json" || field.type === "object" || field.type === "array") return undefined;
  if (field.type === "boolean" && typeof value !== "boolean") return t("gen.check.boolean", { path });
  if (field.type === "integer" && !Number.isInteger(value)) return t("gen.check.integer", { path });
  if (field.type === "number" && typeof value !== "number") return t("gen.check.number", { path });
  if (field.type === "string" && typeof value !== "string") return t("gen.check.string", { path });
  if (field.choices && !field.choices.includes(value as never)) return t("gen.check.choices", { path, choices: field.choices.join(", ") });
  if (field.min !== undefined && (value as number) < field.min) return t("gen.check.min", { path, min: field.min });
  if (field.max !== undefined && (value as number) > field.max) return t("gen.check.max", { path, max: field.max });
  return undefined;
}

/** 校验一个对象（对象参数本身，或对象数组的一个元素） */
function checkObject(label: string, fields: ParamField[], item: unknown): void {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new Error(t("gen.check.notObject", { label }));
  }
  for (const [key, value] of Object.entries(item as Obj)) {
    const field = fields.find((x) => x.key === key);
    if (!field) {
      throw new Error(t("gen.check.unknownField", { label, key, allowed: fields.map((x) => x.key).join(", ") }));
    }
    const err = checkField(`${label}.${key}`, field, value);
    if (err) throw new Error(err);
  }
  for (const field of fields) {
    if (field.required && (item as Obj)[field.key] === undefined) {
      throw new Error(t("gen.check.missingField", { label, key: field.key }));
    }
  }
}

/**
 * 解析并校验 --<flag> 的值：
 *   value  → 标量（string 直通；其余 JSON 解析优先，choices 校验）
 *   object → JSON 对象，逐字段校验（未知字段 / 类型 / 枚举 / 范围 / 必填）
 *   array  → JSON 数组；字符串数组允许直接给单个值（--images a.png 等价于 '["a.png"]'）
 */
export function parseParamValue(spec: ParamSpec, raw: string): unknown {
  const label = `--${spec.flag}`;
  if (spec.kind === "value") {
    let value: unknown = raw;
    // string 直通：避免 "123"/"true" 被 JSON.parse 转成 number/boolean 导致类型漂移
    if (spec.valueType !== "string") {
      try {
        value = parseJsonSafe(raw);
      } catch {
        // 不是 JSON 就当字符串
      }
    }
    if (spec.valueType === "boolean" && typeof value !== "boolean") {
      throw new Error(t("gen.check.expectBoolean", { label, raw }));
    }
    if (spec.valueType === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
      throw new Error(t("gen.check.expectNumber", { label, raw }));
    }
    if (spec.choices && !spec.choices.some((c) => String(c) === String(value))) {
      throw new Error(t("gen.check.choices", { path: label, choices: spec.choices.join(", ") }));
    }
    return value;
  }
  const trimmed = raw.trim();
  if (spec.kind === "array" && !spec.fields && !trimmed.startsWith("[")) {
    return [raw];
  }
  let parsed: unknown;
  try {
    parsed = parseJsonSafe(trimmed);
  } catch {
    const example = spec.kind === "array" ? `'[...]'` : `'{...}'`;
    throw new Error(t("gen.check.badJson", { label, example, raw }));
  }
  if (spec.kind === "object") {
    checkObject(label, spec.fields ?? [], parsed);
    return parsed;
  }
  if (!Array.isArray(parsed)) {
    throw new Error(t("gen.check.notArray", { label }));
  }
  if (spec.fields) {
    parsed.forEach((item, i) => checkObject(`${label}[${i}]`, spec.fields!, item));
  }
  return parsed;
}

/** commander 写法（值一律带参，便于校验） */
export function paramFlagSyntax(p: ParamSpec): string {
  if (p.kind !== "value") return `--${p.flag} <json>`;
  if (p.valueType === "boolean") return `--${p.flag} <true|false>`;
  if (p.valueType === "number") return `--${p.flag} <number>`;
  return `--${p.flag} <value>`;
}

/**
 * +gen 运行时选项与全局选项名：接口字段 flag 不得与之同名（commander 冲突 / 取值串台）。
 * 字段名撞上时在注册表里显式改 flag（如 minimax 生图的 area → --image-area），由注册表测试守住。
 */
export const RESERVED_FLAGS = new Set([
  "param", "body", "dry-run", "no-wait", "output", "timeout", "interval", "retry", "api-key", "alias", "area", "verbose", "model", "help", "all",
  "profile", "site", "region", "secret-id", "secret-key", "lang", "json", "version",
]);

/** 按当前语言取双语文本 */
export function paramText(p: ParamText): string {
  return lang() === "zh" ? p.zh : p.en;
}

/** 子字段的 JSON 形状示意：{"type":…,"image_url":{"url":…}} */
function shapeOf(fields: ParamField[] | undefined): string {
  if (!fields?.length) return "…";
  return fields
    .map((f) => {
      if (f.type === "object") return `"${f.key}":{${shapeOf(f.fields)}}`;
      if (f.type === "array") return f.fields?.length ? `"${f.key}":[{${shapeOf(f.fields)}}]` : `"${f.key}":["…"]`;
      return `"${f.key}":…`;
    })
    .join(",");
}

/** 参数用法行：--images '["…","…"]' / --settings '{"aspect_ratio":…}' / --style <general|anime> */
export function paramUsage(p: ParamSpec, showAll = false): string {
  const fields = visibleFields(p.fields, showAll);
  if (p.kind === "array") {
    return fields?.length ? `--${p.flag} '[{${shapeOf(fields)}}]'` : `--${p.flag} '["…","…"]'`;
  }
  if (p.kind === "object") return `--${p.flag} '{${shapeOf(fields)}}'`;
  if (p.choices) return `--${p.flag} <${p.choices.join("|")}>`;
  if (p.valueType === "boolean") return `--${p.flag} <true|false>`;
  if (p.valueType === "number") return `--${p.flag} <number>`;
  return `--${p.flag} <string>`;
}

/** 参数是否对该模型必填 */
export function isRequired(p: ParamSpec, model?: string): boolean {
  if (p.required === true) return true;
  return Array.isArray(p.required) && (model === undefined ? false : p.required.includes(model));
}

/** 子字段树（缩进行） */
function fieldLines(fields: ParamField[], indent: string, zh: boolean): string[] {
  const sep = zh ? "，" : ", ";
  return fields.flatMap((f) => {
    const type = f.type === "integer" || f.type === "number" ? "number" : f.type;
    const range = f.choices ? f.choices.join("|") : f.min !== undefined || f.max !== undefined ? `${f.min ?? "-∞"}~${f.max ?? "∞"}` : "";
    const req = f.required ? (zh ? "，必填" : ", required") : "";
    const line = `${indent}${f.key.padEnd(Math.max(20 - indent.length + 2, 1))} ${type.padEnd(7)} ${[paramText(f.desc), range].filter(Boolean).join(sep)}${req}`;
    return [line, ...(f.fields?.length ? fieldLines(f.fields, `${indent}  `, zh) : [])];
  });
}

/** help 文本：说明 + 必填 / 适用模型 / 本地文件提示 + 子字段树 */
export function paramHelpText(p: ParamSpec, showAll = false): string {
  const zh = lang() === "zh";
  const notes: string[] = [];
  if (p.required === true) notes.push(zh ? "必填" : "required");
  else if (Array.isArray(p.required)) notes.push(zh ? `${p.required.join(" / ")} 必填` : `required for ${p.required.join(" / ")}`);
  if (p.default !== undefined && typeof p.default !== "function") notes.push(zh ? `默认 ${String(p.default)}` : `default ${String(p.default)}`);
  const noteModels = showAll ? p.models : p.models?.filter((m) => !isRestrictedModel(m));
  if (noteModels?.length) notes.push(zh ? `仅 ${noteModels.join(" / ")}` : `${noteModels.join(" / ")} only`);
  if (p.media) {
    const specs = Array.isArray(p.media) ? p.media : [p.media];
    const anyLocal = specs.some((m) => m.encoding !== "urlOnly");
    notes.push(
      anyLocal
        ? zh ? "可传本地文件，自动编码" : "local files are encoded automatically"
        : zh ? "仅公网 URL" : "public URL only",
    );
  }
  // 说明末尾已有括号时并进去（「参考图（≤10 张；必填）」），没有再加一对
  const desc = paramText(p.desc);
  let head = desc;
  if (notes.length) {
    const close = zh ? "）" : ")";
    const joined = notes.join(zh ? "；" : "; ");
    head = desc.endsWith(close) ? `${desc.slice(0, -1)}${zh ? "；" : "; "}${joined}${close}` : zh ? `${desc}（${joined}）` : `${desc} (${joined})`;
  }
  return [head, ...fieldLines(visibleFields(p.fields, showAll) ?? [], "  ", zh)].join("\n");
}

/**
 * 把 --param 解析成对象（键支持点路径：settings.audio=native）：
 *   key=value    值一律是字符串（--param id=123 → "123"）
 *   key:=json    值按 JSON 解析（--param n:=2 / flag:=true / cfg:='{"a":1}' / l:='[1,2]'）
 * 值支持 @file 展开（与 media 字段的 @路径编码语义不同）：值以 @ 开头且为存在的文件 →
 * 读文件文本为值（Web 服务端把超大 Base64 / 长 JSON 落临时文件后以 @file 传递，避开
 * execve 单参数 128KB 上限）。@ 指向的文件不存在时按字面值原样传。
 */
export function parseParams(pairs: string[]): Obj {
  const out: Obj = {};
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    const jsonValue = eq > 0 && pair[eq - 1] === ":";
    const key = pair.slice(0, jsonValue ? eq - 1 : eq).trim();
    if (eq <= 0 || !key) {
      throw new Error(t("gen.check.paramSyntax", { pair }));
    }
    let raw = pair.slice(eq + 1);
    if (raw.startsWith("@")) {
      const file = raw.slice(1);
      try {
        if (file && existsSync(file) && statSync(file).isFile()) {
          raw = readFileSync(file, "utf8");
        }
      } catch {
        // 读失败按字面值
      }
    }
    let value: unknown = raw;
    if (jsonValue) {
      try {
        value = parseJsonSafe(raw);
      } catch {
        throw new Error(t("gen.check.paramJson", { key, raw }));
      }
    }
    setPath(out, key, value);
  }
  return out;
}

/** JSON.parse，并在任意嵌套层级剔除会改写原型链的键（防原型污染） */
export function parseJsonSafe(text: string): unknown {
  return JSON.parse(text, (key, value: unknown) => (UNSAFE_KEYS.has(key) ? undefined : value));
}

export function setPath(obj: Obj, dotted: string, value: unknown): void {
  const keys = dotted.split(".");
  const bad = keys.find((k) => UNSAFE_KEYS.has(k) || k === "");
  if (bad !== undefined) {
    throw new Error(t("gen.check.badKeyPath", { path: dotted }));
  }
  let cur = obj;
  for (const k of keys.slice(0, -1)) {
    if (!cur[k] || typeof cur[k] !== "object" || Array.isArray(cur[k])) {
      cur[k] = {};
    }
    cur = cur[k] as Obj;
  }
  cur[keys[keys.length - 1]!] = value;
}

/**
 * 对字段值里承载文件的位置逐个调用 fn（值本身 / 字符串数组 / 对象（数组）的子路径，数组逐项展开）。
 * 返回替换后的新值，原值不改。
 */
export function mapMedia(value: unknown, keys: string[] | undefined, fn: (s: string) => string): unknown {
  const walk = (node: unknown, segs: string[]): unknown => {
    if (Array.isArray(node)) return node.map((n) => walk(n, segs));
    if (segs.length === 0) return typeof node === "string" ? fn(node) : node;
    if (node && typeof node === "object") {
      const [head, ...rest] = segs;
      const obj = node as Obj;
      if (head! in obj) return { ...obj, [head!]: walk(obj[head!], rest) };
    }
    return node;
  };
  if (!keys?.length) return walk(value, []);
  return keys.reduce((acc, k) => walk(acc, k.split(".")), value);
}

// ================================================================ 接口索引
/**
 * 接口（API）：+gen 命令层的唯一入口。
 * 接口 ID = path 去掉 /v1/ 前缀（/v1/wand/vidu/text-to-video → wand/vidu/text-to-video）。
 */
export interface ApiRef {
  /** 接口 ID（命令层入口） */
  id: string;
  /** 提交路径 */
  path: string;
  kind: MediaKind;
  /** 实现族（共享查询 / 解析逻辑） */
  family: FamilySpec;
  /** 该接口支持的模型白名单 */
  models: string[];
  /** 模型级差异说明（help 展示） */
  modelNote?: ParamText;
  /** 受限（开白）模型的差异说明：只在 --all / THCLI_SHOW_ALL_MODELS 时展示 */
  restrictedNote?: ParamText;
  /** 接口参数（请求体顶层字段；model 由 --model 统一传） */
  params: ParamSpec[];
  doc: string | string[];
  requestNote?: ParamText;
  /** 提示词长度上限（缺省用族值；接口与族不同时覆盖，如 Mureka 歌词成曲 / 纯音乐 1024 vs 提示词成曲 2000） */
  maxPromptChars?: number;
  /** 接口级规整（校验前） */
  normalizeBody?(body: Obj): void;
  /** 规整前的提示（规整会丢弃用户显式传入的字段时，说明以哪一项为准） */
  bodyNotice?(body: Obj): string | undefined;
  /** 接口级校验（请求体合并后） */
  validateBody?(body: Obj): string | undefined;
  /** 同步接口：提交即返回结果（不轮询）。默认跟族走，个别接口覆盖（如 ASR 同步直转） */
  sync: boolean;
}

interface ApiDecl {
  id: string;
  family: FamilySpec;
  /** 多接口族的接口名 */
  apiName?: string;
  /** 提交路径缺省 = "/v1/" + id */
  path?: string;
  models?: string[];
  params?: ParamSpec[];
  modelNote?: ParamText;
  restrictedNote?: ParamText;
  normalizeBody?(body: Obj): void;
  bodyNotice?(body: Obj): string | undefined;
  validateBody?(body: Obj): string | undefined;
  /** 覆盖族的提示词长度上限（同族各接口上限不同时用） */
  maxPromptChars?: number;
  /** 覆盖族的 sync（同一族里有同步、异步两种接口时） */
  sync?: boolean;
}

const apiRefOf = (d: ApiDecl): ApiRef => {
  const ep = d.apiName ? d.family.apis?.[d.apiName] : undefined;
  return {
    id: d.id,
    path: d.path ?? `/v1/${d.id}`,
    kind: d.family.kind,
    family: d.family,
    models: d.models ?? ep?.models ?? d.family.models,
    modelNote: d.modelNote,
    restrictedNote: d.restrictedNote,
    params: d.params ?? ep?.params ?? d.family.params ?? [],
    doc: d.family.doc,
    requestNote: d.family.requestNote,
    maxPromptChars: d.maxPromptChars ?? d.family.maxPromptChars,
    normalizeBody: d.normalizeBody ?? ep?.normalizeBody,
    bodyNotice: d.bodyNotice,
    validateBody: d.validateBody ?? ep?.validateBody,
    sync: d.sync ?? d.family.sync,
  };
};

/** 全部接口。顺序即 +gen apis 的展示顺序 */
export const APIS: ApiRef[] = [
  // ---- 图像 ----
  apiRefOf({ id: "wand/hunyuan-image/v35-generation", family: HY_IMAGE_V35 }),
  apiRefOf({ id: "wand/si-image/generation", family: SEEDREAM }),
  apiRefOf({ id: "wand/vega-images/generations", family: WAND_IMAGE }),
  apiRefOf({ id: "wand/vidu-image/generation", family: VIDU_IMAGE }),
  apiRefOf({
    id: "wand/kling-image/generation",
    family: KLING_IMAGE,
    modelNote: T(
      "模型差异：kling-image-v3 用 image（单张）并支持 negative_prompt（仅文生图）；kling-image-o1 / v3-omni 用 image_list（最多 10 张），组图 result_type=series 仅 v3-omni",
      "Model differences: kling-image-v3 uses image (single) and supports negative_prompt (text-to-image only); o1 / v3-omni use image_list (up to 10); result_type=series is v3-omni only",
    ),
  }),
  apiRefOf({
    id: "wand/kling-image/image-generation",
    family: KLING_IMAGE_V4,
    apiName: "image-generation",
    path: "/v1/wand/kling/image-generation",
    modelNote: T(
      "Kling-Image-v4：contents 组织 prompt / refer_image / element（图片与主体合计 ≤10），settings 控制 single / series（series_amount 2~10 或 auto）、resolution（2k/4k/8k）与 aspect_ratio；查询结果在 data[].outputs[]",
      "Kling-Image-v4: contents holds prompt / refer_image / element (images + elements <=10); settings controls single / series (series_amount 2-10 or auto), resolution (2k/4k/8k) and aspect_ratio; results come from data[].outputs[]",
    ),
  }),
  apiRefOf({
    id: "wand/kling-image/long-image-generation",
    family: KLING_IMAGE_V4,
    apiName: "long-image-generation",
    path: "/v1/wand/kling/long-image-generation",
    modelNote: T(
      "Kling-Image-v4-long：settings.skill 选 ecommerce（refer_image 传 1~3 张商品图，length 生效）或 webpage（style_refer_image / subject_refer_image），固定输出一张长图",
      "Kling-Image-v4-long: settings.skill selects ecommerce (1-3 refer_image product images, length applies) or webpage (style_refer_image / subject_refer_image); always outputs one long image",
    ),
  }),
  apiRefOf({ id: "wand/hidream-image/images/generations", family: HIDREAM_IMAGE, apiName: "generations" }),
  apiRefOf({ id: "wand/hidream-image/images/edits", family: HIDREAM_IMAGE, apiName: "edits" }),
  apiRefOf({ id: "wand/minimax-image/generation", family: MINIMAX_IMAGE, apiName: "generation" }),
  apiRefOf({ id: "wand/minimax-image/edits", family: MINIMAX_IMAGE, apiName: "edits" }),
  // ---- 视频 ----
  apiRefOf({ id: "wand/hunyuan-video/generation", family: HY_VIDEO }),
  apiRefOf({ id: "wand/kling/text-to-video", family: KLING_VIDEO, apiName: "text-to-video" }),
  apiRefOf({ id: "wand/kling/image-to-video", family: KLING_VIDEO, apiName: "image-to-video" }),
  apiRefOf({ id: "wand/kling/omni-video", family: KLING_VIDEO_OMNI, models: [KV4, KV4_FLASH, KV3_OMNI, KO1] }),
  apiRefOf({ id: "wand/kling/motion-control", family: KLING_MOTION_CONTROL }),
  apiRefOf({ id: "wand/vidu/text-to-video", family: VIDU_VIDEO, apiName: "text-to-video" }),
  apiRefOf({ id: "wand/vidu/image-to-video", family: VIDU_VIDEO, apiName: "image-to-video" }),
  apiRefOf({ id: "wand/vidu/start-end-to-video", family: VIDU_VIDEO, apiName: "start-end-to-video" }),
  apiRefOf({ id: "wand/vidu/reference-to-video", family: VIDU_VIDEO, apiName: "reference-to-video" }),
  apiRefOf({ id: "wand/pixverse/text-to-video", family: PIXVERSE, apiName: "text-to-video" }),
  apiRefOf({ id: "wand/pixverse/image-to-video", family: PIXVERSE, apiName: "image-to-video" }),
  // v6.0-max 仅文生 / 图生（指南模型列表：不支持首尾帧与参考生）
  apiRefOf({ id: "wand/pixverse/start-end-to-video", family: PIXVERSE, apiName: "start-end-to-video", models: ["pixverse-video-v6.0", "pixverse-video-c1", "pixverse-video-v5.6"] }),
  apiRefOf({ id: "wand/pixverse/reference-to-video", family: PIXVERSE, apiName: "reference-to-video", models: ["pixverse-video-v6.0", "pixverse-video-c1", "pixverse-video-v5.6"] }),
  apiRefOf({ id: "wand/minimax-video/generation", family: MINIMAX_V1 }),
  apiRefOf({ id: "wand/minimax-video-v2/generation", family: MINIMAX_V2 }),
  apiRefOf({
    id: "wand/vega-videos/tasks",
    family: WAND_VIDEO,
    restrictedNote: T(
      "模型差异：wand-vega-video-1.0-lite 须至少 1 个 text 块、提示词上限 8192、分辨率 768P 起；Pro 系列（1.0-pro / 1.0-pro-fast / 1.0-pro-mini / 1.5-pro）与 1.5-flash 的 text 非必需，提示词拼接上限 204800，分辨率 480P / 720P（默认）/ 1080P / 2K / 4K，duration 1.0 系 4~15、1.5 系 4~30（或 -1）；样片 / 正片（options.draft、type=draft_task）仅 1.5-pro；全能参考（options.omni_reference_task_type）仅 1.5-pro / 1.5-flash",
      "Model differences: wand-vega-video-1.0-lite requires at least one text block, prompt limit 8192, resolution from 768P; the Pro series (1.0-pro / 1.0-pro-fast / 1.0-pro-mini / 1.5-pro) and 1.5-flash do not require text, concatenated prompt limit 204800, resolution 480P / 720P (default) / 1080P / 2K / 4K, duration 4-15 for 1.0 and 4-30 (or -1) for 1.5; draft / final (options.draft, type=draft_task) is 1.5-pro only; omni reference (options.omni_reference_task_type) is 1.5-pro / 1.5-flash only",
    ),
  }),
  apiRefOf({ id: "wand/videos/previs", family: WAND_PREVIS }),
  // ---- 3D ----
  apiRefOf({
    id: "api/3d/submit",
    family: HY_3D,
    modelNote: T(
      "模型差异：hy-3d-3.0 / 3.1 支持 generate_type、face_count、multi_view_images（3.1 不支持 LowPoly，polygon_type 仅 3.0）；hy-3d-express 支持 enable_geometry，result_format 含 MP4",
      "Model differences: 3.0 / 3.1 support generate_type, face_count, multi_view_images (no LowPoly on 3.1; polygon_type is 3.0 only); express supports enable_geometry and result_format MP4",
    ),
  }),
  apiRefOf({ id: "wand/hunyuan-image/world2-panorama", family: WORLD2_PANORAMA }),
  apiRefOf({ id: "wand/hunyuan-video/world2-scene", family: WORLD2_SCENE }),
  // ---- 语音 ----
  // ASR：同步 / 异步各是一个接口（path 不同）
  apiRefOf({
    id: "wand/asrproxy/sync_transcribe",
    family: ASR,
    params: ASR_SYNC_PARAMS,
    sync: true,
    bodyNotice: (body) => (has(body, "input_url") && has(body, "data") ? t("gen.check.dataWins") : undefined),
    // 调用指南：与 input_url 同时传以 data 为准——只发 data，避免请求体翻倍并让上游裁决
    normalizeBody: (body) => {
      if (has(body, "data")) delete body["input_url"];
    },
    validateBody: (body) => atLeastOne(body, ["input_url", "data"], "sync_transcribe"),
  }),
  apiRefOf({ id: "wand/asrproxy/async_create", family: ASR, params: ASR_ASYNC_PARAMS }),
  apiRefOf({ id: "tenlai/asrproxy/create_rec_task", family: TENLAI_ASR, apiName: "create_rec_task" }),
  apiRefOf({ id: "wand/minimax-tts/sync_tts", family: TTS }),
  apiRefOf({ id: "wand/minimax-tts/sync_clone", family: VOICE_CLONE }),
  apiRefOf({ id: "wand/minimax-tts/sync_design", family: VOICE_DESIGN }),
  apiRefOf({ id: "wand/dubbing/async_generation", family: DUB }),
  apiRefOf({ id: "wand/minimax-music/generation", family: MINIMAX_MUSIC }),
  apiRefOf({ id: "wand/mureka-music/generation", family: MUREKA_MUSIC, apiName: "generation", maxPromptChars: MUREKA_PROMPT_MAX }),
  apiRefOf({ id: "wand/mureka-music/easy-generation", family: MUREKA_MUSIC, apiName: "easy-generation" }),
  apiRefOf({ id: "wand/mureka-music/instrumental-generation", family: MUREKA_MUSIC, apiName: "instrumental-generation", maxPromptChars: MUREKA_PROMPT_MAX }),
];

/** 按接口 ID 找接口 */
export function apiOf(id: string): ApiRef | undefined {
  return APIS.find((e) => e.id === id);
}

/** 接口支持的模型里，model 是否在白名单内 */
export function apiSupportsModel(api: ApiRef, model: string): boolean {
  return api.models.includes(model);
}

/**
 * 「该字段不适用于当前模型」的提示。字段只服务受限（开白）模型时不列模型 ID——
 * 否则随手传一个字段就能把未公开的模型名探出来；开白用户加 --all / THCLI_SHOW_ALL_MODELS 可看到。
 */
function modelOnlyError(flag: string, models: string[], model: string): string {
  // 含受限模型时收敛成「不适用于当前模型」；混合（公开 + 受限）的字段同样收敛，
  // 否则列出的清单会半真半假，比不列更容易误导。
  if (!showAllModels() && models.some((m) => isRestrictedModel(m))) {
    return t("gen.check.modelOnlyRestricted", { flag, model });
  }
  return t("gen.check.modelOnly", { flag, models: models.join(" / "), model });
}

/**
 * 请求体合并后的统一校验：适用模型 → 必填 → 提示词长度 → 接口 / 族级规则。
 * 返回错误文案；通过返回 undefined。
 */
export function checkBody(api: ApiRef, body: Obj): string | undefined {
  // 先规整输入别名（如白模的 image_url / blender_url → url），再走模型 / 必填 / 接口校验
  (api.normalizeBody ?? api.family.normalizeBody)?.(body);
  const model = str(body["model"]) ?? "";
  for (const p of api.params) {
    if (has(body, p.path) && p.models && !p.models.includes(model)) {
      return modelOnlyError(p.flag, p.models, model);
    }
    // object 参数的子字段级模型限定（如 settings.audio 仅 V3 / V2.6）
    const obj = body[p.path];
    if (p.kind === "object" && p.fields && obj && typeof obj === "object" && !Array.isArray(obj)) {
      for (const f of p.fields) {
        if (f.models && has(obj as Obj, f.key) && !f.models.includes(model)) {
          return modelOnlyError(`${p.flag}.${f.key}`, f.models, model);
        }
      }
    }
  }
  for (const p of api.params) {
    if (isRequired(p, model) && !has(body, p.path)) {
      return t("gen.check.flagRequired", { flag: p.flag, api: api.id });
    }
  }
  const max = api.maxPromptChars;
  for (const key of ["prompt", "text"]) {
    const value = body[key];
    if (max && typeof value === "string" && [...value].length > max) {
      return t("gen.check.tooLong", { key, len: [...value].length, max, model });
    }
  }
  return api.validateBody?.(body) ?? api.family.validateBody?.(body);
}
