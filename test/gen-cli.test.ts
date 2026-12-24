/**
 * +gen 命令层：
 *   - 接口字段 flag（--dry-run 跑真实 CLI 进程）：flag 是按 argv 里的接口 ID 动态挂载的，注册表单测覆盖不到
 *     「flag 挂载 → commander 解析 → 本地文件编码 → 合并 → 校验」这条链路
 * 本地任务记录见 gen-tasks.test.ts；help 写法改写见 cli-lang.test.ts。
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import { apiFromArgv, backoffMs, dedupePath, download, fetchWithRetry, isConnectError, looksLikeLocalPath, parseSseBody, promptOf, redactArgv, retryCommand, saveTexts, submitFailureHint, withRateLimitRetry } from "../src/commands/gen.js";
import { initLang } from "../src/core/i18n.js";
import { expandHome } from "../src/util/expand-home.js";

const CLI = path.join(process.cwd(), "dist", "main.cjs");

function run(args: string[]): { out: string; code: number } {
  try {
    const out = execFileSync("node", [CLI, "--json", "+gen", ...args, "--dry-run"], {
      encoding: "utf8",
      env: { ...process.env, THCLI_LANG: "en" },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
      // 请求体含 Base64 素材时输出可达数 MB，默认 1MB 会截断误报
      maxBuffer: 32 * 1024 * 1024,
    });
    return { out, code: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return { out: `${e.stdout ?? ""}${e.stderr ?? ""}`, code: e.status ?? 1 };
  }
}

function body(args: string[]): Record<string, unknown> {
  const { out, code } = run(args);
  assert.equal(code, 0, out);
  return (JSON.parse(out) as { Body: Record<string, unknown> }).Body;
}

/** 子命令级执行（不带 --dry-run，apis/tasks 等子命令未挂该选项） */
function runSub(args: string[], env: NodeJS.ProcessEnv = { ...process.env, THCLI_LANG: "en" }): { out: string; code: number } {
  try {
    const out = execFileSync("node", [CLI, ...args], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    });
    return { out, code: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return { out: `${e.stdout ?? ""}${e.stderr ?? ""}`, code: e.status ?? 1 };
  }
}

describe("+gen 接口字段 flag（--dry-run）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thcli-gen-"));
  const png = path.join(dir, "a.png");
  fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  // 合成音视频：本地文件编码只校验扩展名与体积，不解析内容
  const mp4 = path.join(dir, "a.mp4");
  fs.writeFileSync(mp4, Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypisom", "latin1"), Buffer.alloc(180)]));
  const mp3 = path.join(dir, "a.mp3");
  fs.writeFileSync(mp3, Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.alloc(197)]));

  it("flag 名即字段名：--prompt --size --layer-decomposition 直接进请求体", () => {
    const b = body(["wand/si-image/generation", "--model", "seedream-image-v5.0-pro", "--prompt", "cat", "--size", "2K", "--layer-decomposition", "true", "--watermark", "true"]);
    assert.deepEqual(b, { model: "seedream-image-v5.0-pro", prompt: "cat", size: "2K", layer_decomposition: true, watermark: true });
  });

  it("与运行时选项同名的字段改名挂载（minimax 生图 area → --image-area）：运行时 --area 不进请求体", () => {
    for (const api of ["wand/minimax-image/generation", "wand/minimax-image/edits"]) {
      const extra = api.endsWith("edits") ? ["--images", '[{"url":"https://x/a.jpg"}]'] : [];
      const b = body([api, "--model", "minimax-image-h3", "--prompt", "cat", ...extra, "--area", "sg"]);
      assert.equal("area" in b, false, api);
      const withArea = body([api, "--model", "minimax-image-h3", "--prompt", "cat", ...extra, "--image-area", "2K", "--area", "gz"]);
      assert.equal(withArea["area"], "2K", api);
      const help = runSub(["+gen", api, "--help"]).out;
      assert.match(help, /--image-area <1K\|2K\|4K>/);
      assert.doesNotMatch(help, /--param area/);
    }
    const r = run(["wand/minimax-image/generation", "--model", "minimax-image-h3", "--prompt", "cat", "--size", "1024x1024", "--image-area", "2K"]);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /--image-area/);
  });

  it("数组 / 对象传 JSON；本地图片按字段规则编码（dataUrl / 裸 Base64）", () => {
    const b = body(["wand/si-image/generation", "--model", "seedream-image-v5.0-pro", "--prompt", "cat", "--images", `["https://x/a.jpg","${png}"]`, "--optimize-prompt-options", '{"mode":"fast"}']);
    const images = b["images"] as string[];
    assert.equal(images[0], "https://x/a.jpg");
    assert.match(images[1]!, /^data:image\/png;base64,/);
    assert.deepEqual(b["optimize_prompt_options"], { mode: "fast" });

    const k = body(["wand/kling/image-to-video", "--model", "kling-video-v3", "--contents", `[{"type":"prompt","text":"cat"},{"type":"first_frame","url":"${png}"}]`]);
    const url = (k["contents"] as Array<{ url: string }>)[1]!.url;
    assert.match(url, /^data:image\/png;base64,/, "Kling 收 data URL");

    // vega：image_url / audio_url 本地文件编码为 data URL（audio 时长须 2~15s）；
    // video_url 仅公网 URL（拒绝内联 base64）
    const v = body(["wand/vega-videos/tasks", "--model", "wand-vega-video-1.0-lite", "--content", `[{"type":"text","text":"cat"},{"type":"image_url","image_url":{"url":"${png}"},"role":"first_frame"}]`]);
    assert.match((v["content"] as Array<{ image_url: { url: string } }>)[1]!.image_url.url, /^data:image\/png;base64,/);
    const v2 = body(["wand/vega-videos/tasks", "--model", "wand-vega-video-1.0-lite", "--content", `[{"type":"text","text":"cat"},{"type":"audio_url","audio_url":{"url":"${mp3}"},"role":"reference_audio"}]`]);
    assert.match((v2["content"] as Array<{ audio_url: { url: string } }>)[1]!.audio_url.url, /^data:audio\/mpeg;base64,/);

    // ASR 同步 data：本地文件 → 裸 Base64（无 data: 前缀）
    const a = body(["wand/asrproxy/sync_transcribe", "--model", "hy-asr-3.0-preview", "--data", mp3]);
    assert.ok(!String(a["data"]).startsWith("data:") && String(a["data"]).length > 100, "ASR data 裸 Base64");
    // ASR source：调用指南写法 zh / en 直接进请求体（两个模型都接受短码）
    for (const src of ["zh", "en"]) {
      assert.equal(body(["wand/asrproxy/sync_transcribe", "--model", "wand-asr-v1", "--input-url", "https://x/a.wav", "--source", src])["source"], src);
    }
    // ASR 同传：以 data 为准——请求体只带 data，并明确提示已忽略 input_url（--json 预演带 Notice 字段）
    const both = run(["wand/asrproxy/sync_transcribe", "--model", "hy-asr-3.0-preview", "--input-url", "https://x/a.wav", "--data", mp3]);
    assert.equal(both.code, 0, both.out);
    const bothJson = JSON.parse(both.out) as { Body: Record<string, unknown>; Notice?: string };
    assert.deepEqual(Object.keys(bothJson.Body).sort(), ["data", "model"]);
    assert.match(bothJson.Notice ?? "", /--data wins/);
    assert.deepEqual(Object.keys(body(["wand/asrproxy/sync_transcribe", "--model", "hy-asr-3.0-preview", "--input-url", "https://x/a.wav"])).sort(), ["input_url", "model"]);

    // Seedream：tiff / heic / heif 本地文件编码（IMAGE_MIME 补齐前会被误拒为不支持格式）
    for (const [ext, mime] of [["tiff", "image/tiff"], ["heic", "image/heic"], ["heif", "image/heif"]] as const) {
      const f = path.join(os.tmpdir(), `thcli-mime.${ext}`);
      fs.writeFileSync(f, Buffer.from([0, 1, 2, 3]));
      const s = body(["wand/si-image/generation", "--model", "seedream-image-v5.0-pro", "--prompt", "p", "--images", f]);
      assert.ok((s["images"] as string[])[0]!.startsWith(`data:${mime};base64,`), `${ext} → ${mime}`);
      fs.rmSync(f);
    }
  });

  it("单接口模型可省略 --model；--param 补充未收录字段（= 字符串、:= JSON）", () => {
    const b = body(["wand/hidream-image/images/generations", "--prompt", "cat", "--param", "new_field:=1", "--param", "tag=1"]);
    assert.deepEqual(b, { model: "hidream-image-o1-1.5", prompt: "cat", new_field: 1, tag: "1" });
  });

  it("覆盖关系：接口参数 < --param < --body；对象逐层合并", () => {
    const b = body([
      "wand/si-image/generation", "--model", "seedream-image-v5.0-pro", "--prompt", "flag", "--size", "2K",
      "--optimize-prompt-options", '{"mode":"standard"}',
      "--param", "prompt=param", "--param", "size=1K", "--param", "optimize_prompt_options.mode=fast",
      "--body", '{"prompt":"body"}',
    ]);
    assert.deepEqual(b, { model: "seedream-image-v5.0-pro", prompt: "body", size: "1K", optimize_prompt_options: { mode: "fast" } });
  });

  it("注册表默认值：flag 未传时写入请求体，4 个 minimax 音频接口 output_format 均默认 url；显式 flag / --param / --body 可覆盖", () => {
    // 缺陷回归：默认不传时上游走 hex/base64，长文本响应体超限被拒 502 502001。
    // 机制只测一个接口不够——4 个 default 是独立手写数据，任何一个漏写都要能发现
    const cases: Array<[string, string[]]> = [
      ["wand/minimax-tts/sync_tts", ["--model", "minimax-speech-2.8-hd", "--text", "hi", "--voice-setting", '{"voice_id":"male-qn-qingse"}']],
      ["wand/minimax-tts/sync_clone", ["--model", "minimax-voice-clone", "--audio-url", "https://x/a.mp3"]],
      ["wand/minimax-tts/sync_design", ["--model", "minimax-voice-design", "--prompt", "deep male", "--preview-text", "hi"]],
      ["wand/minimax-music/generation", ["--model", "minimax-music-v3.0", "--lyrics", "[Verse] x"]],
    ];
    for (const [api, base] of cases) assert.equal(body([api, ...base])["output_format"], "url", api);
    const tts = cases[0]!;
    assert.equal(body([tts[0], ...tts[1], "--output-format", "hex"])["output_format"], "hex");
    assert.equal(body([tts[0], ...tts[1], "--param", "output_format=hex"])["output_format"], "hex");
    assert.equal(body([tts[0], ...tts[1], "--body", '{"output_format":"hex"}'])["output_format"], "hex");
  });

  it("Mureka 三接口：generation 仅歌词成曲四字段（无 styles），easy/instrumental 的 flag 挂载与请求体", () => {
    assert.deepEqual(body(["wand/mureka-music/generation", "--model", "mureka-music-v9", "--lyrics", "[Verse] x"]), { model: "mureka-music-v9", lyrics: "[Verse] x" });
    assert.deepEqual(
      body(["wand/mureka-music/easy-generation", "--model", "mureka-music-v9", "--prompt", "summer", "--styles", '["pop"]']),
      { model: "mureka-music-v9", prompt: "summer", styles: ["pop"] },
    );
    assert.deepEqual(body(["wand/mureka-music/instrumental-generation", "--model", "mureka-music-v9", "--prompt", "lo-fi"]), { model: "mureka-music-v9", prompt: "lo-fi" });
    // --styles 已从 generation 挪到 easy：commander 报未知选项
    assert.match(run(["wand/mureka-music/generation", "--model", "mureka-music-v9", "--lyrics", "x", "--styles", '["pop"]']).out, /unknown option/);
  });

  it("Tenlai 异步 ASR：input_url 直传 URL；--data 本地音频转裸 Base64（png 会被媒体格式校验拦）；缺二选一 / 两个都传本地拦", () => {
    assert.deepEqual(body(["tenlai/asrproxy/create_rec_task", "--input-url", "https://x/a.mp3"]), { model: "tenlai-asr-v1.0", input_url: "https://x/a.mp3" });
    const wavFile = path.join(dir, "a.wav");
    fs.writeFileSync(wavFile, Buffer.from([0x52, 0x49, 0x46, 0x46])); // "RIFF"
    const withData = body(["tenlai/asrproxy/create_rec_task", "--data", wavFile]);
    assert.equal(withData["model"], "tenlai-asr-v1.0");
    assert.equal(withData["data"], Buffer.from([0x52, 0x49, 0x46, 0x46]).toString("base64"), "本地音频读字节转裸 Base64");
    assert.match(run(["tenlai/asrproxy/create_rec_task", "--data", png]).out, /not a supported audio\/video format/, "音频字段拒非音频文件");
    assert.match(run(["tenlai/asrproxy/create_rec_task"]).out, /requires one of/);
    assert.match(run(["tenlai/asrproxy/create_rec_task", "--input-url", "https://x/a.mp3", "--data", wavFile]).out, /accepts only one of/);
  });

  it("MiniMax 文档更新：sync_tts --stream 进请求体且流式不注入 url 默认（SSE 仅支持 hex）；sync_clone --file-id 与三选一校验", () => {
    const base = ["wand/minimax-tts/sync_tts", "--model", "minimax-speech-2.8-hd", "--text", "hi", "--voice-setting", '{"voice_id":"male-qn-qingse"}'];
    // stream=true：不注入 output_format（上游流式仅支持 hex 分段，url 会被拒 400）
    assert.deepEqual(body([...base, "--stream", "true"]), { model: "minimax-speech-2.8-hd", text: "hi", voice_setting: { voice_id: "male-qn-qingse" }, stream: true });
    assert.equal(body([...base, "--stream", "true", "--output-format", "hex"])["output_format"], "hex");
    // stream=true + 显式 url：本地早拦截（上游 400 的原文透出已验证，但报在本地更快）
    assert.match(run([...base, "--stream", "true", "--output-format", "url"]).out, /only supports hex/);
    assert.deepEqual(body(["wand/minimax-tts/sync_clone", "--model", "minimax-voice-clone", "--file-id", "123"]), {
      model: "minimax-voice-clone",
      output_format: "url",
      file_id: 123,
    });
    // audio_url / audio_data / file_id 三选一：全缺报需要传，多传报只能传一个
    assert.match(run(["wand/minimax-tts/sync_clone", "--model", "minimax-voice-clone"]).out, /requires one of/);
    assert.match(
      run(["wand/minimax-tts/sync_clone", "--model", "minimax-voice-clone", "--audio-url", "https://x/a.wav", "--audio-data", "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA="]).out,
      /only one of/,
    );
  });

  it("parseSseBody：data: JSON 分段 hex 顺序拼接 + [DONE] + 末段 usage 保留；请求体 format 回填；非 SSE 不误判", () => {
    const sse = [
      'data: {"base_resp":{"status_code":0},"data":{"audio":"6162","status":1}}',
      "",
      'data: {"base_resp":{"status_code":0},"data":{"audio":"63","status":1}}',
      "",
      'data: {"base_resp":{"status_code":0},"data":{"status":2},"status":"completed","usage":{"total_tokens":1750}}',
      "",
      "data: [DONE]",
    ].join("\n");
    const r = parseSseBody(sse, { audio_setting: { format: "wav" } })!;
    const data = r["data"] as Record<string, unknown>;
    assert.equal(data.audio, "616263", "hex 分段顺序拼接");
    assert.equal(data.status, 2);
    assert.equal(r["status"], "completed");
    assert.deepEqual(r["usage"], { total_tokens: 1750 });
    assert.equal((r["extra_info"] as Record<string, unknown>).audio_format, "wav", "流式末段无 extra_info，从请求体回填");
    assert.equal(parseSseBody('{"data":{"audio":"x"}}'), undefined, "非 SSE 文本不误判");
    assert.equal(parseSseBody("data: not-json"), undefined, "单段解析失败整体放弃");
    assert.equal(parseSseBody(""), undefined, "空文本不误判");
  });

  it("model 可由 --param / --body 指定，以最终请求体为准做接口白名单校验", () => {
    assert.equal(body(["wand/si-image/generation", "--prompt", "x", "--param", "model=seedream-image-v5.5"])["model"], "seedream-image-v5.5");
    assert.equal(
      body(["wand/si-image/generation", "--model", "seedream-image-v5.0-pro", "--prompt", "x", "--body", '{"model":"seedream-image-v5.0-flash"}'])["model"],
      "seedream-image-v5.0-flash",
    );
    const { out, code } = run(["wand/si-image/generation", "--model", "seedream-image-v5.0-pro", "--prompt", "x", "--body", '{"model":"kling-video-v3"}']);
    assert.notEqual(code, 0);
    assert.match(out, /kling-video-v3/);
  });

  it("其它接口的字段 / 已删除的公共参数：commander 直接报未知选项", () => {
    for (const flag of ["--aspect-ratio", "--ratio", "--duration", "--input"]) {
      const { out, code } = run(["wand/si-image/generation", "--model", "seedream-image-v5.0-pro", "--prompt", "x", flag, "1"]);
      assert.notEqual(code, 0, flag);
      assert.match(out, /unknown option/, flag);
    }
  });

  it("本地校验：只收 URL 的字段拒本地文件；模型不支持的字段报错；必填缺失报错", () => {
    // vega video_url 仅公网 URL（拒绝内联 base64）：本地 mp4 直接拦截
    assert.match(run(["wand/vega-videos/tasks", "--model", "wand-vega-video-1.0-lite", "--content", `[{"type":"video_url","video_url":{"url":"${mp4}"}}]`]).out, /only accepts public URLs/);
    assert.match(run(["api/3d/submit", "--model", "hy-3d-express", "--prompt", "x", "--face-count", "10000"]).out, /only supported by hy-3d-3\.0 \/ hy-3d-3\.1/);
    assert.match(run(["wand/minimax-tts/sync_tts", "--model", "minimax-speech-2.8-hd", "--text", "hi"]).out, /--voice-setting is required/);
  });

  it("本地校验：只收 URL 的字段传不存在的本地路径也拦截（不当 URL 发到服务端）", () => {
    // 缺陷回归：相对路径在 cwd 下不存在时曾被当普通 URL 字符串放行，
    // 直到服务端 url 校验 400002 才暴露，且已消耗一次提交
    assert.match(
      run(["wand/asrproxy/async_create", "--model", "hy-asr-3.0-preview", "--input-url", "./no-such-dir/speech-zh-10s.wav"]).out,
      /only accepts a public URL/,
    );
    // 不存在的绝对路径同样拦截
    assert.match(
      run(["wand/hunyuan-video/world2-scene", "--prompt", "x", "--image-url", "/nonexistent/a.png"]).out,
      /only accepts a public URL/,
    );
    // panorama 参考图改名 image_url（TokenPlan 最终版 9-23）：本地拦截、URL 直传
    assert.match(
      run(["wand/hunyuan-image/world2-panorama", "--prompt", "x", "--image-url", "/nonexistent/a.png"]).out,
      /only accepts a public URL/,
    );
    const pano = body(["wand/hunyuan-image/world2-panorama", "--prompt", "x", "--image-url", "https://example.com/a.jpg"]);
    assert.equal(pano["image_url"], "https://example.com/a.jpg");
  });

  it("本地校验：混元生图 --size 格式/宽高/面积（--param / --body 旁路也拦）", () => {
    const e = (args: string[]) => run(args).out;
    const v35 = ["wand/hunyuan-image/v35-generation", "--model", "hy-image-v3.5-preview", "--messages", '[{"role":"user","content":[{"type":"text","text":"cat"}]}]'];
    // 边界 4096x4096 = 16777216 恰好放行，4097x4096 超面积
    assert.equal(body([...v35, "--size", "4096x4096"])["size"], "4096x4096");
    assert.match(e([...v35, "--size", "4097x4096"]), /area exceeds the 16777216 limit/);
    // 只超宽高上限、面积未超（8193x2047=16775171）→ 报宽高而非面积
    assert.match(e([...v35, "--size", "8193x2047"]), /sides must be within \[256,8192\]/);
    // 宽高低于下限
    assert.match(e([...v35, "--size", "1024x200"]), /sides must be within \[256,8192\]/);
    // 格式错；大写 X 分隔不是合法格式（与服务端 WxH 小写一致）
    assert.match(e([...v35, "--size", "big"]), /must be WxH/);
    assert.match(e([...v35, "--size", "1024X1024"]), /must be WxH/);
    // --param 覆盖与 --body 最高优先级旁路同样拦截
    assert.match(e([...v35, "--param", "size=4097x4096"]), /area exceeds the 16777216 limit/);
    assert.match(
      e([...v35, "--body", '{"model":"hy-image-v3.5-preview","size":"4097x4096"}']),
      /area exceeds the 16777216 limit/,
    );
  });

  it("本地校验：嵌套媒体子路径（vidu subjects[].videos，dataUrl 编码，mp4/avi/mov ≤20MB）", () => {
    // 存在的本地文件但不在音视频格式白名单 → 拦截
    assert.match(
      run(["wand/vidu/reference-to-video", "--model", "vidu-video-q2-pro", "--prompt", "@a dancing", "--subjects", `[{"name":"a","videos":["${png}"]}]`]).out,
      /not a supported audio\/video format/,
    );
    // 本地 mp4 → data URL 编码（URL 生成不走网络，dry-run 只编码请求体）
    const local = body(["wand/vidu/reference-to-video", "--model", "vidu-video-q2-pro", "--prompt", "@a dancing", "--subjects", `[{"name":"a","videos":["${mp4}"]}]`]);
    assert.match((local["subjects"] as Array<{ videos: string[] }>)[0]!.videos[0]!, /^data:video\/mp4;base64,/);
    // subjects[].images 仍可传本地文件（dataUrl 编码），且 videos 传 URL 正常放行
    const b = body(["wand/vidu/reference-to-video", "--model", "vidu-video-q2-pro", "--prompt", "@a dancing", "--subjects", `[{"name":"a","images":["${png}"],"videos":["https://x/dance.mp4"]}]`]);
    const s = (b["subjects"] as Array<{ images: string[]; videos: string[] }>)[0]!;
    assert.match(s.images[0]!, /^data:image\/png;base64,/);
    assert.equal(s.videos[0], "https://x/dance.mp4");
  });
});

describe("429 退避重试", () => {
  initLang("en");
  const rl = (retryAfterSec?: number) => Object.assign(new Error("HTTP 429"), { rateLimited: true, retryAfterSec });

  it("退避节奏 1s/2s/4s，之后每次 4s；Retry-After 优先且单次 ≤60s", () => {
    assert.equal(backoffMs(1), 1_000);
    assert.equal(backoffMs(2), 2_000);
    assert.equal(backoffMs(3), 4_000);
    assert.equal(backoffMs(4), 4_000);
    assert.equal(backoffMs(9), 4_000);
    assert.equal(backoffMs(1, 7), 7_000);
    assert.equal(backoffMs(1, 120), 60_000);
  });

  it("429 重试后成功：节奏与提示回调正确", async () => {
    let n = 0;
    const waits: number[] = [];
    const notes: string[] = [];
    const out = await withRateLimitRetry(
      async () => {
        if (++n <= 2) throw rl();
        return "ok";
      },
      3,
      (i) => notes.push(`${i.attempt}/${i.total}/${i.sec}`),
      async (ms) => {
        waits.push(ms);
      },
    );
    assert.equal(out, "ok");
    assert.deepEqual(waits, [1_000, 2_000]);
    assert.deepEqual(notes, ["1/3/1", "2/3/2"]);
  });

  it("Retry-After 优先；耗尽后报错含已重试次数；--retry 0 不重试", async () => {
    let n = 0;
    const waits: number[] = [];
    await assert.rejects(
      withRateLimitRetry(
        async () => {
          n++;
          throw rl(9);
        },
        3,
        undefined,
        async (ms) => {
          waits.push(ms);
        },
      ),
      /Still rate limited after 3 retries/,
    );
    assert.equal(n, 4);
    assert.deepEqual(waits, [9_000, 9_000, 9_000]);

    let m = 0;
    await assert.rejects(
      withRateLimitRetry(
        async () => {
          m++;
          throw rl();
        },
        0,
        undefined,
        async () => {},
      ),
      /HTTP 429/,
    );
    assert.equal(m, 1);
  });

  it("非 429 错误不重试；累计等待超 60s 预算提前耗尽", async () => {
    let n = 0;
    await assert.rejects(
      withRateLimitRetry(
        async () => {
          n++;
          throw new Error("boom");
        },
        3,
        undefined,
        async () => {},
      ),
      /boom/,
    );
    assert.equal(n, 1);

    let k = 0;
    const waits: number[] = [];
    await assert.rejects(
      withRateLimitRetry(
        async () => {
          k++;
          throw rl(25);
        },
        5,
        undefined,
        async (ms) => {
          waits.push(ms);
        },
      ),
      /Still rate limited after 2 retries/,
    );
    assert.equal(k, 3);
    assert.deepEqual(waits, [25_000, 25_000]);
  });
});

describe("下载退避重试", () => {
  it("网络错误重试后成功；429/5xx 可重试；网络错误耗尽抛带产物去向提示", async () => {
    // 网络错误 1 次后成功，退避 1s
    let n = 0;
    const waits: number[] = [];
    const ok = await fetchWithRetry(
      "https://x/a.mp4",
      async () => {
        if (n++ === 0) throw new TypeError("fetch failed");
        return new Response("ok");
      },
      async (ms) => {
        waits.push(ms);
      },
    );
    assert.equal(ok.status, 200);
    assert.deepEqual(waits, [1_000]);

    // 429 → 重试后 200
    let m = 0;
    const r429 = await fetchWithRetry(
      "u",
      async () => (m++ === 0 ? new Response("limited", { status: 429 }) : new Response("ok")),
      async () => {},
    );
    assert.equal(r429.status, 200);

    // 5xx 重试 2 次后仍 5xx → 返回响应由调用方报 downloadFailed（不吞状态码）
    const waits5: number[] = [];
    const r5 = await fetchWithRetry(
      "u",
      async () => new Response("boom", { status: 502 }),
      async (ms) => {
        waits5.push(ms);
      },
    );
    assert.equal(r5.status, 502);
    assert.deepEqual(waits5, [1_000, 2_000]);

    // 网络错误耗尽 → 提示产物未丢、重跑命令可再下载
    await assert.rejects(
      fetchWithRetry(
        "u",
        async () => {
          throw new TypeError("fetch failed");
        },
        async () => {},
      ),
      /Download failed \(network error after 2 retries\).*rerun the same status command/s,
    );
  });
});

describe("~ 展开", () => {
  it("~/ 与裸 ~ 展开到主目录；~其它用户名明确报错；普通路径原样", () => {
    const home = os.homedir();
    assert.equal(expandHome("~/thcli-out"), path.join(home, "thcli-out"));
    assert.equal(expandHome("~"), home);
    assert.equal(expandHome("./out"), "./out");
    assert.equal(expandHome("/abs/out"), "/abs/out");
    // ~user 形式不静默展开（曾会把 ./~user 建进当前目录或错拼到主目录下）
    assert.throws(() => expandHome("~root/out"), /cross-platform|absolute path/);
  });
});

describe("+gen 子命令 apis", () => {
  it("apis 列出接口；旧名 models 不再是子命令（按接口 ID 报错并指引 apis）", () => {
    const apis = runSub(["+gen", "apis"]);
    assert.equal(apis.code, 0, apis.out);
    assert.match(apis.out, /wand\/vidu\/text-to-video/);
    const detail = runSub(["+gen", "apis", "wand/si-image/generation"]);
    assert.equal(detail.code, 0, detail.out);
    assert.match(detail.out, /seedream-image-v5\.0-pro/);
    const old = runSub(["+gen", "models"]);
    assert.notEqual(old.code, 0);
    assert.match(old.out, /\+gen apis/);
  });

  it("apis <接口> --json 透出 Media 与 ModelNote", () => {
    const video = runSub(["--json", "+gen", "apis", "wand/hunyuan-video/generation"]);
    assert.equal(video.code, 0, video.out);
    const params = (JSON.parse(video.out) as { Params: Array<{ Flag: string; Media?: { encoding: string } }> }).Params;
    assert.equal(params.find((p) => p.Flag === "--image")?.Media?.encoding, "dataUrl");
    assert.equal(params.find((p) => p.Flag === "--image-url")?.Media?.encoding, "urlOnly");

    const image = runSub(["--json", "+gen", "apis", "wand/kling-image/generation"]);
    assert.equal(image.code, 0, image.out);
    assert.ok((JSON.parse(image.out) as { ModelNote?: string }).ModelNote, image.out);
  });
});

describe("--output 防覆盖", () => {
  it("dedupePath：不撞名原样；本批/磁盘撞名依次加 -2、-3；保留原下标", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thcli-dedupe-"));
    const free = path.join(dir, "a.txt");
    assert.equal(dedupePath(free, new Set()), free);
    // 本批（内存 Set）撞名
    assert.equal(dedupePath(free, new Set([free])), path.join(dir, "a-2.txt"));
    // 磁盘撞名：result-1.txt 已存在 → result-1-2.txt；-2 也占 → -3
    fs.writeFileSync(path.join(dir, "result-1.txt"), "old");
    assert.equal(dedupePath(path.join(dir, "result-1.txt"), new Set()), path.join(dir, "result-1-2.txt"));
    fs.writeFileSync(path.join(dir, "result-1-2.txt"), "old2");
    assert.equal(dedupePath(path.join(dir, "result-1.txt"), new Set()), path.join(dir, "result-1-3.txt"));
    // 无扩展名文件
    fs.writeFileSync(path.join(dir, "LICENSE"), "x");
    assert.equal(dedupePath(path.join(dir, "LICENSE"), new Set()), path.join(dir, "LICENSE-2"));
  });

  it("saveTexts：同目录二次写入不覆盖（缺陷场景），内容互不干扰", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thcli-texts-"));
    const first = saveTexts(["hello"], dir, 0);
    assert.equal(path.basename(first[0]!), "result-0.txt");
    // 批量循环：第二个任务写同一目录，不再静默覆盖
    const second = saveTexts(["world"], dir, 0);
    assert.equal(path.basename(second[0]!), "result-0-2.txt");
    assert.equal(fs.readFileSync(first[0]!, "utf8"), "hello");
    assert.equal(fs.readFileSync(second[0]!, "utf8"), "world");
  });

  it("download：data URL 同目录二次写入防覆盖（重跑同一任务不丢旧产物）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thcli-dl-"));
    const wav = "data:audio/wav;base64,UklGRg==";
    const a = await download([wav], dir);
    const b = await download([wav], dir);
    assert.equal(path.basename(a[0]!), "result-0.wav");
    assert.equal(path.basename(b[0]!), "result-0-2.wav");
    // 第三个任务多产物：撞名下标继续找空位，未撞名下标正常落位
    const c = await download([wav, wav], dir);
    assert.equal(path.basename(c[0]!), "result-0-3.wav");
    assert.equal(path.basename(c[1]!), "result-1.wav");
  });
});

describe("+gen 命令行容错", () => {
  const I = "wand/hidream-image/images/generations";
  const S = "wand/si-image/generation";

  it("重试命令提示里的凭证换成占位符（空格与 = 两种写法）", () => {
    assert.deepEqual(
      redactArgv(["+gen", I, "--api-key", "sk-xyz", "--secret-id=AKID1", "--secret-key", "s3", "--prompt", "cat"]),
      ["+gen", I, "--api-key", "<API_KEY>", "--secret-id=<SECRET_ID>", "--secret-key", "<SECRET_KEY>", "--prompt", "cat"],
    );
    const cmd = retryCommand(["+gen", I, "--api-key", "sk-xyz", "--prompt", "a cat"]);
    assert.ok(!cmd.includes("sk-xyz"), cmd);
    assert.ok(cmd.endsWith(`+gen ${I} --api-key '<API_KEY>' --prompt 'a cat'`), cmd);
  });

  it("接口 ID 识别跳过选项值；开关选项不吞后一个参数", () => {
    const bools = new Set(["--dry-run", "--json", "--no-wait", "--verbose", "--help"]);
    assert.equal((apiFromArgv(["+gen", "--model", "hidream-image-o1-1.5", I], bools) as { id: string }).id, I);
    assert.equal((apiFromArgv(["+gen", "--dry-run", I], bools) as { id: string }).id, I);
    assert.equal((apiFromArgv(["+gen", "--timeout=60", I], bools) as { id: string }).id, I);
    assert.equal(apiFromArgv(["+gen", "--json", "status", I, "t1"], bools), undefined);
    assert.equal(apiFromArgv(["+gen", "--model", "x", "nope/api"], bools), "unknown");
  });

  it("选项写在接口 ID 前、--json / --lang 写在接口 ID 后都能解析", () => {
    assert.equal(body(["--model", "hidream-image-o1-1.5", I, "--prompt", "cat"])["prompt"], "cat");
    const { out, code } = runSub(["+gen", I, "--prompt", "cat", "--dry-run", "--json", "--lang", "en"]);
    assert.equal(code, 0, out);
    assert.equal((JSON.parse(out) as { Api: string }).Api, I);
  });

  it("--retry：0 = 不重试可用；负数 / 小数拦截", () => {
    assert.equal(run([I, "--prompt", "cat", "--retry", "0"]).code, 0);
    for (const v of ["-1", "1.5", "x"]) {
      const { out, code } = run([I, "--prompt", "cat", "--retry", v]);
      assert.notEqual(code, 0);
      assert.match(out, /--retry needs a non-negative integer/);
    }
  });

  it("像本地路径但文件不存在的值本地拦截；URL / 裸 Base64 原样放行", () => {
    assert.equal(looksLikeLocalPath("./typo.png"), true);
    assert.equal(looksLikeLocalPath("~/a/b.mp4"), true);
    assert.equal(looksLikeLocalPath("/tmp/x/a.jpg"), true);
    assert.equal(looksLikeLocalPath("cat.webp"), true);
    assert.equal(looksLikeLocalPath("https://x/a.png"), false);
    assert.equal(looksLikeLocalPath("asset://abc.png"), false);
    assert.equal(looksLikeLocalPath("/9j/4AAQSkZJRgABAQ=="), false);
    const { out, code } = run([S, "--model", "seedream-image-v5.0-pro", "--prompt", "cat", "--images", '["./typo.png"]']);
    assert.notEqual(code, 0);
    assert.match(out, /--images looks like a local file path, but the file does not exist: \.\/typo\.png/);
    assert.deepEqual(body([S, "--model", "seedream-image-v5.0-pro", "--prompt", "cat", "--images", '["https://x/a.png"]'])["images"], ["https://x/a.png"]);
  });
});

describe("+gen 提交失败指引与任务记录提示词", () => {
  it("只有连接前失败才断言未提交；超时 / 断连按同步、异步分别提示可能已计费 / 已创建", () => {
    initLang("en");
    const netErr = (code?: string) => Object.assign(new TypeError("fetch failed"), { networkError: true, cause: { code } });
    const timeout = Object.assign(new Error("timeout"), { requestTimeout: true });
    assert.equal(isConnectError(netErr("ECONNREFUSED")), true);
    assert.equal(isConnectError(netErr("ENOTFOUND")), true);
    assert.equal(isConnectError(netErr("ECONNRESET")), false);
    assert.equal(isConnectError(netErr()), false);
    assert.match(submitFailureHint(netErr("ENOTFOUND"), true, "c"), /request never sent/);
    assert.match(submitFailureHint(netErr("ENOTFOUND"), false, "c"), /request never sent/);
    assert.match(submitFailureHint(netErr("ECONNRESET"), true, "c"), /may have arrived and been generated and billed/);
    assert.match(submitFailureHint(netErr("ECONNRESET"), false, "c"), /cannot confirm whether the task was created/);
    assert.match(submitFailureHint(timeout, true, "c"), /may still be generated and billed/);
    assert.match(submitFailureHint(timeout, false, "c"), /cannot confirm whether the task was created/);
  });

  it("提示词：顶层 prompt / text 优先，否则取 contents / content / messages 的文本块", () => {
    assert.equal(promptOf({ prompt: "p", contents: [{ type: "prompt", text: "x" }] }), "p");
    assert.equal(promptOf({ text: "tts" }), "tts");
    assert.equal(promptOf({ contents: [{ type: "prompt", text: "猫" }, { type: "first_frame", url: "https://x" }] }), "猫");
    assert.equal(promptOf({ content: [{ type: "image_url", image_url: { url: "u" } }, { type: "text", text: "狗" }] }), "狗");
    assert.equal(promptOf({ messages: [{ role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }] }), "a b");
    assert.equal(promptOf({ messages: [{ role: "user", content: "hi" }] }), "hi");
    assert.equal(promptOf({ contents: [{ type: "first_frame", url: "u" }] }), "");
  });
});

describe("+gen status / tasks / resource 本地校验（不触网）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thcli-res-"));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pngs = [1, 2, 3, 4, 5].map((i) => {
    const f = path.join(dir, `${i}.png`);
    fs.writeFileSync(f, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    return f;
  });
  const mp3 = path.join(dir, "a.mp3");
  fs.writeFileSync(mp3, Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.alloc(197)]));
  // 素材校验在 require 之前，name / description 先齐备才能测到素材分支
  const EL = ["resource", "kling-element", "create", "--element-name", "n", "--element-description", "d"];

  it("status：本机无任务记录时推断不出模型，提示补 --model", () => {
    for (const api of ["wand/vidu/text-to-video", "tenlai/asrproxy/create_rec_task"]) {
      const { out, code } = runSub(["+gen", "status", api, "e2e-not-exist-999"]);
      assert.notEqual(code, 0, api);
      assert.match(out, /No local record of task e2e-not-exist-999/, api);
      assert.match(out, /add --model <model used at submission>/, api);
      assert.match(out, /thcli \+gen tasks/, api);
    }
  });

  it("status 只查不提交：--param / --body / --dry-run / --no-wait 都不挂", () => {
    for (const flag of ["--param", "--body", "--dry-run", "--no-wait"]) {
      const { out, code } = runSub(["+gen", "status", "wand/vidu/text-to-video", "t1", flag]);
      assert.notEqual(code, 0, flag);
      assert.match(out, new RegExp(`unknown option '${flag}'`), flag);
    }
  });

  it("tasks：--limit 须为正整数（0 / 负数 / 小数 / 非数字）", () => {
    for (const v of ["0", "-1", "1.5", "abc"]) {
      const { out, code } = runSub(["+gen", "tasks", "--limit", v]);
      assert.notEqual(code, 0, v);
      assert.match(out, new RegExp(`--limit needs a positive integer, got: ${v.replace(".", "\\.")}`), v);
    }
  });

  it("resource kling-element create：图片张数与素材互斥", () => {
    const one = run([...EL, "--images", pngs[0]!]);
    assert.notEqual(one.code, 0);
    assert.match(one.out, /An image subject needs at least 2 reference images/);

    const five = run([...EL, ...pngs.flatMap((p) => ["--images", p])]);
    assert.notEqual(five.code, 0);
    assert.match(five.out, /A custom element takes at most 4 reference images/);

    const both = run([...EL, "--images", pngs[0]!, "--ref-video", "https://x/a.mp4"]);
    assert.notEqual(both.code, 0);
    assert.match(both.out, /--images and --ref-video are mutually exclusive/);

    const none = run(EL);
    assert.notEqual(none.code, 0);
    assert.match(none.out, /Creating an element requires --images or --ref-video/);
  });

  it("resource kling-element create：缺 --element-name 报必填（素材齐全时）", () => {
    const { out, code } = run(["resource", "kling-element", "create", "--element-description", "d", "--images", pngs[0]!, "--images", pngs[1]!]);
    assert.notEqual(code, 0);
    assert.match(out, /Missing required param: --element-name/);
  });

  it("resource kling-element create：2 张图 → image_refer（正面 + refer_images，裸 Base64）", () => {
    const b = body([...EL, "--images", pngs[0]!, "--images", pngs[1]!]);
    assert.equal(b["reference_type"], "image_refer");
    const list = b["element_image_list"] as { frontal_image: string; refer_images: Array<{ image_url: string }> };
    assert.equal(list.frontal_image, fs.readFileSync(pngs[0]!).toString("base64"), "主体图片走裸 Base64");
    assert.equal(list.refer_images.length, 1);
    assert.equal(list.refer_images[0]!.image_url, fs.readFileSync(pngs[1]!).toString("base64"), "参考图同样走裸 Base64");
    assert.equal(b["element_name"], "n");
    assert.equal(b["element_description"], "d");
  });

  it("resource kling-voice create：素材二选一（都缺 / 都传）", () => {
    const none = run(["resource", "kling-voice", "create", "--voice-name", "v"]);
    assert.notEqual(none.code, 0);
    assert.match(none.out, /Creating a voice requires --input \(reference audio\) or --video-id/);

    const both = run(["resource", "kling-voice", "create", "--voice-name", "v", "--input", mp3, "--video-id", "vid1"]);
    assert.notEqual(both.code, 0);
    assert.match(both.out, /--input and --video-id are mutually exclusive/);

    assert.deepEqual(body(["resource", "kling-voice", "create", "--voice-name", "v", "--video-id", "vid1"]), { voice_name: "v", video_id: "vid1" });
  });

  it("resource get / delete：必填 ID 选项缺失由 commander 拦下", () => {
    const cases: Array<[string[], RegExp]> = [
      [["+gen", "resource", "kling-element", "get"], /required option '--task-id <id>' not specified/],
      [["+gen", "resource", "kling-element", "delete"], /required option '--element-id <id>' not specified/],
      [["+gen", "resource", "kling-voice", "delete"], /required option '--voice-id <id>' not specified/],
    ];
    for (const [args, re] of cases) {
      const { out, code } = runSub(args);
      assert.notEqual(code, 0, args.join(" "));
      assert.match(out, re, args.join(" "));
    }
  });
});

describe("+gen 轮询参数校验（触网前拦截）", () => {
  // status --wait：pollTiming 在第一次查询之前校验，非法值不会发出请求。
  // chatHost 指向本机未监听端口：校验若回归到请求之后，也不会打到真实端点。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thcli-dead-"));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = path.join(dir, "config.json");
  fs.writeFileSync(config, JSON.stringify({ sites: { cn: { regions: { gz: { chatHost: "127.0.0.1:1" } } } } }));
  const env = { ...process.env, THCLI_LANG: "en", THCLI_CONFIG: config };
  // --timeout 10：校验若回归，轮询撞本机拒连会在 10s 内以超时错误失败，而不是等默认 1800s
  const base = ["+gen", "status", "wand/vidu/text-to-video", "t1", "--model", "vidu-video-q2", "--wait", "--timeout", "10", "--api-key", "sk-fake"];

  it("--interval / --timeout 须为正数：非数字 / 0 / 负数 / 空串都在请求前报错", () => {
    for (const flag of ["--interval", "--timeout"]) {
      for (const v of ["abc", "0", "-1", ""]) {
        const { out, code } = runSub([...base, flag, v], env);
        assert.notEqual(code, 0, `${flag} ${v}`);
        assert.match(out, new RegExp(`${flag} needs a positive number`), `${flag} ${v}`);
      }
    }
  });
});

describe("Ctrl+C 中断指引（本地挂起端点 + 真 SIGINT）", () => {
  const resDir = fs.mkdtempSync(path.join(os.tmpdir(), "thcli-sig-res-"));
  after(() => fs.rmSync(resDir, { recursive: true, force: true }));

  /**
   * chatHost 指到一个只接受连接、永不响应的本地端口（THCLI_CONFIG 覆盖）：请求必然挂起，
   * 连上即说明已进入请求段、指引已挂上，此时发 SIGINT。全程不碰真实端点、不计费。
   */
  async function interrupt(args: string[]): Promise<{ code: number | null; out: string }> {
    const sockets: net.Socket[] = [];
    const srv = net.createServer((s) => sockets.push(s));
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as net.AddressInfo).port;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thcli-sig-"));
    const config = path.join(dir, "config.json");
    fs.writeFileSync(config, JSON.stringify({ sites: { cn: { regions: { gz: { chatHost: `127.0.0.1:${port}` } } } } }));
    const child = spawn("node", [CLI, ...args], {
      env: { ...process.env, THCLI_LANG: "en", THCLI_CONFIG: config },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d));
    child.stderr.on("data", (d: Buffer) => (out += d));
    const connected = new Promise<boolean>((resolve) => srv.once("connection", () => resolve(true)));
    const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
    const TIMEOUT = Symbol("timeout");
    // 两段等待都带上限：既不挂死整套测试，失败时也能从 out 看出卡在哪
    const deadline = (ms: number) => {
      let timer: NodeJS.Timeout | undefined;
      const p = new Promise<typeof TIMEOUT>((resolve) => (timer = setTimeout(() => resolve(TIMEOUT), ms)));
      return { p, stop: () => clearTimeout(timer) };
    };
    const waitConnect = deadline(15_000);
    const waitExit = deadline(10_000);
    try {
      const started = await Promise.race([connected, exited.then(() => false), waitConnect.p]);
      waitConnect.stop();
      if (started === TIMEOUT) throw new Error(`15s 内未发起请求：${out}`);
      assert.equal(started, true, `请求未发出就退出了：${out}`);
      child.kill("SIGINT");
      const code = await Promise.race([exited, waitExit.p]);
      waitExit.stop();
      if (code === TIMEOUT) throw new Error(`SIGINT 后 10s 未退出：${out}`);
      return { code, out };
    } finally {
      waitConnect.stop();
      waitExit.stop();
      child.kill("SIGKILL");
      for (const s of sockets) s.destroy();
      srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it("轮询等待中中断：退出码 130 + 任务 ID + 重查命令", async () => {
    const { code, out } = await interrupt(["+gen", "status", "wand/vidu/text-to-video", "t1", "--model", "vidu-video-q2", "--wait", "--api-key", "sk-fake", "--timeout", "60"]);
    assert.equal(code, 130, out);
    assert.match(out, /Interrupted; the task is still running, task ID: t1/);
    assert.match(out, /thcli \+gen status wand\/vidu\/text-to-video t1 --wait/);
  });

  it("同步提交中中断：提示可能已计费 + 可复制的重跑命令（凭证脱敏）", async () => {
    const { code, out } = await interrupt(["+gen", "wand/si-image/generation", "--model", "seedream-image-v5.0-pro", "--prompt", "cat", "--api-key", "sk-fake"]);
    assert.equal(code, 130, out);
    assert.match(out, /may still be processed and billed/);
    assert.match(out, /thcli \+gen wand\/si-image\/generation --model seedream-image-v5\.0-pro --prompt cat --api-key '<API_KEY>'/);
    assert.ok(!out.includes("sk-fake"), out);
  });

  it("异步提交中中断：结果未知 + 指路 +gen tasks（不诱导重提防重复扣费）", async () => {
    const { code, out } = await interrupt(["+gen", "wand/vidu/text-to-video", "--model", "vidu-video-q2", "--prompt", "cat", "--api-key", "sk-fake"]);
    assert.equal(code, 130, out);
    assert.match(out, /the request was sent, outcome unknown\. Recent tasks: thcli \+gen tasks/);
  });

  it("resource 创建提交中中断：同样按结果未知提示", async () => {
    const images = [1, 2].map((i) => {
      const f = path.join(resDir, `${i}.png`);
      fs.writeFileSync(f, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      return f;
    });
    const { code, out } = await interrupt([
      "+gen", "resource", "kling-element", "create", "--element-name", "n", "--element-description", "d",
      "--images", images[0]!, "--images", images[1]!, "--api-key", "sk-fake",
    ]);
    assert.equal(code, 130, out);
    assert.match(out, /the request was sent, outcome unknown\. Recent tasks: thcli \+gen tasks/);
  });
});
