/**
 * +tool 命令：调用 TokenHub 的 wand 媒体处理工具（图片 / 视频 / 音频）。
 *
 * 链路（与 +chat 同一条数据面通道，只是路径不同）：
 *   thcli +tool <tool_id> <input>
 *     → https://<chatHost>            apikey 鉴权（Authorization: Bearer <key>）
 *       → POST /v1/wand/tool/<tool_id>                  提交，回 task_id
 *         GET  /v1/wand/tool/<tool_id>/tasks/<task_id>  轮询，到终态取结果
 *
 * 命名带 + 前缀：只有 +chat / +tool 会真正打到数据面，与管控面命令视觉区分。
 *
 * 工具元数据全在 core/tool-spec.ts，本文件只负责「提交 → 轮询 → 呈现」这一条
 * 与具体工具无关的流程。
 */
import { Command } from "commander";

import { chatHostOf, DEFAULT_REGION } from "../core/config.js";
import { type GlobalArgs, resolveEnv, resolveProfile, resolveSite } from "../core/credentials.js";
import { DEFAULT_ALIAS, loadDataConfig, resolveRegionKey } from "../core/keystore.js";
import { emitJson, isJson } from "../core/output.js";
import { lookupError } from "../core/errors.js";
import { logDataPlaneCall } from "../core/telemetry.js";
import { t } from "../core/i18n.js";
import {
  AUDIO_CODECS_BY_CONTAINER,
  VIDEO_CODECS_BY_CONTAINER,
  allToolIds,
  toolSpecOf,
  TOOL_SPECS,
  type ToolParam,
  type ToolSpec,
} from "../core/tool-spec.js";

/** 轮询默认间隔（秒） */
const DEFAULT_INTERVAL = 3;

/**
 * --wait 下的默认轮询超时，按工具类型区分。
 *
 * 图片约 2 分钟，视频/音频实测 > 5 分钟且可能更长，一刀切会让快的等太久、
 * 或慢的提前超时。默认异步（不等待）时该值无意义，仅在 --wait 生效。
 */
const WAIT_TIMEOUT_IMAGE = 600;
const WAIT_TIMEOUT_AV = 1800;

/** 按工具分类取 --wait 的默认超时（秒） */
function defaultTimeoutOf(spec: ToolSpec): number {
  return spec.category === "image" ? WAIT_TIMEOUT_IMAGE : WAIT_TIMEOUT_AV;
}

/** camelCase → kebab-case，供拼 CLI flag（如 "aspectRatio" → "aspect-ratio"） */
function kebab(flag: string): string {
  return flag.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

/**
 * 提交后「任务暂时查不到」的宽限期（秒）。
 *
 * 下游写入有延迟，刚提交的任务查询可能先返回 400 not found。这与「任务真的
 * 不存在」不是一回事，宽限期内继续轮询，超时后才判失败——否则会把正常任务
 * 误报为失败。
 */
const NOT_FOUND_GRACE = 60;

/** 终态 */
const STATUS_COMPLETED = "completed";
const STATUS_FAILED = "failed";

/** 全部终态，供「是否还在处理中」判断 */
const TERMINAL_STATUS = new Set<string>([STATUS_COMPLETED, STATUS_FAILED]);

/** +tool 的选项 */
interface ToolOptions {
  wait?: boolean;
  interval?: string;
  timeout?: string;
  apiKey?: string;
  alias?: string;
  area?: string;
  json?: boolean;
  [key: string]: unknown;
}

/** 一次请求的结果 */
interface HttpResult {
  status: number;
  body: Record<string, unknown> | string;
  /** 网关真实返回的 request_id（从 header 或 body 兜底提取），用于日志与排障 */
  requestId?: string;
}

/** 提交成功后的响应 */
interface SubmitData {
  task_id?: string;
  status?: string;
  request_id?: string;
}

/** 提交结果：task_id 与 request_id 都要透传给用户（后者用于向网关侧定位问题） */
interface SubmitOutcome {
  taskId: string;
  requestId?: string;
}

/** 查询响应 */
interface QueryData {
  task_id?: string;
  status?: string;
  progress?: number;
  output?: { file_url?: string; file_id?: string; file_type?: string; media_name?: string };
  output_text?: string;
  error?: { code?: string; message?: string; Code?: string; Message?: string };
  request_id?: string;
  [key: string]: unknown;
}

/**
 * 解析轮询用的正数选项（--interval / --timeout）。
 *
 * 必须先校验再进轮询循环：若放行 NaN，「deadline = started + NaN」会让
 * 「Date.now() >= deadline」恒为 false（永不超时），且 setTimeout(NaN) 立即触发，
 * 变成不限速的热轮询，进程卡死在外面也退不出来。下限 >= 1（--interval 0 同样是紧循环）。
 */
function parsePositive(raw: string | undefined, fallback: number, flag: string, min: number): number {
  if (raw === undefined || raw === "") {
    return fallback;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) {
    throw new Error(t("tool.outOfRange", { flag, value: String(raw), min: String(min), max: "∞" }));
  }
  return n;
}

/** 校验枚举，并将旧版 CLI 写法和大小写转换为正式请求值。 */
function normalizeChoice(param: ToolParam, raw: string): string {
  let value = raw;
  if (param.normalizeCase === "upper") value = value.toUpperCase();
  if (param.normalizeCase === "lower") value = value.toLowerCase();
  const aliases = param.valueAliases;
  if (aliases && Object.hasOwn(aliases, value)) value = aliases[value] ?? value;
  const allowed = param.choices;
  if (allowed?.length && !allowed.includes(value)) {
    throw new Error(t("tool.badChoice", { flag: `--${kebab(param.flag)}`, value: raw, choices: allowed.join(" / ") }));
  }
  return value;
}

function checkRange(param: ToolParam, value: number): void {
  const min = param.min ?? -Infinity;
  const max = param.max ?? Infinity;
  if (value < min || value > max) {
    throw new Error(t("tool.outOfRange", { flag: `--${kebab(param.flag)}`, value, min, max }));
  }
}

/** 拼某个参数对应的 CLI flag 字符串（如 "aspectRatio" → "--aspect-ratio <v>"） */
function flagString(param: ToolParam): string {
  const name = `--${kebab(param.flag)}`;
  if (param.type === "boolean") {
    return name;
  }
  // list 必须是 <v...>：commander 靠 /<v\.\.\.>/ 判定 variadic，写成 <v>... 会被当成单值，
  // 重复传参后者覆盖前者（--track 就踩过这个坑）。
  if (param.type === "list") {
    return `${name} <v...>`;
  }
  const valueHint = param.type === "int" ? "<n>" : param.type === "float" ? "<n>" : "<v>";
  return `${name} ${valueHint}`;
}

/**
 * 解析 apikey 与 host。与 +chat 完全一致：apikey 走 keystore（--api-key 优先），
 * host 走 chatHostOf（受 site/region/env 决定，env 影响是否带 test- 前缀）。
 *
 * 顺带带上 profile/site：数据面调用日志按二者分文件（与 +chat 一致），
 * 故它们要随 endpoint 一起传到每个请求点，避免再解析一遍。
 */
interface ToolEndpoint {
  base: string;
  apiKey: string;
  profile: string;
  site: string;
}

function resolveEndpoint(opts: ToolOptions, globals: GlobalArgs): ToolEndpoint {
  const profile = resolveProfile(globals);
  const site = resolveSite(globals);
  const region = opts.area ?? DEFAULT_REGION;
  const apiKey =
    opts.apiKey ??
    resolveRegionKey(loadDataConfig(profile), site, region, "th", opts.alias ?? DEFAULT_ALIAS);
  if (!apiKey) {
    throw new Error(
      `${t("tool.noKey", { site, area: region, alias: opts.alias ?? DEFAULT_ALIAS })}\n` +
        t("tool.noKeyFix", { area: region }),
    );
  }
  const env = resolveEnv();
  return { base: `https://${chatHostOf(site, region, env)}`, apiKey, profile, site };
}

/** 从 endpoint 取请求日志上下文 */
function ctxOf(endpoint: ToolEndpoint, channel: string): RequestCtx {
  return { profile: endpoint.profile, site: endpoint.site, channel };
}

/**
 * 从响应头/体里提取网关真实返回的 request_id，客户端从不自己生成。
 *
 * 与 +chat 的 extractRequestId 对齐：优先响应头，再依次从 body 的常见位置兜底
 * （网关 OpenAI 格式把 request_id 放在顶层或 error.request_id）。
 */
function extractRequestId(headers: Headers, body?: Record<string, unknown>): string | undefined {
  const fromHeader = headers.get("x-request-id") ?? headers.get("x-trace-id");
  if (fromHeader) return fromHeader;
  if (!body) return undefined;
  if (typeof body["request_id"] === "string") return body["request_id"];
  if (typeof body["RequestId"] === "string") return body["RequestId"];
  const error = body["error"] as Record<string, unknown> | undefined;
  if (error && typeof error["request_id"] === "string") return error["request_id"];
  return undefined;
}

/** 一次请求的上下文，用于写数据面调用日志（不含任何密钥） */
interface RequestCtx {
  profile: string;
  site: string;
  /** 日志里的通道名，如 tool.submit / tool.poll / tool.task */
  channel: string;
}

/**
 * 发一次请求（网络层错误统一抛出，交给顶层处理）。
 *
 * 会写一条数据面调用日志（`~/.thcli/log/{profile}.{site}.tokenhub-plugin-tool.log`）：
 * 只记 channel / request_id / 耗时 / 成败，**从不记请求参数与响应体**——与 +chat 一致。
 */
async function request(
  method: "GET" | "POST",
  url: string,
  apiKey: string,
  ctx: RequestCtx,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<HttpResult> {
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
  const init: RequestInit = { method, headers, signal };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  const start = Date.now();
  let resp: Response;
  let text: string;
  try {
    resp = await fetch(url, init);
    text = await resp.text();
  } catch (err) {
    logDataPlaneCall(ctx.profile, ctx.site, {
      channel: ctx.channel,
      durationMs: Date.now() - start,
      status: "error",
      error: (err as Error).message,
      kind: "tool",
    });
    throw new Error(t("tool.networkError", { message: (err as Error).message }));
  }

  let parsed: Record<string, unknown> | string = text;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // 非 JSON 体原样保留，错误里一并展示
  }
  const bodyObj = typeof parsed === "string" ? undefined : parsed;
  const requestId = extractRequestId(resp.headers, bodyObj);
  logDataPlaneCall(ctx.profile, ctx.site, {
    channel: ctx.channel,
    requestId,
    durationMs: Date.now() - start,
    status: resp.ok ? "ok" : "error",
    error: resp.ok ? undefined : `HTTP ${resp.status}`,
    kind: "tool",
  });
  return { status: resp.status, body: parsed, requestId };
}

/** 从错误体里取人类可读信息（网关是 OpenAI 格式 {error:{message}}） */
function errorDetail(body: Record<string, unknown> | string): string {
  if (typeof body === "string") {
    return body;
  }
  const error = body["error"] as Record<string, unknown> | undefined;
  if (error && typeof error["message"] === "string") {
    return error["message"];
  }
  return JSON.stringify(body);
}

/** 从错误体里取业务码（用于补 thcli 侧的修复建议） */
function errorCode(body: Record<string, unknown> | string): string | undefined {
  if (typeof body === "string") {
    return undefined;
  }
  const error = body["error"] as Record<string, unknown> | undefined;
  const code = error?.["code"];
  if (typeof code === "string") return code;
  if (typeof code === "number") return String(code);
  return undefined;
}

function parseParam(param: ToolParam, raw: unknown): unknown {
  if (param.type === "boolean") return raw === true ? true : undefined;
  const flag = `--${kebab(param.flag)}`;
  if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) {
    if (param.required) throw new Error(t("tool.requiredValue", { flag }));
    return undefined;
  }
  if (param.type === "list") {
    const values = Array.isArray(raw) ? raw : [raw];
    if (!values.length || values.some((v) => typeof v !== "string" || !v.trim())) {
      throw new Error(t("tool.requiredValue", { flag }));
    }
    return values.map((v) => normalizeChoice(param, v));
  }
  if (param.type === "int" || param.type === "float") {
    const value = Number(raw);
    if (param.type === "int" && !Number.isSafeInteger(value)) {
      throw new Error(t("tool.badInteger", { flag, value: String(raw) }));
    }
    if (!Number.isFinite(value)) throw new Error(t("tool.badNumber", { flag, value: String(raw) }));
    normalizeChoice(param, String(value));
    checkRange(param, value);
    return value;
  }
  const value = String(raw);
  return normalizeChoice(param, param.field === "prompt" ? value.trim() : value);
}

function validateBody(spec: ToolSpec, body: Record<string, unknown>): void {
  if (spec.id === "image-outpainting") {
    const width = body["width"] as number | undefined;
    const height = body["height"] as number | undefined;
    if (width !== undefined && height !== undefined) {
      if (Math.min(width, height) > 2048) throw new Error(t("tool.outpaintShortSide"));
    } else if ((width === undefined && height === undefined) || !body["aspect_ratio"]) {
      throw new Error(t("tool.outpaintDimensions"));
    }
  }
  if (spec.category === "video") {
    const codec = body["codec"];
    if (typeof codec === "string") {
      const container = (body["container"] ?? "MP4") as keyof typeof VIDEO_CODECS_BY_CONTAINER;
      const codecs: readonly string[] = VIDEO_CODECS_BY_CONTAINER[container];
      if (!codecs.includes(codec)) {
        throw new Error(t("tool.videoCodecContainer", { container, codec, codecs: codecs.join(" / ") }));
      }
    }
    const fps = body["fps"] as number | undefined;
    const denominator = body["fps_denominator"] as number | undefined;
    if (denominator !== undefined && fps === undefined) throw new Error(t("tool.fpsDenominatorRequiresFps"));
    if (fps !== undefined) {
      const effectiveFps = fps / (denominator ?? 1);
      if (effectiveFps < 1 || effectiveFps > 120) {
        throw new Error(t("tool.outOfRange", {
          flag: denominator === undefined ? "--fps" : "--fps / --fps-denominator",
          value: effectiveFps,
          min: 1,
          max: 120,
        }));
      }
    }
    if (typeof body["resolution"] === "string") {
      const size = /^([+]?\d+)x([+]?\d+)$/i.exec(body["resolution"]);
      const dimensions = size ? [Number(size[1]), Number(size[2])] : [];
      if (!size || dimensions.some((n) => n < 128 || n > 8192)) throw new Error(t("tool.videoResolution"));
      const shortSide = Math.min(...dimensions);
      if (spec.id === "video-interpolate-frames" && shortSide > 2160) {
        throw new Error(t("tool.interpolateResolution"));
      }
      if (body["compress_type"] === "ultra_compress" && shortSide <= 480) {
        throw new Error(t("tool.ultraCompressResolution"));
      }
    }
  }
  if (spec.category === "audio") {
    const container = (body["container"] ?? "m4a") as keyof typeof AUDIO_CODECS_BY_CONTAINER;
    const codecs: readonly string[] = AUDIO_CODECS_BY_CONTAINER[container];
    if (typeof body["codec"] === "string" && !codecs.includes(body["codec"])) {
      throw new Error(t("tool.audioCodecContainer", { container, codecs: codecs.join(" / ") }));
    }
    if (body["sample_rate"] === 16000 && container !== "wav") throw new Error(t("tool.audioSampleRateContainer"));
    if (spec.id === "audio-separate") {
      const tracks = body["track"] as string[];
      if (tracks.length > 2 || (tracks.includes("Vocal") && tracks.includes("Background"))) {
        throw new Error(t("tool.trackCombination"));
      }
      if (body["scene"] === "Music" && tracks.includes("Sound")) throw new Error(t("tool.trackMusic"));
    }
  }
}

/** 只发送显式给定且属于该工具的字段，网关会拒绝未知字段。 */
function buildBody(spec: ToolSpec, input: string | undefined, opts: ToolOptions): Record<string, unknown> {
  const videoUrl = spec.category === "audio" && typeof opts["videoUrl"] === "string" ? opts["videoUrl"] : undefined;
  if (videoUrl !== undefined && !videoUrl.trim()) throw new Error(t("tool.requiredValue", { flag: "--video-url" }));
  if (!input?.trim() && !videoUrl) {
    throw new Error(spec.category === "audio" ? t("tool.needAudioInput") :
      t("tool.needInput", { field: spec.inputField, toolId: spec.id }));
  }

  const body: Record<string, unknown> = videoUrl ? { video_url: videoUrl } : { [spec.inputField]: input };
  const outputConfig: Record<string, unknown> = {};
  for (const param of spec.params) {
    const value = parseParam(param, opts[param.flag]);
    if (value !== undefined) (param.parent ? outputConfig : body)[param.field] = value;
  }
  if (Object.keys(outputConfig).length) body["output_config"] = outputConfig;
  validateBody(spec, body);
  return body;
}

function toolUrl(base: string, spec: ToolSpec, taskId?: string): string {
  const path = `${base}/v1/wand/tool/${spec.id}`;
  if (taskId === undefined) return path;
  if (taskId === "." || taskId === "..") throw new Error(t("tool.task.badId"));
  return `${path}/tasks/${encodeURIComponent(taskId)}`;
}

/** 提交任务，返回 task_id 与 request_id */
async function submit(
  spec: ToolSpec,
  body: Record<string, unknown>,
  endpoint: ToolEndpoint,
): Promise<SubmitOutcome> {
  const url = toolUrl(endpoint.base, spec);
  const { status, body: respBody, requestId } = await request(
    "POST",
    url,
    endpoint.apiKey,
    ctxOf(endpoint, "tool.submit"),
    body,
  );

  if (status !== 200) {
    printHttpError(status, respBody, requestId);
    process.exit(1);
  }
  const data = respBody as SubmitData;
  if (!data || typeof data.task_id !== "string" || !data.task_id) {
    throw new Error(t("tool.submitNoTaskId", { body: errorDetail(respBody) }));
  }
  // request_id 优先用 header 兜底提取到的，其次才是 body 里的字段
  return { taskId: data.task_id, requestId: requestId ?? data.request_id };
}

/** 「任务暂时查不到」（提交后可见性延迟）判定 */
function isNotFound(status: number, body: Record<string, unknown> | string): boolean {
  if (status !== 400) {
    return false;
  }
  return errorDetail(body).toLowerCase().includes("not found");
}

/**
 * 轮询到终态或截止时间；查询、读取响应和休眠共用同一等待上限。
 *
 * 两处要点：
 *   1. 宽限期内「not found」不判失败；
 *   2. 失败时错误字段图片/视频大小写不同（error.code vs error.Code），两种都认。
 */
async function poll(
  spec: ToolSpec,
  taskId: string,
  opts: ToolOptions,
  endpoint: ToolEndpoint,
): Promise<QueryData> {
  const url = toolUrl(endpoint.base, spec, taskId);
  const interval = parsePositive(opts.interval, DEFAULT_INTERVAL, "--interval", 1);
  const timeout = parsePositive(opts.timeout, defaultTimeoutOf(spec), "--timeout", 1);
  const started = performance.now();
  const deadline = started + timeout * 1000;
  const maxTimerDelay = 2 ** 31 - 1;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastStatus = "";
  const showProgress = !isJson();
  const timeoutError = (): Error => new Error(t("tool.pollTimeout", {
    timeout: String(timeout),
    status: lastStatus || t("tool.statusUnknown"),
    taskId,
  }));
  const checkDeadline = (): void => {
    if (controller.signal.aborted || performance.now() >= deadline) throw timeoutError();
  };
  const timedOut = new Promise<never>((_resolve, reject) => {
    const expire = (): void => {
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        reject(timeoutError());
        controller.abort();
      } else {
        timer = setTimeout(expire, Math.ceil(Math.min(remaining, maxTimerDelay)));
      }
    };
    expire();
  });
  const run = async (): Promise<QueryData> => {
    for (;;) {
      checkDeadline();
      const { status, body, requestId } = await request(
        "GET",
        url,
        endpoint.apiKey,
        ctxOf(endpoint, "tool.poll"),
        undefined,
        controller.signal,
      );
      checkDeadline();

      if (status !== 200) {
        if (isNotFound(status, body) && performance.now() - started < NOT_FOUND_GRACE * 1000) {
          lastStatus = "queued";
        } else {
          printHttpError(status, body, requestId);
          process.exit(1);
        }
      } else {
        const data = body as QueryData;
        lastStatus = data.status ?? "";
        if (showProgress) {
          renderProgress(lastStatus, data.progress);
        }
        if (lastStatus === STATUS_COMPLETED || lastStatus === STATUS_FAILED) {
          return data;
        }
      }

      checkDeadline();
      const remaining = deadline - performance.now();
      if (interval * 1000 >= remaining) {
        await timedOut;
      } else {
        await sleep(Math.ceil(Math.min(interval * 1000, maxTimerDelay)));
      }
    }
  };
  try {
    return await Promise.race([run(), timedOut]);
  } catch (err) {
    checkDeadline();
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
}

/** 轮询进度展示（单行覆盖，非 JSON 模式） */
function renderProgress(status: string, progress: number | undefined): void {
  const label = status || t("tool.statusUnknown");
  const pct = typeof progress === "number" ? ` ${progress}%` : "";
  process.stderr.write(`\r  ${t("tool.polling")} ${label}${pct}    `);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 打印 HTTP 层错误 + 业务码对应的修复建议 + request_id。
 *
 * request_id 与 +chat 一致地打在最后一行：它是向网关侧定位问题的唯一凭据，
 * 不带出来用户/Agent 就只能干看着报错。网关真实返回，客户端不生成。
 */
function printHttpError(
  status: number,
  body: Record<string, unknown> | string,
  requestId?: string,
): void {
  console.error(t("tool.httpFailed", { status, detail: errorDetail(body) }));
  const code = errorCode(body);
  if (code) {
    const info = lookupError(code);
    if (info) {
      console.error(`  ${t("error.code", { code })}`);
      console.error(`  ${t("error.fix", { fix: info.fix })}`);
    }
  }
  console.error(`  ${t("tool.requestId", { id: requestId ?? "-" })}`);
}

/** 呈现终态结果：JSON 模式吐原始响应，否则打印人话 + 结果地址 */
function presentResult(data: QueryData): void {
  // JSON 模式把网关原始终态响应原样吐出，不裁剪（Agent 侧要拿完整结构）
  if (emitJson(data)) {
    if (data.status === STATUS_FAILED) {
      process.exitCode = 1;
    }
    return;
  }

  if (data.status === STATUS_FAILED) {
    const err = data.error;
    const msg = err?.message ?? err?.Message ?? JSON.stringify(data);
    console.error(t("tool.taskFailed", { message: msg }));
    process.exitCode = 1;
    return;
  }

  const fileUrl = data.output?.file_url;
  if (fileUrl) {
    console.log(fileUrl);
  } else {
    console.log(t("tool.completedNoUrl"));
  }
}

/**
 * 呈现一次任务查询的**当前**状态（不等待）。
 *
 * 与 presentResult 的区别：这里状态可能是非终态（queued / in_progress），
 * 要如实报告，而不是当作"完成/失败"处理。任务若已完成则顺手给出结果地址。
 */
function presentStatus(data: QueryData): void {
  // JSON 模式吐原始响应（Agent 自己判断状态），失败态以退出码 1 收尾
  if (emitJson(data)) {
    if (data.status === STATUS_FAILED) {
      process.exitCode = 1;
    }
    return;
  }

  const status = data.status || t("tool.statusUnknown");
  const pct = typeof data.progress === "number" ? ` ${data.progress}%` : "";
  console.log(t("tool.task.statusLine", { status, progress: pct, taskId: data.task_id ?? "-" }));

  if (status === STATUS_FAILED) {
    const err = data.error;
    const msg = err?.message ?? err?.Message ?? "";
    if (msg) {
      console.error(`  ${t("tool.taskFailed", { message: msg })}`);
    }
    process.exitCode = 1;
    return;
  }
  // 已完成则给出结果地址；非终态则提示这是当前快照
  if (data.output?.file_url) {
    console.log(data.output.file_url);
  } else if (!TERMINAL_STATUS.has(status)) {
    console.log(`  ${t("tool.task.notDoneHint", { taskId: data.task_id ?? "-" })}`);
  }
}

/**
 * 单工具执行（默认异步）。
 *
 * 网关本身全是异步任务：POST 提交 → GET 轮询。媒体任务耗时可能很长（视频/音频
 * 几小时都可能），**默认不帮你等**——提交后立即返回 task_id + request_id，
 * 由调用方自行用 `+tool task <tool_id> <taskId>` 查询。这样不会因 agent 侧
 * 超时把进程杀掉，而留下「任务在跑、额度已扣、task_id 丢失」的孤儿任务。
 *
 * 想一条命令直接拿结果就加 --wait（提交 + 轮询到终态）。
 *
 * 关键：**提交成功后无条件把 task_id 打到 stderr**（含 --json 模式），
 * 这样即便 --wait 期间进程被 kill，task_id 也已可见、任务不会变成孤儿。
 */
async function runTool(
  spec: ToolSpec,
  input: string | undefined,
  opts: ToolOptions,
  globals: GlobalArgs,
): Promise<void> {
  const body = buildBody(spec, input, opts);
  // 轮询参数先校验再提交：参数错不该先产生一次计费任务。
  if (opts.wait === true) {
    parsePositive(opts.interval, DEFAULT_INTERVAL, "--interval", 1);
    parsePositive(opts.timeout, defaultTimeoutOf(spec), "--timeout", 1);
  }

  const endpoint = resolveEndpoint(opts, globals);
  const { taskId, requestId } = await submit(spec, body, endpoint);

  // 无条件先把 task_id 落到 stderr：非 JSON 与 JSON 模式都打。
  // --wait 期间若被外部超时杀掉，这一行是唯一的「找回任务」线索。
  process.stderr.write(`${t("tool.submitted", { taskId })}\n`);

  // 默认异步：立即返回，不轮询（stdout 有结构，stderr 已给 task_id）
  if (opts.wait !== true) {
    if (emitJson({ task_id: taskId, status: "queued", request_id: requestId })) {
      return;
    }
    console.log(t("tool.asyncResult", { taskId, requestId: requestId ?? "-" }));
    return;
  }

  const data = await poll(spec, taskId, opts, endpoint);
  if (!isJson()) {
    process.stderr.write("\r\u001b[K"); // 清掉进度行
  }
  if (data.task_id === undefined) {
    data.task_id = taskId;
  }
  presentResult(data);
}

/**
 * `+tool task <tool_id> <taskId>`：查询任务的**当前状态**，只查一次、不轮询。
 *
 * 不做等待：查询命令就该立即返回快照，由调用方决定何时再查（长任务下
 * 一直卡着轮询既无必要、也容易被外层超时打断）。要"等到完成"就用
 * 创建时的 `--wait`。
 */
async function queryTask(
  toolId: string | undefined,
  taskId: string | undefined,
  opts: ToolOptions,
  globals: GlobalArgs,
): Promise<void> {
  if (!toolId) {
    throw new Error(t("tool.task.needToolId"));
  }
  const spec = toolSpecOf(toolId);
  if (!spec) {
    throw new Error(t("tool.task.unknownTool", { toolId, options: allToolIds().join(", ") }));
  }
  if (!taskId) {
    throw new Error(t("tool.task.needTaskId"));
  }
  const endpoint = resolveEndpoint(opts, globals);
  const url = toolUrl(endpoint.base, spec, taskId);
  const { status, body, requestId } = await request(
    "GET",
    url,
    endpoint.apiKey,
    ctxOf(endpoint, "tool.task"),
  );

  if (status !== 200) {
    printHttpError(status, body, requestId);
    process.exit(1);
  }
  const data = body as QueryData;
  if (data.task_id === undefined) {
    data.task_id = taskId;
  }
  presentStatus(data);
}

/** 给一个工具命令挂上主输入位置参数与全部 option */
function buildToolCommand(program: Command, spec: ToolSpec, getGlobals: () => GlobalArgs): void {
  const fields = spec.category === "audio" ? `${spec.inputField} / video_url` : spec.inputField;
  const cmd = program
    .command(spec.id)
    .description(`${t(spec.descKey)}（${fields}）`)
    .argument("[input]", t("tool.arg.input", { field: spec.inputField }))
    .option("--wait", t("tool.opt.wait"))
    .option("--interval <sec>", t("tool.opt.interval"), String(DEFAULT_INTERVAL))
    .option("--timeout <sec>", t("tool.opt.timeout", { def: defaultTimeoutOf(spec) }), String(defaultTimeoutOf(spec)));

  if (spec.alias) cmd.alias(spec.alias);
  if (spec.category === "audio") cmd.option("--video-url <url>", t("tool.opt.videoUrl"));
  for (const param of spec.params) {
    const flags = flagString(param);
    const help = param.choices ? `${t(param.helpKey)} [${param.choices.join(" / ")}]` : t(param.helpKey);
    if (param.required) {
      cmd.requiredOption(flags, help);
    } else {
      cmd.option(flags, help);
    }
  }

  cmd
    .option("--api-key <key>", t("tool.opt.apiKey"))
    .option("--alias <alias>", t("tool.opt.alias"), DEFAULT_ALIAS)
    .option("--area <area>", t("tool.opt.area"), DEFAULT_REGION)
    .action(async (input: string | undefined, opts: ToolOptions) => {
      await runTool(spec, input, opts, getGlobals());
    });
}

/** 装配 +tool 命令组 */
export function registerToolCommands(program: Command, getGlobals: () => GlobalArgs): void {
  const tool = program.command("+tool").description(t("group.tool.desc"));

  // +tool task <tool_id> <taskId>：查询任务当前状态（只查一次，不轮询，故无 --interval/--timeout）
  tool
    .command("task")
    .description(t("tool.task.desc"))
    .argument("[tool_id]", t("tool.task.arg.toolId"))
    .argument("[task_id]", t("tool.task.arg.taskId"))
    .option("--api-key <key>", t("tool.opt.apiKey"))
    .option("--alias <alias>", t("tool.opt.alias"), DEFAULT_ALIAS)
    .option("--area <area>", t("tool.opt.area"), DEFAULT_REGION)
    .action(async (toolId: string | undefined, taskId: string | undefined, opts: ToolOptions) => {
      await queryTask(toolId, taskId, opts, getGlobals());
    });

  for (const spec of TOOL_SPECS) {
    buildToolCommand(tool, spec, getGlobals);
  }
}
