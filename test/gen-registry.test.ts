/**
 * +gen 接口注册表：字段契约、请求体校验、参数解析、本地文件编码、响应归一化、--param / --body 覆盖层。
 *
 * +gen 按接口组织：接口参数 = 官方接口请求体顶层字段，flag 名即字段名（下划线换连字符）。
 * 这里把官方调用指南（tools/文档参数表.xlsx）当作契约：每个接口的字段清单、必填、适用模型都要对上；
 * 文档示例的响应要能被正确归一化。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { initLang } from "../src/core/i18n.js";
import {
  checkBody,
  APIS,
  apiOf,
  apiSupportsModel,
  FAMILIES,
  familyOf,
  mapMedia,
  type MediaSpec,
  normalizeState,
  paramHelpText,
  paramUsage,
  parseParams,
  parseParamValue,
  parseResponse,
  RESERVED_FLAGS,
  isRestrictedModel,
  visibleModels,
  visibleParams,
} from "../src/core/gen-registry.js";

// 校验文案走 locales：本文件按英文断言（node --test 每个文件独立进程，不影响其他文件）；中文另有专门用例
initLang("en");

const ep = (id: string) => apiOf(id)!;
const fields = (id: string) => ep(id).params.map((p) => p.path);
const param = (id: string, field: string) => ep(id).params.find((p) => p.path === field)!;
/** 单数 media 收窄（media 可为数组：不同子路径不同规则；数组取第一条） */
const single = (id: string, field: string): MediaSpec => {
  const media = param(id, field).media;
  return (Array.isArray(media) ? media[0] : media)!;
};

describe("注册表完整性", () => {
  it("模型 ID 全局唯一，异步族都有 taskIdOf 与 query", () => {
    const seen = new Set<string>();
    for (const f of FAMILIES) {
      for (const m of f.models) {
        assert.ok(!seen.has(m), `重复的模型 ${m}`);
        seen.add(m);
      }
      if (!f.sync) assert.ok(f.taskIdOf && f.query, f.id);
    }
  });

  it("每个族都声明了官方调用指南；接口 ID 唯一且提交路径正确", () => {
    for (const f of FAMILIES) {
      for (const d of [f.doc].flat()) assert.match(d, /^https:\/\/cloud\.tencent\.com\/document\/product\/1823\/\d+$/, `${f.id} ${d}`);
    }
    assert.equal(APIS.length, 42);
    assert.equal(new Set(APIS.map((e) => e.id)).size, APIS.length);
    assert.equal(ep("wand/vidu/text-to-video").path, "/v1/wand/vidu/text-to-video");
    assert.equal(ep("api/3d/submit").path, "/v1/api/3d/submit");
    assert.equal(ep("wand/kling-image/image-generation").path, "/v1/wand/kling/image-generation");
    assert.equal(ep("wand/kling-image/long-image-generation").path, "/v1/wand/kling/long-image-generation");
  });

  it("flag 名 = 字段名下划线换连字符（与运行时 / 全局选项同名的显式改名）；接口内无重复字段与 flag；不再有 model 之外的公共参数", () => {
    const RENAMED: Record<string, string> = { area: "image-area" };
    for (const e of APIS) {
      const seen = new Set<string>();
      const flags = new Set<string>();
      for (const p of e.params) {
        const kebab = p.path.replace(/_/g, "-");
        assert.equal(p.flag, RESERVED_FLAGS.has(kebab) ? RENAMED[p.path] : kebab, `${e.id} ${p.path}`);
        assert.ok(!RESERVED_FLAGS.has(p.flag), `${e.id} --${p.flag} 与运行时 / 全局选项同名`);
        assert.ok(!p.flag.startsWith("no-"), `${e.id} --${p.flag} 会被 commander 当作取反开关`);
        assert.ok(!flags.has(p.flag), `${e.id} 重复 flag --${p.flag}`);
        flags.add(p.flag);
        assert.ok(!seen.has(p.path), `${e.id} 重复字段 ${p.path}`);
        assert.notEqual(p.path, "model", `${e.id} model 由 --model 统一传`);
        seen.add(p.path);
      }
    }
  });

  it("默认值声明合法：仅 value 类字段可设，类型与 valueType 一致，值在 choices 内，且不限定 models", () => {
    for (const e of APIS) {
      for (const p of e.params) {
        if (p.default === undefined) continue;
        assert.equal(p.kind, "value", `${e.id} --${p.flag}：object/array 字段不支持默认值`);
        if (typeof p.default === "function") continue; // 条件默认值（如 sync_tts 流式不注入 url）无静态值可断言
        if (p.valueType) assert.equal(typeof p.default, p.valueType, `${e.id} --${p.flag}：默认值类型应与 valueType 一致`);
        else assert.ok(typeof p.default === "string" || typeof p.default === "number", `${e.id} --${p.flag}：智能标量的默认值只能是 string/number`);
        if (p.choices) assert.ok(p.choices.some((c) => c === p.default), `${e.id} --${p.flag}：默认值须在 choices 内`);
        // apiFlagValues 注入 default 时不校验模型适配：带 models 的字段会让不适用的模型「没传却报错」（checkBody 拦截）
        assert.ok(!p.models, `${e.id} --${p.flag}：default 字段不得限定 models——需按模型分派默认值时，先让注入挪到 model 确定之后`);
      }
    }
  });

  it("接口字段清单与官方调用指南一致（防漏参 / 防多参）", () => {
    const cases: Array<[string, string[]]> = [
      ["wand/hunyuan-image/v35-generation", ["messages", "size", "seed", "generate_max_pixels", "resize_max_pixels", "session", "footnote", "use_search_tool"]],
      ["wand/si-image/generation", ["prompt", "images", "size", "layer_decomposition", "optimize_prompt_options", "output_format", "background", "response_format", "watermark"]],
      ["wand/vega-images/generations", ["prompt", "input", "size"]],
      ["wand/vidu-image/generation", ["prompt", "images", "aspect_ratio", "resolution", "seed", "callback_url"]],
      ["wand/kling-image/generation", ["prompt", "negative_prompt", "image", "image_list", "element_list", "aspect_ratio", "resolution", "n", "watermark_info", "result_type", "series_amount"]],
      ["wand/kling-image/image-generation", ["contents", "settings", "options"]],
      ["wand/kling-image/long-image-generation", ["contents", "settings", "options"]],
      ["wand/hidream-image/images/generations", ["prompt", "size"]],
      ["wand/hidream-image/images/edits", ["prompt", "images", "size"]],
      ["wand/minimax-image/generation", ["prompt", "n", "size", "aspect_ratio", "area", "output_format", "response_format", "output_compression", "aigc_watermark", "disable_prompt_enhanced"]],
      ["wand/minimax-image/edits", ["images", "prompt", "n", "size", "aspect_ratio", "area", "output_format", "response_format", "output_compression", "aigc_watermark", "disable_prompt_enhanced"]],
      ["wand/hunyuan-video/generation", ["prompt", "negative_prompt", "image", "image_url", "n", "duration", "aspect_ratio", "resolution", "revise", "moderation", "seed", "footnote"]],
      ["wand/kling/text-to-video", ["prompt", "settings", "options"]],
      ["wand/kling/image-to-video", ["contents", "settings", "options"]],
      ["wand/kling/omni-video", ["contents", "settings", "options"]],
      ["wand/kling/motion-control", ["contents", "settings", "options"]],
      ["wand/vidu/text-to-video", ["prompt", "style", "duration", "aspect_ratio", "resolution", "movement_amplitude", "bgm", "audio", "audio_type", "seed", "payload", "watermark", "wm_url"]],
      ["wand/vidu/image-to-video", ["images", "prompt", "audio", "audio_type", "voice_id", "is_rec", "bgm", "duration", "resolution", "movement_amplitude", "seed", "payload", "watermark", "wm_url"]],
      ["wand/vidu/start-end-to-video", ["images", "prompt", "is_rec", "duration", "resolution", "movement_amplitude", "audio", "bgm", "seed", "payload", "watermark", "wm_url"]],
      ["wand/vidu/reference-to-video", ["subjects", "images", "videos", "prompt", "auto_subjects", "audio", "audio_type", "duration", "aspect_ratio", "resolution", "movement_amplitude", "bgm", "seed", "payload", "watermark", "wm_url"]],
      ["wand/pixverse/text-to-video", ["prompt", "duration", "quality", "aspect_ratio", "camera_movement", "seed", "generate_audio_switch", "generate_multi_clip_switch"]],
      ["wand/pixverse/image-to-video", ["img_id", "img_ids", "prompt", "duration", "quality", "camera_movement", "seed", "generate_audio_switch", "generate_multi_clip_switch"]],
      ["wand/pixverse/start-end-to-video", ["prompt", "first_frame_img", "last_frame_img", "duration", "quality", "seed", "generate_audio_switch"]],
      ["wand/pixverse/reference-to-video", ["image_references", "prompt", "duration", "quality", "aspect_ratio", "generate_audio_switch", "seed"]],
      ["wand/minimax-video/generation", ["prompt", "prompt_optimizer", "fast_pretreatment", "duration", "resolution", "aigc_watermark", "first_frame_image", "last_frame_image"]],
      ["wand/minimax-video-v2/generation", ["content", "resolution", "duration", "ratio", "aigc_watermark", "extra"]],
      ["wand/vega-videos/tasks", ["content", "resolution", "ratio", "duration", "options"]],
      ["wand/videos/previs", ["contents", "settings"]],
      ["api/3d/submit", ["prompt", "image_base64", "image_url", "multi_view_images", "enable_pbr", "face_count", "generate_type", "polygon_type", "result_format", "enable_geometry"]],
      ["wand/hunyuan-image/world2-panorama", ["prompt", "image_url"]],
      ["wand/hunyuan-video/world2-scene", ["prompt", "image_url"]],
      ["wand/asrproxy/sync_transcribe", ["input_url", "data", "source", "voice_encode_format"]],
      ["wand/asrproxy/async_create", ["input_url", "source", "subtitle_format"]],
      ["wand/minimax-tts/sync_tts", ["text", "voice_setting", "audio_setting", "pronunciation_dict", "timbre_weights", "language_boost", "voice_modify", "subtitle_enable", "subtitle_type", "stream", "output_format", "aigc_watermark"]],
      ["wand/minimax-tts/sync_clone", ["audio_url", "audio_data", "tts_model", "voice_id", "text", "text_validation", "accuracy", "output_format", "file_id"]],
      ["wand/minimax-tts/sync_design", ["prompt", "preview_text", "voice_id", "output_format", "aigc_watermark"]],
      ["wand/dubbing/async_generation", ["input_url", "src_language", "dst_language"]],
      ["wand/minimax-music/generation", ["prompt", "lyrics", "lyrics_optimizer", "is_instrumental", "output_format", "audio_setting", "aigc_watermark"]],
      ["tenlai/asrproxy/create_rec_task", ["input_url", "data"]],
      ["wand/mureka-music/generation", ["lyrics", "prompt", "gender", "n"]],
      ["wand/mureka-music/easy-generation", ["prompt", "styles", "n"]],
      ["wand/mureka-music/instrumental-generation", ["prompt", "n"]],
    ];
    assert.equal(cases.length, APIS.length, "每个接口都要有字段清单");
    for (const [id, want] of cases) {
      assert.deepEqual([...fields(id)].sort(), [...want].sort(), id);
    }
  });

  it("模型白名单（官方接口的 model 取值列表）", () => {
    assert.deepEqual(ep("wand/vidu/text-to-video").models, ["vidu-video-q3-turbo", "vidu-video-q3-pro", "vidu-video-q2"]);
    assert.deepEqual(ep("wand/vidu/reference-to-video").models, ["vidu-video-q4-preview", "vidu-video-q3-turbo", "vidu-video-q3", "vidu-video-q2-pro", "vidu-video-q2"]);
    assert.deepEqual(ep("wand/vidu/image-to-video").models, ["vidu-video-q4-preview", "vidu-video-q3-turbo", "vidu-video-q3-pro", "vidu-video-q2-pro", "vidu-video-q2-turbo"]);
    assert.deepEqual(ep("wand/vidu/start-end-to-video").models, ["vidu-video-q3-turbo", "vidu-video-q3-pro", "vidu-video-q2-pro", "vidu-video-q2-turbo"]);
    assert.ok(!ep("wand/vidu/text-to-video").models.includes("vidu-video-q4-preview"), "q4-preview 只支持图生 / 参考生");
    assert.ok(!apiSupportsModel(ep("wand/vidu/text-to-video"), "vidu-video-q3"));
    assert.deepEqual(ep("wand/si-image/generation").models, ["seedream-image-v5.5", "seedream-image-v5.0-pro", "seedream-image-v5.0-flash"]);
    assert.deepEqual(ep("wand/minimax-image/generation").models, ["minimax-image-h3", "minimax-image-h3-highspeed"]);
    assert.deepEqual(ep("wand/kling-image/image-generation").models, ["kling-image-v4"]);
    assert.deepEqual(ep("wand/kling-image/long-image-generation").models, ["kling-image-v4-long"]);
    assert.deepEqual(ep("wand/kling/omni-video").models, ["kling-video-v4", "kling-video-v4-flash", "kling-video-v3-omni", "kling-video-o1"]);
    // asr 族是单族多文档：Hy / WAND 的同步 + 异步四份全部列出（编号取自文档站语音识别分类页）
    assert.deepEqual(familyOf("hy-asr-3.0-preview")!.doc, [
      "https://cloud.tencent.com/document/product/1823/135791",
      "https://cloud.tencent.com/document/product/1823/135792",
      "https://cloud.tencent.com/document/product/1823/135793",
      "https://cloud.tencent.com/document/product/1823/135794",
    ]);
  });

  it("提示词上限与官方调用指南一致（族内取最大防误伤）", () => {
    const expected: Array<[string, number]> = [
      ["seedream-image-v5.0-pro", 600],
      ["minimax-image-h3", 32000],
      ["kling-image-v3", 2500],
      ["kling-video-v3", 26000],
      ["vidu-video-q3", 5000],
      ["pixverse-video-v6.0", 5000],
      ["minimax-video-h3", 7000],
      ["hy-world2-panorama", 600],
      ["minimax-speech-2.8-hd", 9_999],
      ["mureka-music-v9", 2000],
      ["hy-3d-3.1", 1024],
    ];
    for (const [model, max] of expected) {
      assert.equal(familyOf(model)!.maxPromptChars, max, model);
    }
    for (const model of ["hy-asr-3.0-preview"]) {
      assert.equal(familyOf(model)!.maxPromptChars, undefined, model);
    }
  });
});

describe("请求体校验（适用模型 / 必填 / 互斥）", () => {
  const ok = (id: string, body: Record<string, unknown>) => assert.equal(checkBody(ep(id), body), undefined, JSON.stringify(body));
  const bad = (id: string, body: Record<string, unknown>, re: RegExp) => assert.match(checkBody(ep(id), body) ?? "", re);

  it("必填字段缺失报错，提示 --<flag>", () => {
    bad("wand/si-image/generation", { model: "seedream-image-v5.0-pro" }, /--prompt is required/);
    ok("wand/si-image/generation", { model: "seedream-image-v5.0-pro", prompt: "p" });
    bad("wand/minimax-tts/sync_tts", { model: "minimax-speech-2.8-hd", text: "hi" }, /--voice-setting is required/);
    bad("wand/pixverse/start-end-to-video", { model: "pixverse-video-v6.0", prompt: "p", first_frame_img: "a", duration: 5, quality: "720p" }, /--last-frame-img is required/);
    bad("wand/kling/motion-control", { model: "kling-video-motion-control-v3.0", contents: [{ type: "image", url: "a" }] }, /--settings is required/);
  });

  it("按模型必填：minimax v2.3-fast 必须给首帧", () => {
    bad("wand/minimax-video/generation", { model: "minimax-video-v2.3-fast", prompt: "p" }, /--first-frame-image is required/);
    ok("wand/minimax-video/generation", { model: "minimax-video-v2.3", prompt: "p" });
  });

  it("适用模型：模型不支持的字段本地报错", () => {
    bad("api/3d/submit", { model: "hy-3d-express", prompt: "p", face_count: 10000 }, /--face-count is only supported by hy-3d-3\.0 \/ hy-3d-3\.1/);
    ok("api/3d/submit", { model: "hy-3d-3.1", prompt: "p", face_count: 10000 });
    // transparent 约束：互斥拆图 / 恰好 1 张输入图 / 输出须 png
    bad("wand/si-image/generation", { model: "seedream-image-v5.0-pro", prompt: "p", background: "transparent", layer_decomposition: true, images: ["https://x/a.png"] }, /mutually exclusive/);
    bad("wand/si-image/generation", { model: "seedream-image-v5.0-pro", prompt: "p", background: "transparent" }, /exactly 1 input image/);
    bad("wand/si-image/generation", { model: "seedream-image-v5.0-pro", prompt: "p", background: "transparent", images: ["https://x/a.png", "https://x/b.png"] }, /exactly 1 input image/);
    bad("wand/si-image/generation", { model: "seedream-image-v5.0-pro", prompt: "p", background: "transparent", images: ["https://x/a.png"], output_format: "jpeg" }, /must be png/);
    ok("wand/si-image/generation", { model: "seedream-image-v5.0-pro", prompt: "p", background: "transparent", images: ["https://x/a.png"] });
    ok("wand/si-image/generation", { model: "seedream-image-v5.0-pro", prompt: "p", background: "transparent", images: ["https://x/a.png"], output_format: "png" });
    bad("wand/kling-image/generation", { model: "kling-image-v3", prompt: "p", image_list: ["a"] }, /--image-list is only supported/);
    bad("wand/kling-image/generation", { model: "kling-image-o1", prompt: "p", image: "a" }, /--image is only supported by kling-image-v3/);
    bad("wand/kling-image/generation", { model: "kling-image-o1", prompt: "p", negative_prompt: "x" }, /--negative-prompt is only supported/);
    bad("wand/kling-image/generation", { model: "kling-image-o1", prompt: "p", series_amount: 4 }, /--series-amount is only supported by kling-image-v3-omni/);
    bad("api/3d/submit", { model: "hy-3d-express", prompt: "p", face_count: 5000 }, /--face-count is only supported/);
    bad("api/3d/submit", { model: "hy-3d-3.1", prompt: "p", enable_geometry: true }, /--enable-geometry is only supported by hy-3d-express/);
    bad("wand/pixverse/text-to-video", { model: "pixverse-video-c1", prompt: "p", duration: 5, quality: "720p", generate_multi_clip_switch: true }, /only supported by pixverse-video-v6.0/);
    // v6.0-max 仅文生 / 图生：首尾帧与参考生接口白名单排除；multi_clip 仍仅 v6.0
    assert.ok(ep("wand/pixverse/text-to-video").models.includes("pixverse-video-v6.0-max"));
    assert.ok(ep("wand/pixverse/image-to-video").models.includes("pixverse-video-v6.0-max"));
    assert.ok(!ep("wand/pixverse/start-end-to-video").models.includes("pixverse-video-v6.0-max"));
    assert.ok(!ep("wand/pixverse/reference-to-video").models.includes("pixverse-video-v6.0-max"));
    ok("wand/pixverse/text-to-video", { model: "pixverse-video-v6.0-max", prompt: "p", duration: 15, quality: "1080p", aspect_ratio: "21:9" });
    assert.equal(apiSupportsModel(ep("wand/pixverse/start-end-to-video"), "pixverse-video-v6.0-max"), false);
    assert.equal(apiSupportsModel(ep("wand/pixverse/reference-to-video"), "pixverse-video-v6.0-max"), false);
    assert.equal(apiSupportsModel(ep("wand/pixverse/text-to-video"), "pixverse-video-v6.0-max"), true);
    bad("wand/pixverse/text-to-video", { model: "pixverse-video-v6.0-max", prompt: "p", duration: 5, quality: "720p", generate_multi_clip_switch: true }, /only supported by pixverse-video-v6.0/);
    // MiniMax V2 族模型扩展：h3-highspeed / h3-lite
    assert.deepEqual(ep("wand/minimax-video-v2/generation").models, ["minimax-video-h3", "minimax-video-h3-highspeed", "minimax-video-h3-lite", "minimax-video-h3-max"]);
    ok("wand/minimax-video-v2/generation", { model: "minimax-video-h3-highspeed", content: [{ type: "text", text: "p" }], resolution: "768P", duration: 6, ratio: "16:9" });
    ok("wand/minimax-video-v2/generation", { model: "minimax-video-h3-lite", content: [{ type: "text", text: "p" }], resolution: "768P", duration: 4, ratio: "16:9" });
    // v3-turbo 图生不支持尾帧（2026-11 调用指南；早期 TokenPlan 9-23 曾允许，以新版指南为准）
    bad("wand/kling/image-to-video", { model: "kling-video-v3-turbo", contents: [{ type: "prompt", text: "p" }, { type: "first_frame", url: "u" }, { type: "last_frame", url: "v" }], settings: { resolution: "1080p", duration: 5 } }, /does not support block type last_frame/);
    // h3-max 支持多模态参考（与 h3 同权，调用指南口径）
    ok("wand/minimax-video-v2/generation", { model: "minimax-video-h3-max", content: [{ type: "text", text: "p" }, { type: "image_url", image_url: { url: "u" }, role: "reference_image" }], resolution: "768P", duration: 6, ratio: "16:9" });
    ok("wand/minimax-video-v2/generation", { model: "minimax-video-h3-max", content: [{ type: "text", text: "p" }, { type: "image_url", image_url: { url: "u" }, role: "first_frame" }], resolution: "768P", duration: 6, ratio: "16:9" });
    // subjects[].videos 仅 q2-pro：其他模型本地先拦
    bad("wand/vidu/reference-to-video", { model: "vidu-video-q3", subjects: [{ name: "s", videos: ["u"] }], prompt: "p" }, /q2-pro/);
    ok("wand/vidu/reference-to-video", { model: "vidu-video-q2-pro", subjects: [{ name: "s", videos: ["u"] }], prompt: "p" });
  });

  it("模型级规则：kling-image 组图 / 负向提示词", () => {
    bad("wand/kling-image/generation", { model: "kling-image-o1", prompt: "p", result_type: "series" }, /single only/);
    ok("wand/kling-image/generation", { model: "kling-image-v3-omni", prompt: "p", result_type: "series", series_amount: "auto" });
    bad("wand/kling-image/generation", { model: "kling-image-v3-omni", prompt: "p", series_amount: 12 }, /2~9/);
    bad("wand/kling-image/generation", { model: "kling-image-v3", prompt: "p", negative_prompt: "x", image: "a" }, /text-to-image only|without --image/);
  });

  it("Kling-Image-v4：contents / settings 结构、提示词配额、组图与数量约束", () => {
    const I = "wand/kling-image/image-generation";
    const m = "kling-image-v4";
    const prompt = (text = "p") => ({ type: "prompt", text });
    const ref = (url = "https://x/a.png") => ({ type: "refer_image", url });
    // 最小合法体：settings 可省
    ok(I, { model: m, contents: [prompt()] });
    ok(I, {
      model: m,
      contents: [prompt("以 @dog 为参考"), { ...ref(), id: "dog" }, { type: "element", element_id: "e1", id: "cat" }],
      settings: { result_type: "series", series_amount: "auto", resolution: "8k", aspect_ratio: "auto" },
      options: { watermark_info: { enabled: true } },
    });
    // contents 非空 / 必须含 prompt / prompt 非空
    bad(I, { model: m, contents: [] }, /--contents is required/);
    bad(I, { model: m, contents: [ref()] }, /at least one type=prompt/);
    bad(I, { model: m, contents: [{ type: "prompt", text: "  " }] }, /text must not be empty/);
    // 素材类型 / 必带字段 / text 只能放 prompt 块
    bad(I, { model: m, contents: [prompt(), { type: "video_url", url: "https://x/a.mp4" }] }, /does not support block type video_url/);
    bad(I, { model: m, contents: [prompt(), { type: "refer_image" }] }, /missing the url field/);
    bad(I, { model: m, contents: [prompt(), { type: "element" }] }, /missing the element_id field/);
    bad(I, { model: m, contents: [prompt(), { ...ref(), text: "x" }] }, /own type=prompt block/);
    // id 唯一
    bad(I, { model: m, contents: [prompt(), { ...ref(), id: "a" }, { ...ref(), id: "a" }] }, /Duplicate block id a/);
    // 图片 + 主体合计 ≤10
    ok(I, { model: m, contents: [prompt(), ...Array.from({ length: 10 }, () => ref())] });
    bad(I, { model: m, contents: [prompt(), ...Array.from({ length: 10 }, () => ref()), { type: "element", element_id: "e" }] }, /limited to 10/);
    // 提示词配额：英文 50000 / 非英文 21000（混合按比例相加）
    ok(I, { model: m, contents: [prompt("a".repeat(50_000))] });
    bad(I, { model: m, contents: [prompt("a".repeat(50_001))] }, /English chars/);
    ok(I, { model: m, contents: [prompt("中".repeat(21_000))] });
    bad(I, { model: m, contents: [prompt("中".repeat(21_001))] }, /non-English chars/);
    // settings：n 1~9 / series_amount 2~10 或 auto
    bad(I, { model: m, contents: [prompt()], settings: { n: 0 } }, /settings.n must be an integer 1-9/);
    bad(I, { model: m, contents: [prompt()], settings: { n: 10 } }, /settings.n must be an integer 1-9/);
    ok(I, { model: m, contents: [prompt()], settings: { n: 9 } });
    bad(I, { model: m, contents: [prompt()], settings: { result_type: "series", series_amount: 11 } }, /2-10/);
    bad(I, { model: m, contents: [prompt()], settings: { result_type: "series", series_amount: 1 } }, /2-10/);
  });

  it("Kling-Image-v4-long：skill 必填、参考图类型与数量、提示词配额", () => {
    const L = "wand/kling-image/long-image-generation";
    const m = "kling-image-v4-long";
    const prompt = { type: "prompt", text: "商品详情页" };
    const ref = (type = "refer_image") => ({ type, url: "https://x/a.png" });
    // settings 必填；skill 必填且枚举
    bad(L, { model: m, contents: [prompt] }, /--settings is required/);
    bad(L, { model: m, contents: [prompt], settings: {} }, /requires settings.skill/);
    bad(L, { model: m, contents: [prompt], settings: { skill: "poster" } }, /ecommerce \/ webpage only/);
    // ecommerce：1~3 张 refer_image，禁用风格 / 主体参考
    ok(L, { model: m, contents: [prompt, ref()], settings: { skill: "ecommerce", length: "long", resolution: "2k" } });
    bad(L, { model: m, contents: [prompt], settings: { skill: "ecommerce" } }, /1-3 refer_image/);
    bad(L, { model: m, contents: [prompt, ref(), ref(), ref(), ref()], settings: { skill: "ecommerce" } }, /1-3 refer_image/);
    bad(L, { model: m, contents: [prompt, ref(), ref("style_refer_image")], settings: { skill: "ecommerce" } }, /style_refer_image \/ subject_refer_image are not supported/);
    // webpage：禁用 refer_image，可用风格 / 主体参考
    ok(L, { model: m, contents: [prompt, ref("style_refer_image")], settings: { skill: "webpage" } });
    ok(L, { model: m, contents: [prompt, ref("subject_refer_image")], settings: { skill: "webpage" } });
    bad(L, { model: m, contents: [prompt, ref()], settings: { skill: "webpage" } }, /refer_image is not supported/);
    // 不支持 element
    bad(L, { model: m, contents: [prompt, { type: "element", element_id: "e" }], settings: { skill: "ecommerce" } }, /does not support block type element/);
    // 提示词配额：英文 166000 / 非英文 71000
    ok(L, { model: m, contents: [{ type: "prompt", text: "a".repeat(166_000) }], settings: { skill: "webpage" } });
    bad(L, { model: m, contents: [{ type: "prompt", text: "a".repeat(166_001) }], settings: { skill: "webpage" } }, /English chars/);
    bad(L, { model: m, contents: [{ type: "prompt", text: "中".repeat(71_001) }], settings: { skill: "webpage" } }, /non-English chars/);
  });

  it("互斥 / 二选一", () => {
    bad("wand/hunyuan-video/generation", { model: "hy-video-v1.5" }, /requires --prompt/);
    bad("wand/hunyuan-video/generation", { model: "hy-video-v1.5", image: "a", image_url: "b" }, /only one of/);
    bad("wand/hunyuan-video/generation", { model: "hy-video-v1.5", image_url: "https://x/a.jpg", aspect_ratio: "16:9" }, /text-to-video/);
    bad("api/3d/submit", { model: "hy-3d-3.1", prompt: "p", image_url: "https://x/a.jpg" }, /mutually exclusive/);
    ok("api/3d/submit", { model: "hy-3d-3.1", prompt: "p", image_url: "https://x/a.jpg", generate_type: "Sketch" });
    bad("wand/hunyuan-video/world2-scene", { model: "hy-world2-scene", prompt: "p", image_url: "https://x/a.jpg" }, /only one of/);
    bad("wand/minimax-tts/sync_clone", { model: "minimax-voice-clone" }, /--audio-url \/ --audio-data \/ --file-id/);
    bad("wand/minimax-tts/sync_clone", { model: "minimax-voice-clone", audio_url: "https://x/a.wav", audio_data: "AAA" }, /only one of/);
    bad("wand/minimax-tts/sync_clone", { model: "minimax-voice-clone", audio_data: "AAA", file_id: 1 }, /only one of/);
    ok("wand/minimax-tts/sync_clone", { model: "minimax-voice-clone", audio_data: "AAA" });
    bad("wand/asrproxy/sync_transcribe", { model: "wand-asr-v1" }, /--input-url \/ --data/);
    ok("wand/asrproxy/sync_transcribe", { model: "wand-asr-v1", input_url: "u", data: "d" });
    // ASR 同传：调用指南「与 input_url 同时传以 data 为准」——只发 data，并提示已忽略 input_url
    const asrBody: Record<string, unknown> = { model: "wand-asr-v1", input_url: "u", data: "d" };
    const asrApi = ep("wand/asrproxy/sync_transcribe");
    assert.match(asrApi.bodyNotice!(asrBody) ?? "", /--data 为准|--data wins/);
    asrApi.normalizeBody!(asrBody);
    assert.deepEqual(asrBody, { model: "wand-asr-v1", data: "d" });
    assert.equal(asrApi.bodyNotice!({ model: "wand-asr-v1", input_url: "u" }), undefined);
    bad("wand/minimax-music/generation", { model: "minimax-music-v3.0" }, /vocal songs require --lyrics/);
  });

  it("MiniMax 音乐三种模式：纯音乐须 prompt；自动写词须 prompt；人声歌曲须 lyrics", () => {
    const E = "wand/minimax-music/generation";
    const m = { model: "minimax-music-v3.0" };
    ok(E, { ...m, prompt: "钢琴", is_instrumental: true });
    bad(E, { ...m, lyrics: "x", is_instrumental: true }, /requires --prompt/);
    ok(E, { ...m, prompt: "夏日情歌", lyrics_optimizer: true });
    bad(E, { ...m, lyrics_optimizer: true }, /--prompt is required/);
    ok(E, { ...m, lyrics: "[Verse] a" });
    bad(E, { ...m, prompt: "只有描述" }, /vocal songs require --lyrics/);
  });

  it("MiniMax H3 / WAND 生视频 ratio：枚举；H3 文生必填且不可 adaptive，图生 / 参考可省", () => {
    const H = "wand/minimax-video-v2/generation";
    const base = { model: "minimax-video-h3", resolution: "768P", duration: 6 };
    const text = [{ type: "text", text: "猫" }];
    bad(H, { ...base, content: text }, /requires --ratio/);
    bad(H, { ...base, content: text, ratio: "adaptive" }, /requires --ratio/);
    ok(H, { ...base, content: text, ratio: "16:9" });
    ok(H, { ...base, content: [...text, { type: "image_url", image_url: { url: "https://x/a.jpg" }, role: "first_frame" }] });
    assert.throws(() => parseParamValue(param("wand/vega-videos/tasks", "ratio"), "5:4"), /must be one of/);
    assert.throws(() => parseParamValue(param(H, "ratio"), "5:4"), /must be one of/);
  });

  it("hy-image-v3.5：is_generate 仅 role=tool 消息可传（其它角色传了报错）", () => {
    const H = "wand/hunyuan-image/v35-generation";
    const base = { messages: [{ role: "user", content: [{ type: "text", text: "一只猫" }] }] };
    ok(H, { ...base, messages: [...base.messages, { role: "tool", tool_call_id: "c1", content: [{ type: "image_url", image_url: { url: "https://x/a.png" }, is_generate: true }] }] });
    bad(H, { ...base, messages: [...base.messages, { role: "assistant", content: [{ type: "image_url", image_url: { url: "https://x/a.png" }, is_generate: true }] }] }, /role=tool/);
    bad(H, { ...base, messages: [{ role: "user", content: [{ type: "text", text: "猫" }, { type: "image_url", image_url: { url: "https://x/a.png" }, is_generate: false }] }] }, /is_generate/);
  });

  it("content 内 text 块长度：H3 拦 7000（调用指南更新）；WAND 拦 8192，7000~8192 放行", () => {
    const H = "wand/minimax-video-v2/generation";
    const hb = { model: "minimax-video-h3", resolution: "768P", duration: 6, ratio: "16:9" };
    const long = "a".repeat(7001);
    bad(H, { ...hb, content: [{ type: "text", text: long }] }, /content\[\]\.text is 7001 characters/);
    ok(H, { ...hb, content: [{ type: "text", text: "a".repeat(7000) }, { type: "image_url", image_url: { url: "https://x/a.jpg" }, role: "first_frame" }] });
    const W = "wand/vega-videos/tasks";
    const wb = { model: "wand-vega-video-1.0-lite" };
    ok(W, { ...wb, content: [{ type: "text", text: "a".repeat(7500) }] });
    bad(W, { ...wb, content: [{ type: "text", text: "a".repeat(8193) }] }, /content\[\]\.text is 8193 characters/);
    // 素材块不带 text：不受长度校验影响
    ok(W, { ...wb, content: [{ type: "text", text: "猫" }, { type: "image_url", image_url: { url: "https://x/a.jpg" }, role: "reference_image" }] });
  });

  it("content 结构：H3 须且仅 1 个非空 text、不可仅音频；WAND 至少 1 个非空 text、素材块 role 与 type 匹配；素材 url 非空", () => {
    const H = "wand/minimax-video-v2/generation";
    const hb = { model: "minimax-video-h3", resolution: "768P", duration: 6, ratio: "16:9" };
    const img = (role: string) => ({ type: "image_url", image_url: { url: "https://x/a.jpg" }, role });
    bad(H, { ...hb, content: [img("first_frame")] }, /exactly one type=text element \(got 0\)/);
    bad(H, { ...hb, content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }, /exactly one type=text element \(got 2\)/);
    bad(H, { ...hb, content: [{ type: "text", text: "  " }] }, /non-empty text/);
    bad(H, { ...hb, content: [{ type: "text", text: "猫" }, { type: "image_url", image_url: { url: "" }, role: "first_frame" }] }, /non-empty image_url\.url/);
    bad(H, { ...hb, content: [{ type: "text", text: "猫" }, { type: "audio_url", audio_url: { url: "https://x/a.mp3" }, role: "reference_audio" }] }, /reference audio alone/);
    ok(H, { ...hb, content: [{ type: "text", text: "猫" }, img("reference_image"), { type: "audio_url", audio_url: { url: "https://x/a.mp3" }, role: "reference_audio" }] });
    const W = "wand/vega-videos/tasks";
    const wb = { model: "wand-vega-video-1.0-lite" };
    bad(W, { ...wb, content: [img("reference_image")] }, /at least one type=text element/);
    bad(W, { ...wb, content: [{ type: "text", text: "" }] }, /non-empty text/);
    bad(W, { ...wb, content: [{ type: "text", text: "猫" }, { type: "image_url", image_url: { url: "https://x/a.jpg" } }] }, /type=image_url elements in --content must set role \(one of: first_frame \/ last_frame \/ reference_image\)/);
    bad(W, { ...wb, content: [{ type: "text", text: "猫" }, { type: "video_url", video_url: { url: "https://x/v.mp4" }, role: "reference_image" }] }, /type=video_url .* reference_video/);
    ok(W, { ...wb, content: [{ type: "text", text: "a" }, { type: "text", text: "b" }, img("first_frame"), { type: "video_url", video_url: { url: "https://x/v.mp4" }, role: "reference_video" }] });
  });

  it("WAND vega-videos Pro 系列 / 1.5 Flash：5 个模型入表，1.0-lite 保持原有校验", () => {
    const W = "wand/vega-videos/tasks";
    assert.deepEqual(ep(W).models, [
      "wand-vega-video-1.0-lite",
      "wand-vega-video-1.0-pro",
      "wand-vega-video-1.5-pro",
      "wand-vega-video-1.0-pro-fast",
      "wand-vega-video-1.0-pro-mini",
      "wand-vega-video-1.5-flash",
    ]);
    const lite = { model: "wand-vega-video-1.0-lite" };
    // 1.0-lite 原样：至少 1 个 text 块、text 上限 8192、768P 起（480P / 720P 不在可选范围）
    bad(W, { ...lite, content: [{ type: "image_url", image_url: { url: "https://x/a.jpg" }, role: "reference_image" }] }, /at least one type=text element/);
    bad(W, { ...lite, content: [{ type: "text", text: "a".repeat(8193) }] }, /content\[\]\.text is 8193 characters/);
    bad(W, { ...lite, content: [{ type: "text", text: "猫" }], resolution: "480P" }, /--resolution must be one of: 768P, 1080P, 2K, 4K/);
    ok(W, { ...lite, content: [{ type: "text", text: "猫" }], resolution: "768P" });
    // 新模型解析与 lite 同构
    const r = familyOf("wand-vega-video-1.5-pro")!.parse({ status: "succeeded", content: { video_url: "https://w.mp4", last_frame_url: "https://w-last.png" } });
    assert.deepEqual([r.state, r.urls, r.extraUrls], ["succeeded", ["https://w.mp4"], ["https://w-last.png"]]);
  });

  it("WAND vega-videos Pro 系列 / 1.5 Flash：text 非必需、时长与分辨率按模型、提示词拼接上限 204800", () => {
    const W = "wand/vega-videos/tasks";
    const P = "wand-vega-video-1.0-pro";
    const P15 = "wand-vega-video-1.5-pro";
    const F15 = "wand-vega-video-1.5-flash";
    const text = [{ type: "text", text: "猫" }];
    const img = (role: string) => ({ type: "image_url", image_url: { url: "https://x/a.jpg" }, role });
    const aud = { type: "audio_url", audio_url: { url: "https://x/a.mp3" }, role: "reference_audio" };
    // text 非必需：仅参考素材也可发起
    ok(W, { model: P, content: [img("reference_image")] });
    // 1.0 系不可仅参考音频；1.5 系不拦
    bad(W, { model: P, content: [aud] }, /cannot take only reference audio/);
    bad(W, { model: "wand-vega-video-1.0-pro-fast", content: [aud] }, /cannot take only reference audio/);
    bad(W, { model: "wand-vega-video-1.0-pro-mini", content: [aud] }, /cannot take only reference audio/);
    ok(W, { model: P, content: [img("reference_image"), aud] });
    ok(W, { model: F15, content: [aud] });
    // 时长：1.0 系 4~15；1.5 系 4~30；-1 由模型决定
    ok(W, { model: P, content: text, duration: 15 });
    ok(W, { model: P, content: text, duration: 4 });
    ok(W, { model: P, content: text, duration: -1 });
    bad(W, { model: P, content: text, duration: 16 }, /wand-vega-video-1\.0-pro duration must be an integer from 4 to 15, or -1/);
    bad(W, { model: P, content: text, duration: 3 }, /duration must be an integer from 4 to 15/);
    ok(W, { model: P15, content: text, duration: 30 });
    ok(W, { model: F15, content: text, duration: -1 });
    bad(W, { model: P15, content: text, duration: 31 }, /duration must be an integer from 4 to 30/);
    bad(W, { model: F15, content: text, duration: 3 }, /duration must be an integer from 4 to 30/);
    bad(W, { model: P, content: text, duration: 5.5 }, /duration must be an integer from 4 to 15/);
    // 分辨率：Pro 系列 / 1.5 Flash 支持 480P~4K，不支持 768P
    ok(W, { model: P, content: text, resolution: "480P" });
    ok(W, { model: F15, content: text, resolution: "720P" });
    bad(W, { model: P, content: text, resolution: "768P" }, /wand-vega-video-1\.0-pro resolution must be one of 480P \/ 720P \/ 1080P \/ 2K \/ 4K/);
    // 多个 text 拼接后上限 204800
    const part = (ch: string, n: number) => ({ type: "text", text: ch.repeat(n) });
    ok(W, { model: P, content: [part("a", 100_000), part("b", 100_000), part("c", 4800)] });
    bad(W, { model: P, content: [part("a", 100_000), part("b", 100_000), part("c", 4801)] }, /concatenated text in content is 204801 characters, over the 204800-character limit/);
    // content 须非空（空数组按未传报必填）；非数组 / 未知 type 拒绝
    bad(W, { model: P, content: [] }, /--content is required/);
    bad(W, { model: P, content: "text" }, /non-empty array/);
    bad(W, { model: P, content: [{ type: "blender_url", url: "u" }] }, /unsupported element type blender_url/);
  });

  it("WAND vega-videos Pro 系列：首尾帧与参考素材互斥、不能仅传尾帧、素材 role 校验", () => {
    const W = "wand/vega-videos/tasks";
    const P = "wand-vega-video-1.0-pro";
    const img = (role: string) => ({ type: "image_url", image_url: { url: "https://x/a.jpg" }, role });
    const vid = { type: "video_url", video_url: { url: "https://x/v.mp4" }, role: "reference_video" };
    ok(W, { model: P, content: [img("first_frame"), img("last_frame")] });
    bad(W, { model: P, content: [img("last_frame")] }, /last_frame alone is not supported/);
    bad(W, { model: P, content: [img("first_frame"), img("reference_image")] }, /cannot be mixed with reference materials/);
    ok(W, { model: P, content: [img("reference_image"), vid, { type: "audio_url", audio_url: { url: "https://x/a.mp3" }, role: "reference_audio" }] });
    bad(W, { model: P, content: [{ type: "text", text: "猫" }, { type: "image_url", image_url: { url: "https://x/a.jpg" } }] }, /type=image_url elements in --content must set role \(one of: first_frame \/ last_frame \/ reference_image\)/);
    bad(W, { model: P, content: [{ type: "text", text: "猫" }, { type: "video_url", video_url: { url: "https://x/v.mp4" }, role: "reference_image" }] }, /type=video_url .* reference_video/);
    bad(W, { model: P, content: [{ type: "text", text: " " }] }, /non-empty text/);
    bad(W, { model: P, content: [{ type: "image_url", image_url: { url: "" }, role: "reference_image" }] }, /non-empty image_url\.url/);
  });

  it("WAND vega-videos 1.5 Pro：样片 / 正片（options.draft / type=draft_task）", () => {
    const W = "wand/vega-videos/tasks";
    const P15 = "wand-vega-video-1.5-pro";
    const P10 = "wand-vega-video-1.0-pro";
    const text = [{ type: "text", text: "猫" }];
    ok(W, { model: P15, content: text, resolution: "480P", options: { draft: true } });
    bad(W, { model: P15, content: text, options: { draft: true } }, /requires an explicit resolution=480P/);
    bad(W, { model: P15, content: text, resolution: "1080P", options: { draft: true } }, /requires an explicit resolution=480P/);
    bad(W, { model: P10, content: text, resolution: "480P", options: { draft: true } }, /--options\.draft does not apply to the current model/);
    bad(W, { model: "wand-vega-video-1.5-flash", content: text, resolution: "480P", options: { draft: true } }, /--options\.draft does not apply to the current model/);
    // 正片：只传 draft_task 元素，resolution 须显式 1080P / 4K
    const fin = (id: string) => [{ type: "draft_task", draft_task: { id } }];
    ok(W, { model: P15, content: fin("d-1"), resolution: "1080P" });
    ok(W, { model: P15, content: fin("d-1"), resolution: "4K" });
    bad(W, { model: P15, content: fin("d-1") }, /requires an explicit resolution=1080P or 4K/);
    bad(W, { model: P15, content: fin("d-1"), resolution: "720P" }, /requires an explicit resolution=1080P or 4K/);
    bad(W, { model: P15, content: fin("  "), resolution: "1080P" }, /non-empty draft_task\.id/);
    bad(W, { model: P15, content: [...fin("d-1"), ...text], resolution: "1080P" }, /must be the only element/);
    bad(W, { model: P15, content: fin("d-1"), resolution: "1080P", duration: 10 }, /cannot be combined with duration/);
    bad(W, { model: P15, content: fin("d-1"), resolution: "1080P", ratio: "16:9" }, /cannot be combined with ratio/);
    bad(W, { model: P15, content: fin("d-1"), resolution: "1080P", options: { omni_reference_task_type: "extend" } }, /cannot be combined with options\.omni_reference_task_type/);
    bad(W, { model: P15, content: fin("d-1"), resolution: "1080P", options: { draft: true } }, /cannot be combined with options\.draft/);
    bad(W, { model: P10, content: fin("d-1"), resolution: "1080P" }, /draft_task \(final video\) is only supported by wand-vega-video-1\.5-pro/);
  });

  it("WAND vega-videos 1.5 Pro / 1.5 Flash：全能参考 omni_reference_task_type", () => {
    const W = "wand/vega-videos/tasks";
    const P15 = "wand-vega-video-1.5-pro";
    const F15 = "wand-vega-video-1.5-flash";
    const P10 = "wand-vega-video-1.0-pro";
    const vid = { type: "video_url", video_url: { url: "https://x/v.mp4" }, role: "reference_video" };
    const t = (text: string) => [{ type: "text", text }];
    ok(W, { model: F15, content: [...t("改背景"), vid], ratio: "adaptive", duration: -1, options: { omni_reference_task_type: "edit" } });
    ok(W, { model: P15, content: [...t("延长"), vid], ratio: "adaptive", duration: 10, options: { omni_reference_task_type: "extend" } });
    ok(W, { model: P15, content: [...t("参考")], options: { omni_reference_task_type: "auto" } });
    ok(W, { model: F15, content: [...t("参考")], options: { omni_reference_task_type: "reference" } });
    // edit：须 reference_video、ratio 为 adaptive 或不传、duration 显式 -1
    bad(W, { model: F15, content: t("改"), options: { omni_reference_task_type: "edit" } }, /edit requires at least one role=reference_video/);
    bad(W, { model: F15, content: [...t("改"), vid], ratio: "16:9", duration: -1, options: { omni_reference_task_type: "edit" } }, /edit requires ratio to be adaptive or omitted/);
    bad(W, { model: F15, content: [...t("改"), vid], options: { omni_reference_task_type: "edit" } }, /edit requires duration to be explicitly -1/);
    ok(W, { model: F15, content: [...t("改"), vid], duration: -1, options: { omni_reference_task_type: "edit" } });
    // extend：须 reference_video、ratio 为 adaptive 或不传
    bad(W, { model: P15, content: t("延"), options: { omni_reference_task_type: "extend" } }, /extend requires at least one role=reference_video/);
    bad(W, { model: P15, content: [...t("延"), vid], ratio: "16:9", options: { omni_reference_task_type: "extend" } }, /extend requires ratio to be adaptive or omitted/);
    // 1.0 系列不支持；枚举校验
    bad(W, { model: P10, content: t("参考"), options: { omni_reference_task_type: "reference" } }, /--options\.omni_reference_task_type does not apply to the current model/);
    bad(W, { model: P15, content: t("参考"), options: { omni_reference_task_type: "foo" } }, /options\.omni_reference_task_type must be one of: auto, reference, edit, extend/);
  });

  it("WAND vega-videos Pro 系列：options 扩展字段（asset_group_id / audio_mode / output_format）与模型限定", () => {
    const W = "wand/vega-videos/tasks";
    const P = "wand-vega-video-1.0-pro";
    const text = [{ type: "text", text: "猫" }];
    ok(W, { model: P, content: text, options: { audio_mode: "disable", output_format: "mov", asset_group_id: "g-1", return_last_frame: true } });
    ok(W, { model: P, content: text, options: { audio_mode: "auto", output_format: "mp4" } });
    bad(W, { model: P, content: text, options: { output_format: "MP4" } }, /options\.output_format must be one of: mp4, mov/);
    bad(W, { model: P, content: text, options: { audio_mode: "off" } }, /options\.audio_mode must be one of: auto, enable, disable/);
    bad(W, { model: P, content: text, options: { asset_group_id: "x".repeat(65) } }, /options\.asset_group_id must be at most 64 bytes \(got 65 bytes\)/);
    ok(W, { model: P, content: text, options: { asset_group_id: "x".repeat(64) } });
    bad(W, { model: "wand-vega-video-1.5-pro", content: text, options: { draft: "yes" } }, /options\.draft must be true or false/);
    // 1.0-lite 不支持新扩展字段
    const lite = { model: "wand-vega-video-1.0-lite", content: text };
    bad(W, { ...lite, options: { output_format: "mp4" } }, /--options\.output_format does not apply to the current model/);
    bad(W, { ...lite, options: { asset_group_id: "g" } }, /--options\.asset_group_id does not apply to the current model/);
    ok(W, { ...lite, options: { return_last_frame: true } });
  });

  it("MiniMax H3：图生（首尾帧）与参考生 role 互斥；extra.prompt_expansion_mode 非 h3-max 放行（服务端忽略）", () => {    const H = "wand/minimax-video-v2/generation";
    const base = { model: "minimax-video-h3", resolution: "768P", duration: 6, ratio: "16:9" };
    const text = { type: "text", text: "猫" };
    ok(H, { ...base, content: [text, { type: "image_url", image_url: { url: "https://x/a.jpg" }, role: "first_frame" }, { type: "image_url", image_url: { url: "https://x/b.jpg" }, role: "last_frame" }] });
    ok(H, { ...base, content: [text, { type: "image_url", image_url: { url: "https://x/a.jpg" }, role: "reference_image" }, { type: "video_url", video_url: { url: "https://x/v.mp4" }, role: "reference_video" }] });
    bad(H, { ...base, content: [text, { type: "image_url", image_url: { url: "https://x/a.jpg" }, role: "first_frame" }, { type: "image_url", image_url: { url: "https://x/b.jpg" }, role: "reference_image" }] }, /mutually exclusive/);
    ok(H, { ...base, content: [text], extra: { prompt_expansion_mode: "quality" } });
    ok(H, { ...base, model: "minimax-video-h3-max", content: [text], extra: { prompt_expansion_mode: "quality" } });
  });

  it("HiDream 生图：文生 / 编辑两接口各归各模型，edits 参考图 1~6 张、支持本地文件（dataUrl），size 7 档 + auto", () => {
    const G = "wand/hidream-image/images/generations";
    const E = "wand/hidream-image/images/edits";
    assert.deepEqual(ep(G).models, ["hidream-image-o1-1.5"]);
    assert.deepEqual(ep(E).models, ["hidream-image-o1-1.5-edit"]);
    assert.deepEqual(param(G, "size").choices, ["2048x2048", "2304x1728", "1728x2304", "2560x1440", "1440x2560", "2496x1664", "1664x2496", "auto"]);
    ok(G, { model: "hidream-image-o1-1.5", prompt: "p", size: "2560x1440" });
    // edits：images 必填且 1~6 张
    bad(E, { model: "hidream-image-o1-1.5-edit", prompt: "p" }, /--images is required/);
    ok(E, { model: "hidream-image-o1-1.5-edit", prompt: "p", images: ["https://x/a.png", "https://x/b.jpg"] });
    bad(E, { model: "hidream-image-o1-1.5-edit", prompt: "p", images: Array.from({ length: 7 }, (_, i) => `https://x/${i}.png`) }, /1-6 reference images \(got 7\)/);
    // edits 的参考图支持本地文件（实测 data URL 内联，2026-11-10 确认；文档声明滞后）
    assert.equal(single(E, "images").encoding, "dataUrl");
    // 合计校验：全部参考图 Base64 ≤100MB（⟺ 原始 ≤75MB）
    const big = `data:image/png;base64,${"A".repeat(50_000_001)}`;
    bad(E, { model: "hidream-image-o1-1.5-edit", prompt: "p", images: [big, big] }, /100MB/);
    ok(E, { model: "hidream-image-o1-1.5-edit", prompt: "p", images: [big] });
  });

  it("音视频本地文件限制：音色复刻 mp3/m4a/wav ≤20MB；配音 mp4/mov/m4v ≤75MB", () => {
    const clone = single("wand/minimax-tts/sync_clone", "audio_data");
    assert.deepEqual([clone.formats, clone.maxBytes], [["mp3", "m4a", "wav"], 20_000_000]);
    const dub = single("wand/dubbing/async_generation", "input_url");
    assert.deepEqual([dub.formats, dub.maxBytes], [["mp4", "mov", "m4v"], 75_000_000]);
  });

  it("与官方文档对齐的模型限定：Seedream flash / Kling 生图 auto·4k / O1 时长 / HY-3D 3.1 LowPoly / Kling 动作控制 audio", () => {
    ok("wand/si-image/generation", { model: "seedream-image-v5.0-flash", prompt: "p", layer_decomposition: true });
    ok("wand/si-image/generation", { model: "seedream-image-v5.0-flash", prompt: "p", background: "transparent", images: ["https://x/a.png"] });
    const K = "wand/kling-image/generation";
    ok(K, { model: "kling-image-o1", prompt: "p", image_list: [{ image: "https://x/a.png" }], aspect_ratio: "auto" });
    bad(K, { model: "kling-image-o1", prompt: "p", aspect_ratio: "auto" }, /aspect_ratio=auto/);
    bad(K, { model: "kling-image-v3", prompt: "p", aspect_ratio: "auto" }, /aspect_ratio=auto/);
    ok(K, { model: "kling-image-v3-omni", prompt: "p", resolution: "4k" });
    bad(K, { model: "kling-image-o1", prompt: "p", resolution: "4k" }, /4k/);
    const O = "wand/kling/omni-video";
    const first = { type: "first_frame", url: "https://x/a.jpg" };
    bad(O, { model: "kling-video-o1", contents: [{ type: "prompt", text: "p" }, first], settings: { duration: 8 } }, /5 or 10/);
    ok(O, { model: "kling-video-o1", contents: [{ type: "prompt", text: "p" }, first, { type: "refer_image", url: "https://x/b.jpg" }], settings: { duration: 8 } });
    bad("api/3d/submit", { model: "hy-3d-3.1", prompt: "p", generate_type: "LowPoly" }, /LowPoly/);
    ok("api/3d/submit", { model: "hy-3d-3.0", prompt: "p", generate_type: "LowPoly", polygon_type: "quadrilateral" });
    bad("api/3d/submit", { model: "hy-3d-3.1", prompt: "p", polygon_type: "triangle" }, /only supported by hy-3d-3.0/);
    bad("api/3d/submit", { model: "hy-3d-express", prompt: "p".repeat(1025) }, /1024/);
  });

  it("Vidu 参考生：subjects 与 images/videos 二选一；videos 仅 q2-pro", () => {
    bad("wand/vidu/reference-to-video", { model: "vidu-video-q2", prompt: "p" }, /exactly one/);
    bad("wand/vidu/reference-to-video", { model: "vidu-video-q2", prompt: "p", subjects: [{ name: "g" }], images: ["a"] }, /exactly one/);
    ok("wand/vidu/reference-to-video", { model: "vidu-video-q2", prompt: "p", subjects: [{ name: "g", images: ["a"] }] });
    ok("wand/vidu/reference-to-video", { model: "vidu-video-q2", prompt: "p", images: ["a"] });
    bad("wand/vidu/reference-to-video", { model: "vidu-video-q2", prompt: "p", videos: ["https://x/v.mp4"] }, /--videos is only supported by vidu-video-q2-pro/);
  });

  it("Mureka：三接口三能力——歌词成曲 lyrics 必填 / 提示词成曲 styles 仅 easy / 纯音乐；长度上限分接口（lyrics 5000、风格提示词 1024、easy prompt 2000）、n 共享 [1,3]", () => {
    const m = { model: "mureka-music-v9" };
    const G = "wand/mureka-music/generation";
    bad(G, { ...m, prompt: "lo-fi", n: 1 }, /--lyrics is required/);
    ok(G, { ...m, lyrics: "[Verse] a", prompt: "pop", gender: "female", n: 1 });
    bad(G, { ...m, lyrics: "a".repeat(5001) }, /5000/);
    bad(G, { ...m, lyrics: "a", prompt: "p".repeat(1025) }, /1024/);
    bad(G, { ...m, lyrics: "a", n: 4 }, /\[1, 3\]/);

    const E = "wand/mureka-music/easy-generation";
    ok(E, { ...m, prompt: "a bright summer love song", styles: ["pop", "rock"], n: 1 });
    bad(E, { ...m, styles: ["pop"] }, /--prompt is required/);
    // easy prompt 上限 2000 由族级 maxPromptChars 兜住
    ok(E, { ...m, prompt: "p".repeat(2000) });
    bad(E, { ...m, prompt: "p".repeat(2001) }, /2000/);
    // n 校验在族级 validateBody，三接口共享
    bad(E, { ...m, prompt: "p", n: 0 }, /\[1, 3\]/);

    const I = "wand/mureka-music/instrumental-generation";
    ok(I, { ...m, prompt: "lo-fi, warm piano", n: 1 });
    bad(I, { ...m, n: 1 }, /--prompt is required/);
    bad(I, { ...m, prompt: "p".repeat(1025) }, /1024/);
    // 接口级 maxPromptChars 覆盖族级 2000（checkBody 取接口值；Web 前端「最多 N 字」提示同源）
    assert.equal(ep(G).maxPromptChars, 1024, G);
    assert.equal(ep(E).maxPromptChars, 2000, E);
    assert.equal(ep(I).maxPromptChars, 1024, I);
  });

  it("Kling：omni 无首帧需 settings.aspect_ratio；o1 无参考图仅 5/10 秒；motion 须有 image 与 video 块", () => {
    bad("wand/kling/omni-video", { model: "kling-video-v3-omni", contents: [{ type: "prompt", text: "p" }] }, /aspect_ratio/);
    ok("wand/kling/omni-video", { model: "kling-video-v3-omni", contents: [{ type: "prompt", text: "p" }], settings: { aspect_ratio: "16:9" } });
    // aspect_ratio 仅在有首帧时可省略（画幅跟随首帧）；base_video / feature_video 场景必传
    const v = "https://x/in.mp4";
    bad("wand/kling/omni-video", { model: "kling-video-v3-omni", contents: [{ type: "prompt", text: "p" }, { type: "base_video", url: v }] }, /aspect_ratio with base_video/);
    bad("wand/kling/omni-video", { model: "kling-video-v3-omni", contents: [{ type: "prompt", text: "p" }, { type: "feature_video", url: v }] }, /aspect_ratio with feature_video/);
    ok("wand/kling/omni-video", { model: "kling-video-v3-omni", contents: [{ type: "prompt", text: "p" }, { type: "base_video", url: v }], settings: { aspect_ratio: "16:9" } });
    ok("wand/kling/omni-video", { model: "kling-video-v3-omni", contents: [{ type: "prompt", text: "p" }, { type: "first_frame", url: "https://x/a.jpg" }] });
    bad("wand/kling/omni-video", { model: "kling-video-o1", contents: [{ type: "prompt", text: "p" }], settings: { aspect_ratio: "16:9", duration: 8 } }, /5 or 10/);
    const settings = { character_orientation: "image" };
    bad("wand/kling/motion-control", { model: "kling-video-motion-control-v3.0", contents: [{ type: "image", url: "a" }], settings }, /type="video"/);
    ok("wand/kling/motion-control", { model: "kling-video-motion-control-v3.0", contents: [{ type: "image", url: "a" }, { type: "video", url: "https://x/m.mp4" }], settings });
  });

  it("Kling 生视频（以调用指南为准）：v4 / 按模型 settings / 素材组合", () => {
    const T2V = "wand/kling/text-to-video";
    const I2V = "wand/kling/image-to-video";
    const O = "wand/kling/omni-video";
    const M = "wand/kling/motion-control";
    const p = { type: "prompt", text: "p" };
    const first = { type: "first_frame", url: "https://x/a.jpg" };
    const last = { type: "last_frame", url: "https://x/b.jpg" };
    const v = "https://x/in.mp4";

    // 文生：v4 系 21:9；4k 仅 v4 / V3 / V3-Omni；时长按模型；audio / multi_shot 按模型；v4-flash 仅 720p / 3~20s
    ok(T2V, { model: "kling-video-v4", prompt: "p", settings: { aspect_ratio: "21:9", duration: 30 } });
    bad(T2V, { model: "kling-video-v3", prompt: "p", settings: { aspect_ratio: "21:9" } }, /21:9 is kling-video-v4 \/ v4-flash only/);
    ok(T2V, { model: "kling-video-v4", prompt: "p", settings: { resolution: "4k" } });
    bad(T2V, { model: "kling-video-v4-flash", prompt: "p", settings: { resolution: "4k" } }, /does not support 4k/);
    bad(T2V, { model: "kling-video-v3-turbo", prompt: "p", settings: { resolution: "4k" } }, /does not support 4k/);
    // dynamic_range 仅 v4：sdr 直接可用；hdr 需 resolution 显式 1080p / 4k
    ok(T2V, { model: "kling-video-v4", prompt: "p", settings: { dynamic_range: "sdr" } });
    ok(T2V, { model: "kling-video-v4", prompt: "p", settings: { dynamic_range: "hdr", resolution: "1080p" } });
    ok(T2V, { model: "kling-video-v4", prompt: "p", settings: { dynamic_range: "hdr", resolution: "4k" } });
    bad(T2V, { model: "kling-video-v4", prompt: "p", settings: { dynamic_range: "hdr", resolution: "720p" } }, /hdr requires resolution/);
    bad(T2V, { model: "kling-video-v4", prompt: "p", settings: { dynamic_range: "hdr" } }, /hdr requires resolution/);
    bad(T2V, { model: "kling-video-v4-flash", prompt: "p", settings: { dynamic_range: "sdr" } }, /settings\.dynamic_range is only supported by kling-video-v4/);
    bad(T2V, { model: "kling-video-v3", prompt: "p", settings: { dynamic_range: "hdr", resolution: "1080p" } }, /settings\.dynamic_range is only supported by kling-video-v4/);
    ok(T2V, { model: "kling-video-v4-flash", prompt: "p", settings: { aspect_ratio: "21:9", duration: 20 } });
    bad(T2V, { model: "kling-video-v4-flash", prompt: "p", settings: { resolution: "1080p" } }, /720p/);
    bad(T2V, { model: "kling-video-v4-flash", prompt: "p", settings: { duration: 21 } }, /3~20/);
    ok(T2V, { model: "kling-video-v3", prompt: "p", settings: { resolution: "4k", duration: 15, multi_shot: false, audio: "native" } });
    bad(T2V, { model: "kling-video-v3", prompt: "p", settings: { duration: 16 } }, /3~15/);
    bad(T2V, { model: "kling-video-v2.6", prompt: "p", settings: { duration: 7 } }, /5 \/ 10/);
    bad(T2V, { model: "kling-video-v4", prompt: "p", settings: { audio: "native" } }, /settings\.audio is only supported by kling-video-v3 \/ kling-video-v2\.6/);
    bad(T2V, { model: "kling-video-v3-turbo", prompt: "p", settings: { multi_shot: true } }, /settings\.multi_shot/);
    bad(T2V, { model: "kling-video-v2.6", prompt: "p", settings: { audio: "native" } }, /1080p/);
    ok(T2V, { model: "kling-video-v2.6", prompt: "p", settings: { audio: "native", resolution: "1080p" } });
    // 提示词：v4 中英加权；V3 ≤3072；其余 ≤2500
    ok(T2V, { model: "kling-video-v4", prompt: "a".repeat(26000) });
    bad(T2V, { model: "kling-video-v4", prompt: "中".repeat(11001) }, /kling-video-v4 length limit: .* ÷ 26000 .* ÷ 11000/);
    bad(T2V, { model: "kling-video-v4", prompt: "a".repeat(13000) + "中".repeat(5600) }, /kling-video-v4 length limit: .* ÷ 26000 .* ÷ 11000/);
    ok(T2V, { model: "kling-video-v3", prompt: "a".repeat(3072) });
    bad(T2V, { model: "kling-video-v3-turbo", prompt: "a".repeat(2501) }, /2500/);

    // 图生：须 prompt + first_frame；素材类型按模型；音色需 audio 非 off；V2.6 / V2.5 首尾帧清晰度
    bad(I2V, { model: "kling-video-v3", contents: [first] }, /at least one type=prompt and one type=first_frame/);
    ok(I2V, { model: "kling-video-v4", contents: [p, first, last] });
    // v4 图生支持中间帧；v4-flash 仅 prompt / first_frame
    ok(I2V, { model: "kling-video-v4", contents: [p, first, { type: "middle_frame", url: "https://x/m.jpg" }, last] });
    ok(I2V, { model: "kling-video-v4-flash", contents: [p, first] });
    // 图生 dynamic_range 同文生：仅 v4，hdr 需 1080p / 4k
    ok(I2V, { model: "kling-video-v4", contents: [p, first], settings: { dynamic_range: "hdr", resolution: "4k" } });
    bad(I2V, { model: "kling-video-v4", contents: [p, first], settings: { dynamic_range: "hdr", resolution: "720p" } }, /hdr requires resolution/);
    bad(I2V, { model: "kling-video-v3", contents: [p, first], settings: { dynamic_range: "sdr" } }, /settings\.dynamic_range is only supported by kling-video-v4/);
    // v4 图生单张 ≤30MB（族级 50MB 不适用）
    bad(I2V, { model: "kling-video-v4", contents: [p, { type: "first_frame", url: "data:image/jpeg;base64," + "A".repeat(40_000_002) }] }, /30MB/);
    ok(I2V, { model: "kling-video-v3", contents: [p, { type: "first_frame", url: "data:image/jpeg;base64," + "A".repeat(40_000_002) }] });
    bad(I2V, { model: "kling-video-v4-flash", contents: [p, first, last] }, /does not support block type last_frame/);
    // v3-turbo 无尾帧（2026-11 调用指南），element 亦不在其白名单
    bad(I2V, { model: "kling-video-v3-turbo", contents: [p, first, last], settings: { resolution: "1080p" } }, /does not support block type last_frame/);
    bad(I2V, { model: "kling-video-v3-turbo", contents: [p, first, { type: "element", element_id: "e" }] }, /does not support block type element/);
    bad(I2V, { model: "kling-video-v4", contents: [p, first, { type: "element", element_id: "e" }] }, /does not support block type element/);
    bad(I2V, { model: "kling-video-v3", contents: [p, first, { ...first }] }, /At most 1 first_frame/);
    const voice = (id: string) => ({ type: "voice", voice_id: "vv", id });
    bad(I2V, { model: "kling-video-v2.6", contents: [p, first, voice("1")], settings: { resolution: "1080p" } }, /cannot be off or omitted/);
    ok(I2V, { model: "kling-video-v2.6", contents: [p, first, voice("1")], settings: { audio: "native", resolution: "1080p" } });
    bad(I2V, { model: "kling-video-v2.6", contents: [p, first, voice("1"), voice("2"), voice("3")], settings: { audio: "native", resolution: "1080p" } }, /At most 2 blocks of type=voice/);
    bad(I2V, { model: "kling-video-v2.6", contents: [p, first, voice("1"), voice("1")], settings: { audio: "native", resolution: "1080p" } }, /Duplicate block id 1/);
    bad(I2V, { model: "kling-video-v2.6", contents: [p, first, { type: "voice", voice_id: "vv" }], settings: { audio: "native", resolution: "1080p" } }, /missing the id field/);
    bad(I2V, { model: "kling-video-v3", contents: [p, first, voice("1")], settings: { audio: "native" } }, /does not support block type voice/);
    bad(I2V, { model: "kling-video-v2.6", contents: [p, first, last], settings: { resolution: "1080p" } }, /720p with first\/last frames/);
    bad(I2V, { model: "kling-video-v2.5-turbo", contents: [p, first, last] }, /1080p with first\/last frames/);
    ok(I2V, { model: "kling-video-v2.5-turbo", contents: [p, first, last], settings: { resolution: "1080p" } });
    bad(I2V, { model: "kling-video-v3", contents: [{ type: "prompt", text: "a".repeat(2501) }, first] }, /2500/);

    // 全能 v4 / v4-flash：21:9 / adaptive；支持 base_video 与 audio（native / original）；数量上限
    ok(O, { model: "kling-video-v4", contents: [p, { type: "feature_video", url: v }], settings: { aspect_ratio: "adaptive", duration: 30 } });
    ok(O, { model: "kling-video-v4", contents: [p, { type: "base_video", url: v }], settings: { audio: "original" } });
    bad(O, { model: "kling-video-v4", contents: [p, first], settings: { audio: "off" } }, /only supports native \/ original/);
    // v4-flash：不支持 middle_frame / last_frame / voice；仅 720p
    ok(O, { model: "kling-video-v4-flash", contents: [p, { type: "base_video", url: v }], settings: { audio: "native", duration: 20 } });
    bad(O, { model: "kling-video-v4-flash", contents: [p, first, last] }, /does not support middle_frame \/ last_frame \/ voice/);
    bad(O, { model: "kling-video-v4-flash", contents: [p, { type: "voice", voice_id: "vv", id: "1" }] }, /does not support middle_frame \/ last_frame \/ voice/);
    bad(O, { model: "kling-video-v4-flash", contents: [p, first], settings: { resolution: "1080p" } }, /720p/);
    // v4 feature_video 支持本地文件（编码为 data URL）
    ok(O, { model: "kling-video-v4", contents: [p, { type: "feature_video", url: "data:video/mp4;base64,AAAA" }] });
    const refs = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "refer_image", url: `https://x/${i}.jpg` }));
    bad(O, { model: "kling-video-v4", contents: [p, ...refs(11)] }, /At most 10 blocks of type=image/);
    // v4 图片单张 ≤30MB：本地文件编码为 data URL 后按 Base64 载荷估算（30MB 文件 → 恰 40_000_000 载荷，放行；40_000_002 → 30MB+1.5B，拦截）
    ok(O, { model: "kling-video-v4", contents: [p, { type: "refer_image", url: "data:image/jpeg;base64,AAAA" }] });
    bad(O, { model: "kling-video-v4", contents: [p, { type: "refer_image", url: "data:image/jpeg;base64," + "A".repeat(40_000_002) }] }, /30MB/);
    const els = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "element", element_id: `e${i}` }));
    bad(O, { model: "kling-video-v4", contents: [p, ...refs(10), ...els(6)] }, /at most 15 materials/);
    bad(O, { model: "kling-video-v3-omni", contents: [p, first], settings: { aspect_ratio: "adaptive" } }, /adaptive is kling-video-v4 \/ v4-flash only/);

    // 全能 V3-Omni / O1：组合限制
    const ar = { aspect_ratio: "16:9" };
    // text 只能放 type=prompt 块（挂在素材块上上游 1201 报 prompt must have non-blank text）
    bad(O, { model: "kling-video-v3-omni", contents: [{ type: "base_video", url: v, text: "白膜" }], settings: ar }, /type=prompt/);
    bad(I2V, { model: "kling-video-v3", contents: [{ type: "first_frame", url: "https://x/a.jpg", text: "cat" }] }, /type=prompt/);
    bad(O, { model: "kling-video-v3-omni", contents: [p, last], settings: ar }, /last_frame requires a first_frame/);
    bad(O, { model: "kling-video-v3-omni", contents: [p, { type: "feature_video", url: v }, { type: "base_video", url: v }], settings: ar }, /At most 1 blocks/);
    bad(O, { model: "kling-video-v3-omni", contents: [p, first, last, { type: "feature_video", url: v }] }, /last_frame is not supported with a feature_video/);
    bad(O, { model: "kling-video-v3-omni", contents: [p, first, { type: "base_video", url: v }] }, /not supported with a base_video/);
    bad(O, { model: "kling-video-v3-omni", contents: [p, { type: "base_video", url: v }], settings: { ...ar, audio: "native" } }, /cannot be native with a base_video/);
    bad(O, { model: "kling-video-v3-omni", contents: [p, { type: "feature_video", url: v }], settings: { ...ar, audio: "original" } }, /must be off for kling-video-v3-omni/);
    bad(O, { model: "kling-video-v3-omni", contents: [p, { type: "feature_video", url: v }, ...refs(5)], settings: ar }, /limited to 4/);
    ok(O, { model: "kling-video-v3-omni", contents: [p, ...refs(7)], settings: ar });
    bad(O, { model: "kling-video-v3-omni", contents: [p, ...refs(8)], settings: ar }, /limited to 7/);
    bad(O, { model: "kling-video-o1", contents: [p, first], settings: { audio: "native" } }, /original \/ off only/);
    bad(O, { model: "kling-video-o1", contents: [p, first], settings: { multi_shot: true } }, /settings\.multi_shot/);
    bad(O, { model: "kling-video-o1", contents: [p, first, last, ...refs(1)] }, /together with first\/last frames/);
    bad(O, { model: "kling-video-o1", contents: [p, first], settings: { duration: 12 } }, /3~10/);
    ok(O, { model: "kling-video-v3-omni", contents: [{ type: "prompt", text: "a".repeat(3072) }, first] });
    bad(O, { model: "kling-video-o1", contents: [{ type: "prompt", text: "a".repeat(2501) }, first] }, /2500/);

    // 动作控制：视频仅 URL；element 仅 v3.0、≤1 个、须 id、朝向只能 video
    const img = { type: "image", url: "https://x/a.jpg" };
    const mv = { type: "video", url: v };
    const el = { type: "element", element_id: "e", id: "e1" };
    // 动作视频支持本地文件（data URL；上游实测受理）
    ok(M, { model: "kling-video-motion-control-v3.0", contents: [img, { type: "video", url: "data:video/mp4;base64,AAAA" }], settings: { character_orientation: "video" } });
    ok(M, { model: "kling-video-motion-control-v3.0", contents: [img, mv, el], settings: { character_orientation: "video" } });
    bad(M, { model: "kling-video-motion-control-v3.0", contents: [img, mv, el], settings: { character_orientation: "image" } }, /must be video when an element/);
    bad(M, { model: "kling-video-motion-control-v3.0", contents: [img, mv, el, { ...el, id: "e2" }], settings: { character_orientation: "video" } }, /At most 1 blocks of type=element/);
    bad(M, { model: "kling-video-motion-control-v3.0", contents: [img, mv, { type: "element", element_id: "e" }], settings: { character_orientation: "video" } }, /missing the id field/);
    bad(M, { model: "kling-video-motion-control-v2.6", contents: [img, mv, el], settings: { character_orientation: "video" } }, /does not support block type element/);
  });

  it("提示词超长按族上限拦截（prompt / text）", () => {
    bad("wand/si-image/generation", { model: "seedream-image-v5.0-pro", prompt: "x".repeat(601) }, /600-character limit/);
    bad("wand/minimax-tts/sync_tts", { model: "minimax-speech-2.8-hd", text: "x".repeat(10000), voice_setting: { voice_id: "v" } }, /9999-character limit/);
    assert.equal(checkBody(ep("wand/minimax-tts/sync_tts"), { model: "minimax-speech-2.8-hd", text: "x".repeat(9999), voice_setting: { voice_id: "v" } }), undefined);
  });

  it("seedream v5.5：模型组扩展与 images / fast / auto 约束", () => {
    const SI = "wand/si-image/generation";
    const imgs = (n: number) => Array.from({ length: n }, (_, i) => `https://x/${i}.png`);
    ok(SI, { model: "seedream-image-v5.5", prompt: "p", layer_decomposition: true, background: "auto" });
    ok(SI, { model: "seedream-image-v5.5", prompt: "p", images: imgs(10) });
    bad(SI, { model: "seedream-image-v5.5", prompt: "p", images: imgs(11) }, /At most 10 reference images/);
    ok(SI, { model: "seedream-image-v5.0-pro", prompt: "p", images: imgs(10) });
    bad(SI, { model: "seedream-image-v5.0-pro", prompt: "p", images: imgs(11) }, /At most 10 reference images/);
    bad(SI, { model: "seedream-image-v5.0-flash", prompt: "p", optimize_prompt_options: { mode: "fast" } }, /fast is not supported/);
    bad(SI, { model: "seedream-image-v5.5", prompt: "p", optimize_prompt_options: { mode: "fast" } }, /fast is not supported/);
    ok(SI, { model: "seedream-image-v5.0-pro", prompt: "p", optimize_prompt_options: { mode: "fast" } });
    bad(SI, { model: "seedream-image-v5.0-pro", prompt: "p", background: "auto" }, /v5\.5 only/);
  });

  it("minimax 生图：size / aspect_ratio / area 互斥与 edits 参考图约束", () => {
    const GEN = "wand/minimax-image/generation";
    const EDITS = "wand/minimax-image/edits";
    ok(GEN, { model: "minimax-image-h3", prompt: "p", size: "2720x1536" });
    ok(GEN, { model: "minimax-image-h3", prompt: "p", size: "auto", aspect_ratio: "16:9", area: "2K" });
    ok(GEN, { model: "minimax-image-h3-highspeed", prompt: "p", aspect_ratio: "9:16" });
    bad(GEN, { model: "minimax-image-h3", prompt: "p", size: "2720x1536", aspect_ratio: "16:9" }, /aspect_ratio \/ area \(--aspect-ratio \/ --image-area\) cannot be set/);
    bad(GEN, { model: "minimax-image-h3", prompt: "p", size: "2720x1536", area: "2K" }, /aspect_ratio \/ area \(--aspect-ratio \/ --image-area\) cannot be set/);
    bad(GEN, { model: "minimax-image-h3", prompt: "p", size: "800x800" }, /Invalid size/);
    bad(GEN, { model: "minimax-image-h3", prompt: "p", size: "2720x100" }, /Invalid size/);
    bad(GEN, { model: "minimax-image-h3", prompt: "p", aspect_ratio: "400:1" }, /Invalid aspect_ratio/);
    bad(GEN, { model: "minimax-image-h3", prompt: "p", aspect_ratio: "5:1" }, /Invalid aspect_ratio/);
    bad(GEN, { model: "minimax-image-h3", prompt: "p", n: 11 }, /integer 1-10/);
    bad(GEN, { model: "minimax-image-h3", prompt: "p", output_compression: 101 }, /integer 0-100/);
    ok(EDITS, { model: "minimax-image-h3", prompt: "p", images: [{ image_url: "https://x/a.jpg" }, { url: "https://x/b.jpg" }] });
    bad(EDITS, { model: "minimax-image-h3", prompt: "p", images: [] }, /1-16/);
    bad(EDITS, { model: "minimax-image-h3", prompt: "p", images: Array.from({ length: 17 }, () => ({ url: "https://x/a.jpg" })) }, /1-16/);
    bad(EDITS, { model: "minimax-image-h3", prompt: "p", images: [{ image_url: "https://x/a.jpg" }, {}] }, /each images element/i);
    bad(EDITS, { model: "minimax-image-h3" }, /--prompt is required/);
  });

  it("WAND 白模视频（vega previs）：contents 结构、text 拼接上限、lite 不支持 blender、settings 约束", () => {
    const ID = "wand/videos/previs";
    const PRO = "wand-vega-previs-1.0-pro";
    const LITE = "wand-vega-previs-1.0-lite";
    // 平台真实模型 ID（/v1/models 口径）；调用指南里的 wand-vega-video-1.0-previs-* 是错的，服务端 400004
    assert.deepEqual(ep(ID).models, ["wand-vega-previs-1.0-pro", "wand-vega-previs-1.0-flash", LITE]);
    const text = (s: string) => ({ type: "text", text: s });
    const img = (url?: string) => (url ? { type: "image_url", url } : { type: "image_url" });
    const blend = (url: string) => ({ type: "blender_url", url });
    // 最小合法体 / 完整多模态
    ok(ID, { model: PRO, contents: [text("p")] });
    ok(ID, { model: PRO, contents: [text("p"), img("https://x/a.png"), blend("https://x/s.blend")], settings: { aspect_ratio: "16:9", previous_task_id: "t1" } });
    // contents 必填（空值由 required 检查先拦）；validateBody 兜底的非空数组检查直接断言
    bad(ID, { model: PRO }, /--contents is required/);
    bad(ID, { model: PRO, contents: [] }, /--contents is required/);
    const family = ep(ID).family;
    assert.match(family.validateBody!({ model: PRO, contents: [] }) ?? "", /contents is required and must be a non-empty array/);
    assert.match(family.validateBody!({ model: PRO, contents: "x" }) ?? "", /contents is required and must be a non-empty array/);
    // 至少 1 个 text 元素
    bad(ID, { model: PRO, contents: [img("https://x/a.png")] }, /at least one type=text element/);
    // 非法 type / type=text 的 text 必填非空
    bad(ID, { model: PRO, contents: [{ type: "video_url", url: "https://x/a.mp4" }] }, /Block type video_url is not supported/);
    bad(ID, { model: PRO, contents: [{ type: "text" }] }, /non-empty text/);
    bad(ID, { model: PRO, contents: [text("   ")] }, /non-empty text/);
    // 素材地址字段名：示例用 url，参数表用 type 同名字段（image_url / blender_url），不做跨字段回退
    ok(ID, { model: PRO, contents: [text("p"), { type: "image_url", image_url: "https://x/a.png" }] });
    ok(ID, { model: PRO, contents: [text("p"), { type: "blender_url", blender_url: "https://x/s.blend" }] });
    bad(ID, { model: PRO, contents: [text("p"), { type: "image_url", blender_url: "https://x/s.blend" }] }, /must provide a url material address/);
    bad(ID, { model: PRO, contents: [text("p"), { type: "blender_url", image_url: "https://x/a.png" }] }, /must provide a url material address/);
    bad(ID, { model: PRO, contents: [text("p"), { type: "image_url", image_url: `https://x/${"a".repeat(2048)}` }] }, /at most 2048 characters/);
    // 别名字段在 checkBody 入口归一到 url：提交体只带 url（显式 url 优先）
    const aliasBody = {
      model: PRO,
      contents: [
        text("p"),
        { type: "image_url", image_url: "https://x/a.png" },
        { type: "blender_url", url: "https://x/b.blend", blender_url: "https://x/s.blend" },
      ],
    };
    assert.equal(checkBody(ep(ID), aliasBody), undefined);
    assert.deepEqual(aliasBody.contents, [text("p"), { type: "image_url", url: "https://x/a.png" }, { type: "blender_url", url: "https://x/b.blend" }]);
    // 素材 url 必填 / ≤2048 字符
    bad(ID, { model: PRO, contents: [text("p"), img()] }, /must provide a url material address/);
    bad(ID, { model: PRO, contents: [text("p"), img(`https://x/${"a".repeat(2048)}`)] }, /at most 2048 characters/);
    // lite 不支持 blender；pro/flash 支持
    bad(ID, { model: LITE, contents: [text("p"), blend("https://x/s.blend")] }, /previs-lite does not support Blender/);
    ok(ID, { model: LITE, contents: [text("p"), img("https://x/a.png")] });
    // text 拼接 ≤100000（多个 text 按数组顺序合计）
    ok(ID, { model: PRO, contents: [text("a".repeat(60000)), text("b".repeat(40000))] });
    bad(ID, { model: PRO, contents: [text("a".repeat(60000)), text("b".repeat(40001))] }, /at most 100000 characters \(got 100001\)/);
    // settings.aspect_ratio：≤16 字符且不含空格或控制字符
    ok(ID, { model: PRO, contents: [text("p")], settings: { aspect_ratio: "16:9" } });
    bad(ID, { model: PRO, contents: [text("p")], settings: { aspect_ratio: "16:9 extra" } }, /aspect_ratio must be at most 16 characters/);
    bad(ID, { model: PRO, contents: [text("p")], settings: { aspect_ratio: "x".repeat(17) } }, /aspect_ratio must be at most 16 characters/);
    // settings.previous_task_id：≤64 字符
    ok(ID, { model: PRO, contents: [text("p")], settings: { previous_task_id: "t".repeat(64) } });
    bad(ID, { model: PRO, contents: [text("p")], settings: { previous_task_id: "t".repeat(65) } }, /previous_task_id must be at most 64/);
    // 查询为 POST /v1/wand/videos/previs/query，body 带 task_id
    assert.deepEqual(family.query!(PRO, "task-1"), { method: "POST", path: "/v1/wand/videos/previs/query", body: { task_id: "task-1" } });
    // 提交响应 task_id 提取
    assert.equal(family.taskIdOf!({ task_id: "task-1", request_id: "r" }), "task-1");
    // 查询响应归一化：video_url 主输出，blender/brief 进 extras；processing 未终态；failed 带原因
    const done = parseResponse(family, { status: "success", video_url: "https://x/v.mp4", blender_url: "https://x/s.blend", brief_url: "https://x/brief.md" });
    assert.equal(done.state, "succeeded");
    assert.deepEqual(done.urls, ["https://x/v.mp4"]);
    assert.deepEqual(done.extraUrls, ["https://x/s.blend", "https://x/brief.md"]);
    assert.equal(parseResponse(family, { status: "processing", video_url: "" }).state, "running");
    const failed = parseResponse(family, { status: "failed", error_message: "boom" });
    assert.equal(failed.state, "failed");
    assert.equal(failed.error, "boom");
  });
});

describe("参数解析（--<flag> 的值）", () => {
  it("对象：类型 / 枚举 / 范围 / 未知字段 / 必填子字段", () => {
    const voiceSetting = param("wand/minimax-tts/sync_tts", "voice_setting");
    assert.deepEqual(parseParamValue(voiceSetting, '{"voice_id":"v1","speed":1.5}'), { voice_id: "v1", speed: 1.5 });
    assert.throws(() => parseParamValue(voiceSetting, '{"voice_id":"v","speed":"fast"}'), /speed must be a number/);
    assert.throws(() => parseParamValue(voiceSetting, '{"voice_id":"v","speed":3}'), /speed must be <= 2/);
    assert.throws(() => parseParamValue(voiceSetting, '{"voice_id":"v","emotion":"loud"}'), /emotion must be one of/);
    assert.throws(() => parseParamValue(voiceSetting, '{"voice_id":"v","unknown":1}'), /unknown field 'unknown'/);
    assert.throws(() => parseParamValue(voiceSetting, '{"speed":1}'), /requires field 'voice_id'/);
    assert.throws(() => parseParamValue(voiceSetting, "[1]"), /must be a JSON object/);
    // Kling 图生的 settings 无 aspect_ratio：传了即未知字段
    assert.throws(() => parseParamValue(param("wand/kling/image-to-video", "settings"), '{"aspect_ratio":"16:9"}'), /unknown field 'aspect_ratio'/);
  });

  it("数组：对象数组逐元素校验；字符串数组可直接给单个值", () => {
    const weights = param("wand/minimax-tts/sync_tts", "timbre_weights");
    assert.deepEqual(parseParamValue(weights, '[{"voice_id":"v1","weight":50}]'), [{ voice_id: "v1", weight: 50 }]);
    assert.throws(() => parseParamValue(weights, '[{"weight":50}]'), /requires field 'voice_id'/);
    assert.throws(() => parseParamValue(weights, '[{"voice_id":"v1","weight":0}]'), /weight must be >= 1/);
    const images = param("wand/si-image/generation", "images");
    assert.deepEqual(parseParamValue(images, '["a.png","https://x/b.jpg"]'), ["a.png", "https://x/b.jpg"]);
    assert.deepEqual(parseParamValue(images, "https://x/b.jpg"), ["https://x/b.jpg"]);
    assert.throws(() => parseParamValue(param("wand/kling/image-to-video", "contents"), "x"), /must be valid JSON/);
  });

  it("单值：choices 拦截 / 布尔必须 true|false / 数字枚举 / 字符串不被转类型", () => {
    const subtitleType = param("wand/minimax-tts/sync_tts", "subtitle_type");
    assert.equal(parseParamValue(subtitleType, "sentence"), "sentence");
    assert.throws(() => parseParamValue(subtitleType, "para"), /must be one of: sentence, word/);
    assert.equal(parseParamValue(param("wand/minimax-tts/sync_tts", "aigc_watermark"), "true"), true);
    assert.throws(() => parseParamValue(param("wand/minimax-tts/sync_tts", "aigc_watermark"), "yes"), /expects true or false/);
    const genPixels = param("wand/hunyuan-image/v35-generation", "generate_max_pixels");
    assert.equal(parseParamValue(genPixels, "4194304"), 4194304);
    // 非档位值不再本地硬拒：文档说明由服务端按最近面积归档
    assert.equal(parseParamValue(genPixels, "999"), 999);
    assert.equal(parseParamValue(param("wand/si-image/generation", "size"), "1024"), "1024");
    // series_amount：数字或 auto
    assert.equal(parseParamValue(param("wand/kling-image/generation", "series_amount"), "4"), 4);
    assert.equal(parseParamValue(param("wand/kling-image/generation", "series_amount"), "auto"), "auto");
  });

  it("help 用法：数组 '[...]'、对象 '{...}'、枚举 <a|b>", () => {
    assert.equal(paramUsage(param("wand/si-image/generation", "images")), `--images '["…","…"]'`);
    assert.equal(paramUsage(param("wand/si-image/generation", "optimize_prompt_options")), `--optimize-prompt-options '{"mode":…}'`);
    assert.equal(paramUsage(param("wand/minimax-video-v2/generation", "content")), `--content '[{"type":…,"text":…,"image_url":{"url":…},"video_url":{"url":…},"audio_url":{"url":…},"role":…}]'`);
    assert.equal(paramUsage(param("wand/si-image/generation", "background")), "--background <transparent|opaque|auto>");
    assert.match(paramHelpText(param("wand/kling-image/generation", "negative_prompt")), /仅 kling-image-v3|kling-image-v3 .*only/);
  });
});

describe("本地文件编码位置（mapMedia）", () => {
  const up = (s: string) => s.toUpperCase();
  it("值本身 / 字符串数组 / 对象（数组）子路径，数组逐项展开", () => {
    assert.equal(mapMedia("a", undefined, up), "A");
    assert.deepEqual(mapMedia(["a", "b"], undefined, up), ["A", "B"]);
    assert.deepEqual(mapMedia([{ type: "prompt", text: "t" }, { type: "first_frame", url: "u" }], ["url"], up), [
      { type: "prompt", text: "t" },
      { type: "first_frame", url: "U" },
    ]);
    assert.deepEqual(mapMedia([{ type: "image_url", image_url: { url: "u" } }], ["image_url.url"], up), [{ type: "image_url", image_url: { url: "U" } }]);
    assert.deepEqual(mapMedia([{ role: "user", content: [{ type: "image_url", image_url: { url: "u" } }, { type: "text", text: "t" }] }], ["content.image_url.url"], up), [
      { role: "user", content: [{ type: "image_url", image_url: { url: "U" } }, { type: "text", text: "t" }] },
    ]);
    assert.deepEqual(mapMedia([{ name: "g", images: ["a", "b"] }], ["images"], up), [{ name: "g", images: ["A", "B"] }]);
  });

  it("可收本地文件的字段都声明了编码规则；只收 URL 的字段标 urlOnly", () => {
    assert.equal(single("wand/si-image/generation", "images").encoding, "dataUrl");
    assert.equal(single("wand/kling-image/generation", "image").encoding, "raw");
    assert.equal(single("wand/hunyuan-video/generation", "image").encoding, "dataUrl");
    assert.equal(single("wand/kling/image-to-video", "contents").encoding, "dataUrl");
    assert.deepEqual(single("wand/kling/image-to-video", "contents").keys, ["url"]);
    // omni 的 contents[].url 同时承载图片与视频：type=auto（按扩展名分派），视频 mp4/mov ≤75MB
    const omniUrl = single("wand/kling/omni-video", "contents");
    assert.equal(omniUrl.type, "auto");
    assert.equal(omniUrl.encoding, "dataUrl");
    assert.deepEqual(omniUrl.formats, ["mp4", "mov"]);
    assert.equal(omniUrl.maxBytes, 75_000_000);
    // vega：content 三规则——image_url / audio_url 可本地（dataUrl；audio 时长须 2~15s）；
    // video_url 仅公网 URL（拒绝内联 base64）
    const vegaContent = param("wand/vega-videos/tasks", "content").media as MediaSpec[];
    assert.ok(Array.isArray(vegaContent), "content.media 应为数组（三规则）");
    assert.deepEqual(
      vegaContent.map((m) => [m.encoding, m.keys, m.type]),
      [["dataUrl", ["image_url.url"], "image"], ["urlOnly", ["video_url.url"], "image"], ["dataUrl", ["audio_url.url"], "media"]],
    );
    assert.equal(vegaContent[2]!.maxBytes, 15_000_000);
    assert.equal(single("wand/asrproxy/async_create", "input_url").encoding, "urlOnly");
    assert.equal(single("wand/asrproxy/sync_transcribe", "data").encoding, "raw");
    // ASR 同步 data ≤75MB（TokenPlan 最终版 9-23；原实现无上限）；异步仅收公网 URL（data 实测不支持）
    assert.equal(single("wand/asrproxy/sync_transcribe", "data").maxBytes, 75_000_000);
    // panorama 参考图改名 image_url 单值仅 URL（TokenPlan 最终版 9-23；与 world2-scene 姊妹接口对齐）
    assert.equal(single("wand/hunyuan-image/world2-panorama", "image_url").encoding, "urlOnly");
    assert.ok(!ep("wand/hunyuan-image/world2-panorama").params.some((p) => p.path === "images"), "panorama 不再有 images 数组参数");
    // WAND_IMAGE input：0~10 张（TokenPlan 最终版 9-23）
    assert.match(param("wand/vega-images/generations", "input").desc.zh, /0~10 张/);
    assert.equal(single("wand/dubbing/async_generation", "input_url").encoding, "dataUrl");
    assert.equal(single("api/3d/submit", "image_base64").encoding, "raw");
    // PixVerse：img_id 单图可本地（dataUrl）；img_ids 多图模板仅 URL（TokenPlan 表格明确）
    assert.equal(single("wand/pixverse/image-to-video", "img_id").encoding, "dataUrl");
    assert.equal(single("wand/pixverse/image-to-video", "img_ids").encoding, "urlOnly");
    // minimax v2 三规则：image_url 图片可本地（dataUrl），video_url ≤50MB / audio_url ≤15MB 也可本地
    const content = param("wand/minimax-video-v2/generation", "content").media as MediaSpec[];
    assert.ok(Array.isArray(content), "content.media 应为数组（三规则）");
    assert.deepEqual(
      content.map((m) => [m.encoding, m.keys?.[0], m.maxBytes]),
      [["dataUrl", "image_url.url", undefined], ["dataUrl", "video_url.url", 50_000_000], ["dataUrl", "audio_url.url", 15_000_000]],
    );
    // v2.3-fast 不支持尾帧
    assert.deepEqual(param("wand/minimax-video/generation", "last_frame_image").models, ["minimax-video-v2.3"]);
    // subjects 双规则：images 可本地（dataUrl），videos 也可本地（dataUrl，mp4/avi/mov ≤20MB）
    const subjects = param("wand/vidu/reference-to-video", "subjects").media as MediaSpec[];
    assert.ok(Array.isArray(subjects), "subjects.media 应为数组（双规则）");
    assert.deepEqual(
      subjects.map((m) => [m.encoding, m.keys?.[0]]),
      [["dataUrl", "images"], ["dataUrl", "videos"]],
    );
  });
});

describe("--param / --body（覆盖层）", () => {
  it("key=value 一律字符串，key:=json 按 JSON 解析；键支持点路径", () => {
    assert.deepEqual(parseParams(["n:=2", "id=123", "style=anime", "settings.audio=native", "flag:=true", "s=true"]), {
      n: 2,
      id: "123",
      style: "anime",
      settings: { audio: "native" },
      flag: true,
      s: "true",
    });
    assert.deepEqual(parseParams(['cfg:={"a":1}', "l:=[1,2]", "z:=null", "e=", 'q="x"', "url=https://x/a?b=c"]), {
      cfg: { a: 1 },
      l: [1, 2],
      z: null,
      e: "",
      q: '"x"',
      url: "https://x/a?b=c",
    });
  });

  it("缺等号 / 空键 / := 后不是合法 JSON 报错", () => {
    assert.throws(() => parseParams(["oops"]));
    assert.throws(() => parseParams([":=1"]));
    assert.throws(() => parseParams(["cfg:={bad"]), /valid JSON/);
  });

  it("值支持 @file 展开：@ 开头且文件存在 → 读文本为值（大 Base64 / 长 JSON 走临时文件）；不存在的 @ 路径按字面值", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thc-pp-"));
    try {
      const b64File = path.join(dir, "audio.b64");
      fs.writeFileSync(b64File, "UklGRg==");
      const jsonFile = path.join(dir, "list.json");
      fs.writeFileSync(jsonFile, JSON.stringify({ ok: 1 }));
      // key=@file：读文本为字符串值（资源大 Base64 场景）
      assert.deepEqual(parseParams([`data=@${b64File}`]), { data: "UklGRg==" });
      // key:=@file：读文本再按 JSON 解析（长 JSON 场景）
      assert.deepEqual(parseParams([`cfg:=@${jsonFile}`]), { cfg: { ok: 1 } });
      // @ 指向不存在的文件：按字面值原样（与 +chat --input 同语义）
      assert.deepEqual(parseParams(["data=@/no/such/file"]), { data: "@/no/such/file" });
      // 非 @ 开头不受影响
      assert.deepEqual(parseParams(["data=UklGRg=="]), { data: "UklGRg==" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("拒收原型链键名，嵌套 JSON 里的也剔除", () => {
    assert.throws(() => parseParams(["__proto__.polluted=1"]), /Invalid key path/);
    assert.throws(() => parseParams(["a.constructor.prototype=1"]), /Invalid key path/);
    assert.throws(() => parseParams(["a..b=1"]), /Invalid key path/);
    const v = parseParams(['x:={"__proto__":{"polluted":1},"ok":1}']);
    assert.deepEqual(v, { x: { ok: 1 } });
    assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
  });

  it("校验文案跟随界面语言（参数解析 / 必填 / 族级规则 / --param）", () => {
    const voiceSetting = param("wand/minimax-tts/sync_tts", "voice_setting");
    const cases: Array<[() => unknown, RegExp, RegExp]> = [
      [() => parseParamValue(voiceSetting, '{"voice_id":"v","speed":3}'), /speed 须 <= 2/, /speed must be <= 2/],
      [() => parseParamValue(voiceSetting, '{"speed":1}'), /缺少必填字段「voice_id」/, /requires field 'voice_id'/],
      [() => parseParams(["__proto__.x=1"]), /非法的键路径/, /Invalid key path/],
      [() => parseParams(["oops"]), /--param 的格式为/, /--param expects/],
    ];
    const bodyCases: Array<[string, Record<string, unknown>, RegExp, RegExp]> = [
      ["wand/mureka-music/generation", { model: "mureka-music-v9", prompt: "p" }, /--lyrics 必填/, /--lyrics is required/],
      ["wand/vidu/reference-to-video", { model: "vidu-video-q2", prompt: "p" }, /恰好选一种/, /exactly one/],
      ["wand/hunyuan-video/world2-scene", { model: "hy-world2-scene" }, /需要传 --prompt \/ --image-url 之一/, /requires one of --prompt \/ --image-url/],
    ];
    try {
      for (const [lang, idx] of [["zh", 1], ["en", 2]] as const) {
        initLang(lang);
        for (const c of cases) assert.throws(c[0], c[idx], `${lang} ${c[idx]}`);
        for (const [api, body, zh, en] of bodyCases) assert.match(checkBody(ep(api), body) ?? "", lang === "zh" ? zh : en, `${lang} ${api}`);
      }
      initLang("zh");
      assert.doesNotMatch(checkBody(ep("wand/mureka-music/generation"), { model: "mureka-music-v9", prompt: "p" }) ?? "", /is required/);
    } finally {
      initLang("en");
    }
  });

  it("Kling 生图 v4：提交路径 / data.id / 查询 data[] outputs / 水印", () => {
    const I = "wand/kling-image/image-generation";
    const L = "wand/kling-image/long-image-generation";
    assert.equal(ep(I).path, "/v1/wand/kling/image-generation");
    assert.equal(ep(L).path, "/v1/wand/kling/long-image-generation");
    assert.equal(ep(I).family.id, ep(L).family.id);
    const fam = ep(I).family;
    assert.deepEqual(ep(I).params.find((p) => p.path === "contents")!.media, { type: "image", encoding: "raw", keys: ["url"] });
    assert.equal(fam.taskIdOf!({ code: 0, data: { id: "251435731-kling_image_v4-x", status: "submitted" } }), "251435731-kling_image_v4-x");
    assert.deepEqual(fam.query!("kling-image-v4", "task-1"), { method: "GET", path: "/v1/wand/kling-image/tasks/task-1" });
    const ok = {
      code: 0,
      data: [
        {
          id: "task-1",
          status: "succeeded",
          outputs: [
            { type: "image", url: "https://x/1.png" },
            { type: "image", url: "https://x/2.png", watermark_url: "https://x/2w.png", group_id: "g1" },
          ],
        },
      ],
      tokenhub_usage: { total_tokens: 42000 },
    };
    assert.deepEqual(parseResponse(fam, ok), { state: "succeeded", urls: ["https://x/1.png", "https://x/2.png"], extraUrls: ["https://x/2w.png"], error: undefined });
    assert.equal(parseResponse(fam, { code: 0, data: [{ id: "t", status: "processing" }] }).state, "running");
    const failed = parseResponse(fam, { code: 0, data: [{ id: "t", status: "failed", message: "content risk" }] });
    assert.equal(failed.state, "failed");
    assert.equal(failed.error, "content risk");
  });

  it("parseResponse：未到终态却带平台错误信封 → 失败（不再无限轮询）", () => {
    const kling = ep("wand/kling-image/generation").family;
    const envelope = { error: { message: "ok", type: "image_generation_user_error", param: null, code: "server_error" } };
    assert.equal(kling.parse(envelope).state, "running");
    const r = parseResponse(kling, envelope);
    assert.equal(r.state, "failed");
    assert.match(r.error ?? "", /server_error/);
    assert.match(r.error ?? "", /image_generation_user_error/);
    // 正常的进行中 / 成功响应不受影响；code 为 0 不算错误
    assert.equal(parseResponse(kling, { data: { task_status: "processing" } }).state, "running");
    assert.equal(parseResponse(kling, { data: { task_status: "processing" }, error: { code: 0 } }).state, "running");
    assert.equal(parseResponse(kling, { data: { task_status: "processing" }, error: {} }).state, "running");
    const ok = { data: { task_status: "succeed", task_result: { images: [{ url: "https://x/1.png" }] } } };
    assert.deepEqual(parseResponse(kling, ok), kling.parse(ok));
  });

});

describe("响应归一化（用文档示例响应）", () => {
  it("同步：Hy-Image-3.5 失败帧带 error", () => {
    const r = familyOf("hy-image-v3.5-preview")!.parse({ choices: [{ delta: {}, finish_reason: "error" }], error: { message: "input moderation rejected" } });
    assert.equal(r.state, "failed");
    assert.equal(r.error, "input moderation rejected");
  });

  it("PixVerse 的数字状态：1 成功 / 5 生成中 / 7 审核失败", () => {
    const f = familyOf("pixverse-video-v6.0")!;
    assert.equal(f.parse({ Resp: { status: 1, url: "u" } }).state, "succeeded");
    assert.equal(f.parse({ Resp: { status: 5 } }).state, "running");
    assert.equal(f.parse({ Resp: { status: 7 }, ErrMsg: "audit" }).state, "failed");
    assert.equal(f.taskIdOf!({ Resp: { video_id: "vid" } }), "vid");
  });

  it("Kling 视频查询：data 是数组，结果在 outputs[].url", () => {
    const r = familyOf("kling-video-v3")!.parse({ code: 0, data: [{ status: "succeeded", outputs: [{ url: "https://v.mp4" }] }] });
    assert.deepEqual([r.state, r.urls], ["succeeded", ["https://v.mp4"]]);
  });

  it("Kling 视频失败：原因在 data[].message（文档 1323 行）", () => {
    const r = familyOf("kling-video-v3")!.parse({ code: 0, data: [{ status: "failed", message: "内容审核未通过" }] });
    assert.equal(r.state, "failed");
    assert.match(r.error ?? "", /内容审核未通过/);
  });

  it("seedream b64_json：按 output_format 拼 data URL；url 形式优先", () => {
    const f = familyOf("seedream-image-v5.0-pro")!;
    assert.deepEqual(f.parse({ data: [{ b64_json: "QUJD", output_format: "png" }] }).urls, ["data:image/png;base64,QUJD"]);
    assert.match(f.parse({ data: [{ b64_json: "QUJD", output_format: "jpeg" }] }).urls[0]!, /^data:image\/jpeg;base64,/);
    assert.deepEqual(f.parse({ data: [{ url: "https://s/0.png" }, { b64_json: "QUJD" }] }).urls, ["https://s/0.png"]);
  });

  it("b64 图片 MIME 以文件头为准（声明格式缺失或不符时不臆测）：seedream / minimax 生图", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]).toString("base64");
    const webp = Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1").toString("base64");
    const seedream = familyOf("seedream-image-v5.0-pro")!;
    assert.match(seedream.parse({ data: [{ b64_json: png, output_format: "jpeg" }] }).urls[0]!, /^data:image\/png;base64,/);
    const mm = familyOf("minimax-image-h3")!;
    assert.match(mm.parse({ data: [{ b64_json: png }] }).urls[0]!, /^data:image\/png;base64,/);
    assert.match(mm.parse({ data: [{ b64_json: webp }], output_format: "jpeg" }).urls[0]!, /^data:image\/webp;base64,/);
    assert.match(mm.parse({ data: [{ b64_json: jpg }] }).urls[0]!, /^data:image\/jpeg;base64,/);
    assert.match(mm.parse({ data: [{ b64_json: "QUJD" }], output_format: "png" }).urls[0]!, /^data:image\/png;base64,/);
    assert.match(mm.parse({ data: [{ b64_json: "QUJD" }] }).urls[0]!, /^data:image\/jpeg;base64,/);
  });

  it("wand-video：return_last_frame 时尾帧在 extraUrls（文档 338-339 行）", () => {
    const r = familyOf("wand-vega-video-1.0-lite")!.parse({ status: "succeeded", content: { video_url: "https://w.mp4", last_frame_url: "https://w-last.png" } });
    assert.deepEqual([r.state, r.urls, r.extraUrls], ["succeeded", ["https://w.mp4"], ["https://w-last.png"]]);
  });

  it("vidu-video：封面在 creations[].cover_url，放 extraUrls（文档 566 行）", () => {
    const r = familyOf("vidu-video-q3-turbo")!.parse({ state: "success", creations: [{ url: "https://v.mp4", cover_url: "https://c.jpg" }] });
    assert.deepEqual([r.state, r.urls, r.extraUrls], ["succeeded", ["https://v.mp4"], ["https://c.jpg"]]);
  });

  it("Kling 组图：images 为空，结果在 task_result.series_images[].url（真实响应）", () => {
    const r = familyOf("kling-image-v3-omni")!.parse({
      code: 0,
      data: { task_status: "succeed", task_result: { images: [], result_type: "series", series_images: [{ index: 0, url: "https://s/0.png" }, { index: 1, url: "https://s/1.png" }] } },
    });
    assert.deepEqual([r.state, r.urls], ["succeeded", ["https://s/0.png", "https://s/1.png"]]);
  });

  it("Kling 生图水印版本：watermark_info.enabled=true 时 watermark_url 进 extraUrls", () => {
    const r = familyOf("kling-image-v3")!.parse({
      data: { task_status: "succeed", task_result: { images: [{ url: "https://x/1.png", watermark_url: "https://x/1-wm.png" }] } },
    });
    assert.deepEqual([r.state, r.urls, r.extraUrls], ["succeeded", ["https://x/1.png"], ["https://x/1-wm.png"]]);
  });

  it("hy-3d result_format 枚举为大写（服务端拒收小写 stl）", () => {
    assert.deepEqual(param("api/3d/submit", "result_format").choices, ["STL", "USDZ", "FBX", "OBJ", "GLB", "MP4"]);
  });

  it("MiniMax H3：task.status / task.content.url", () => {
    const r = familyOf("minimax-video-h3")!.parse({ task: { status: "succeeded", content: { url: "https://m.mp4" } } });
    assert.deepEqual([r.state, r.urls], ["succeeded", ["https://m.mp4"]]);
  });

  it("MiniMax H3 失败：原因在 task.error.message / code（文档 546-548 行）", () => {
    const r = familyOf("minimax-video-h3")!.parse({ task: { status: "failed", error: { code: 3000, message: "内容不合规" } } });
    assert.equal(r.state, "failed");
    assert.match(r.error ?? "", /内容不合规.*3000/);
  });

  it("混元 3D：模型文件 + 预览图", () => {
    const r = familyOf("hy-3d-3.1")!.parse({
      status: "completed",
      data: [{ type: "glb", url: "https://a.glb", preview_image_url: "https://a.png" }],
    });
    assert.deepEqual([r.state, r.urls, r.extraUrls], ["succeeded", ["https://a.glb"], ["https://a.png"]]);
  });

  it("状态枚举归一；表外值按进行中处理（宁可多轮询，不误报）；unknown 例外按失败（文档枚举，Hy 世界模型）", () => {
    for (const [raw, want] of [["succeed", "succeeded"], ["Success", "succeeded"], ["completed", "succeeded"], ["queueing", "queued"], ["in_progress", "running"], ["preparing", "running"], ["cancelled", "failed"], ["expired", "failed"], ["timeouted", "failed"], ["unknown", "failed"], ["weird", "running"]] as const) {
      assert.equal(normalizeState(raw), want, raw);
    }
  });

  it("ASR 同步响应（带 id 字段的网关真实形状）：文本 + 字幕 URL + 时长归一", () => {
    const r = familyOf("hy-asr-3.0-preview")!.parse({
      id: "th_..._asrproxy_...",
      status: "completed",
      output: { text: "转写正文", subtitle_url: "https://x/out.srt", source: "zh", duration_ms: 15230 },
    });
    assert.deepEqual([r.state, r.texts, r.urls], ["succeeded", ["转写正文"], ["https://x/out.srt"]]);
    assert.deepEqual(r.meta, { language: "zh", duration_ms: "15230" });
    assert.equal(ep("wand/asrproxy/sync_transcribe").sync, true, "同步直转是同步接口");
    assert.equal(ep("wand/asrproxy/async_create").sync, false);
  });

  it("ASR 异步查询：queued / in_progress 是进行中（还没有 output）；completed 无结果视为失败", () => {
    const f = familyOf("hy-asr-3.0-preview")!;
    assert.equal(f.parse({ id: "t", status: "queued" }).state, "queued");
    assert.equal(f.parse({ id: "t", status: "in_progress" }).state, "running");
    assert.equal(f.parse({ status: "failed", error: { message: "bad audio" } }).error, "bad audio");
    assert.equal(f.parse({ status: "completed", output: {} }).state, "failed");
  });

  it("Tenlai 异步 ASR：output.text 转写 + audio_duration 元数据；数字任务 id、查询走 POST body（与 wand/asrproxy 的 GET 不同）", () => {
    const f = familyOf("tenlai-asr-v1.0")!;
    const r = f.parse({ request_id: "r", id: 17256336078, status: "completed", output: { text: "转写正文" }, audio_duration: 30 });
    assert.deepEqual([r.state, r.texts, r.urls], ["succeeded", ["转写正文"], []]);
    assert.deepEqual(r.meta, { audio_duration: "30" });
    assert.equal(f.parse({ id: 1, status: "queued" }).state, "queued");
    assert.equal(f.parse({ id: 1, status: "in_progress" }).state, "running");
    assert.equal(f.parse({ id: 1, status: "failed", error: { message: "bad audio" } }).error, "bad audio");
    assert.equal(f.parse({ id: 1, status: "completed", output: {} }).state, "failed");
    assert.equal(f.taskIdOf!({ id: 17256336078 }), "17256336078", "数字 id 归一为字符串");
    assert.deepEqual(f.query!("tenlai-asr-v1.0", "17256336078"), {
      method: "POST",
      path: "/v1/tenlai/asrproxy/describe_task_status",
      body: { model: "tenlai-asr-v1.0", task_id: 17256336078 },
    });
  });

  it("TTS：hex 音频转 data URL；MiniMax base_resp 非 0 视为失败", () => {
    const f = familyOf("minimax-speech-2.8-hd")!;
    const good = f.parse({ data: { audio: "616263" }, extra_info: { audio_format: "wav" } });
    assert.equal(good.state, "succeeded");
    assert.equal(good.urls[0], `data:audio/wav;base64,${Buffer.from("616263", "hex").toString("base64")}`);

    const fail = f.parse({ base_resp: { status_code: 1002, status_msg: "参数错误" }, data: { audio: "616263" } });
    assert.equal(fail.state, "failed");
    assert.match(fail.error ?? "", /参数错误/);
    // 未声明格式：按文件头识别（WAV），识别不出用 audio/mpeg
    const wavHex = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE")]).toString("hex");
    assert.match(f.parse({ data: { audio: wavHex } }).urls[0] ?? "", /^data:audio\/wav;base64,/);
    assert.match(f.parse({ data: { audio: "616263" } }).urls[0] ?? "", /^data:audio\/mpeg;base64,/);
  });

  it("MiniMax 音乐 hex：响应不带格式，按文件头识别 mp3 / wav，无文件头为 pcm", () => {
    const f = familyOf("minimax-music-v3.0")!;
    const mime = (hex: string) => /^data:([^;]+);/.exec(f.parse({ data: { audio: hex, status: 2 } }).urls[0] ?? "")?.[1];
    assert.equal(mime(Buffer.from("ID3\x04\x00").toString("hex")), "audio/mpeg");
    assert.equal(mime("fffb9064"), "audio/mpeg");
    assert.equal(mime(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE")]).toString("hex")), "audio/wav");
    assert.equal(mime("00010203"), "audio/pcm");
    assert.deepEqual(f.parse({ data: { audio: "https://x/a.mp3", status: 2 } }).urls, ["https://x/a.mp3"]);
  });

  it("克隆 / 设计：voice_id 进 meta；Mureka：choices 多条 URL；flac_url 进 extraUrls；非 succeeded 状态判失败（failed_reason）", () => {
    const c = familyOf("minimax-voice-clone")!.parse({ voice_id: "custom123", demo_audio: "https://x/d.mp3" });
    assert.deepEqual([c.state, c.meta], ["succeeded", { voice_id: "custom123" }]);

    const f = familyOf("mureka-music-v9")!;
    const m = f.parse({ status: "succeeded", choices: [{ url: "https://x/1.mp3", flac_url: "https://x/1.flac" }, { url: "https://x/2.mp3" }] });
    assert.deepEqual([m.state, m.urls, m.extraUrls], ["succeeded", ["https://x/1.mp3", "https://x/2.mp3"], ["https://x/1.flac"]]);
    // 文档示例响应不带 status：保持兼容（无 status 视为成功）
    assert.deepEqual(f.parse({ choices: [{ url: "https://x/1.mp3" }] }).urls, ["https://x/1.mp3"]);
    const failed = f.parse({ status: "failed", failed_reason: "内容审核未通过" });
    assert.deepEqual([failed.state, failed.error], ["failed", "内容审核未通过"]);
    assert.equal(f.parse({ status: "timeouted" }).state, "failed");
  });

  it("HiDream 生图（同步）：data[].url；空 data 判失败", () => {
    const f = familyOf("hidream-image-o1-1.5")!;
    const r = f.parse({ created: 1793780017, data: [{ item_index: 0, url: "https://x/a.png" }], request_id: "r", tokenhub_usage: { total_tokens: 60000 } });
    assert.deepEqual([r.state, r.urls], ["succeeded", ["https://x/a.png"]]);
    assert.equal(f.parse({ data: [] }).state, "failed");
    assert.equal(ep("wand/hidream-image/images/generations").sync, true);
    assert.equal(ep("wand/hidream-image/images/edits").sync, true);
  });

  it("配音查询：output.result_url", () => {
    const r = familyOf("wand-dubbing-clone-v2")!.parse({ status: "completed", output: { result_url: "https://x/out.mp4" } });
    assert.deepEqual([r.state, r.urls], ["succeeded", ["https://x/out.mp4"]]);
  });

  it("世界全景：status 非 succeeded 即失败；SR 图为主、封面为附属", () => {
    const f = familyOf("hy-world2-panorama")!;
    assert.equal(f.parse({ status: "failed" }).state, "failed");
    const r = f.parse({ status: "succeeded", data: [{ super_resolution_image_url: "https://x/sr.png", cover_image_url: "https://x/cover.png" }] });
    assert.deepEqual([r.state, r.urls, r.extraUrls], ["succeeded", ["https://x/sr.png"], ["https://x/cover.png"]]);
  });

  it("世界场景：多产物归一（模型文件 + 预览图 + 元数据）", () => {
    const r = familyOf("hy-world2-scene")!.parse({
      status: "succeeded",
      data: [{ scene_url: "https://x/a.spz", image_url: "https://x/p.png", position_info: '{"x":1}', air_wall: [] }],
    });
    assert.deepEqual([r.state, r.urls, r.extraUrls], ["succeeded", ["https://x/a.spz"], ["https://x/p.png"]]);
    assert.deepEqual(r.meta, { position_info: '{"x":1}', air_wall: "[]" });
  });
});

describe("模型族的厂商标注", () => {
  it("第三方模型都标注了厂商，平台自研模型不标", () => {
    const expect: Array<[string, string | undefined]> = [
      ["pixverse-video-v6.0", "pixverse"],
      ["kling-video-v3", "kling"],
      ["vidu-video-q3-pro", "vidu"],
      ["minimax-video-v2.3", "minimax"],
      ["minimax-video-h3", "minimax-h3"],
      ["hy-image-v3.5-preview", undefined],
      ["seedream-image-v5.0-pro", undefined],
    ];
    for (const [model, vendor] of expect) assert.equal(familyOf(model)?.vendor, vendor, model);
  });
});

describe("受限（开白）模型的展示收敛", () => {
  const W = "wand/vega-videos/tasks";
  const api = ep(W);
  const RESTRICTED = ["wand-vega-video-1.0-pro", "wand-vega-video-1.5-pro", "wand-vega-video-1.0-pro-fast", "wand-vega-video-1.0-pro-mini", "wand-vega-video-1.5-flash"];

  it("受限模型集合与可见模型：默认只剩公开模型，--all 全量", () => {
    for (const m of RESTRICTED) assert.ok(isRestrictedModel(m), m);
    assert.ok(!isRestrictedModel("wand-vega-video-1.0-lite"));
    assert.deepEqual(visibleModels(api.models), ["wand-vega-video-1.0-lite"]);
    assert.deepEqual(visibleModels(api.models, true), api.models);
    // 其它接口不受影响
    assert.deepEqual(visibleModels(ep("wand/minimax-video-v2/generation").models), ep("wand/minimax-video-v2/generation").models);
  });

  it("可见性只影响展示，不影响可用性：受限模型仍在 models 内、校验照常通过", () => {
    for (const m of RESTRICTED) assert.ok(apiSupportsModel(api, m), m);
    assert.equal(checkBody(api, { model: "wand-vega-video-1.5-pro", content: [{ type: "text", text: "猫" }], resolution: "480P", options: { draft: true } }), undefined);
  });

  it("只服务受限模型的字段默认隐藏，--all 可见", () => {
    const optionFields = (showAll: boolean) => visibleParams(api.params, showAll).find((p) => p.path === "options")!.fields!.map((f) => f.key);
    assert.deepEqual(optionFields(false), ["return_last_frame"]);
    assert.deepEqual(optionFields(true), ["return_last_frame", "draft", "omni_reference_task_type", "asset_group_id", "audio_mode", "output_format"]);
    // content[].type 的 draft_task 取值默认不展示，但校验仍放行
    const typeChoices = (showAll: boolean) => visibleParams(api.params, showAll).find((p) => p.path === "content")!.fields!.find((f) => f.key === "type")!.choices;
    assert.ok(!typeChoices(false)!.includes("draft_task"));
    assert.ok(typeChoices(true)!.includes("draft_task"));
    // 子字段 draft_task 本身同样按 models 限定隐藏
    const contentFields = (showAll: boolean) => visibleParams(api.params, showAll).find((p) => p.path === "content")!.fields!.map((f) => f.key);
    assert.ok(!contentFields(false).includes("draft_task"));
    assert.ok(contentFields(true).includes("draft_task"));
  });

  it("受限模型的差异说明放在 restrictedNote（默认不展示），用法行与帮助文本随之收敛", () => {
    assert.ok(api.restrictedNote, "vega 接口应有 restrictedNote");
    assert.equal(api.modelNote, undefined, "公开展示不带受限模型清单");
    assert.ok(!paramUsage(api.params.find((p) => p.path === "options")!).includes("draft"));
    assert.ok(paramUsage(api.params.find((p) => p.path === "options")!, true).includes("draft"));
    const help = paramHelpText(api.params.find((p) => p.path === "content")!);
    for (const m of RESTRICTED) assert.ok(!help.includes(m), `帮助文本不应出现 ${m}`);
  });

  it("参数不适用时的报错不泄露受限模型 ID（其它族仍列出模型）", () => {
    assert.match(
      checkBody(api, { model: "wand-vega-video-1.0-lite", content: [{ type: "text", text: "猫" }], options: { audio_mode: "auto" } }) ?? "",
      /does not apply to the current model/,
    );
    assert.match(
      checkBody(ep("api/3d/submit"), { model: "hy-3d-express", prompt: "p", face_count: 10000 }) ?? "",
      /only supported by hy-3d-3\.0 \/ hy-3d-3\.1/,
    );
  });
});

describe("受限模型标记由各族声明（FamilySpec.restricted）", () => {
  it("受限模型是族内 models 的子集，且汇总进 RESTRICTED_MODELS", () => {
    for (const f of FAMILIES) {
      for (const m of f.restricted ?? []) {
        assert.ok(f.models.includes(m), `${f.id}：restricted 里的 ${m} 不在 models 内`);
        assert.ok(isRestrictedModel(m), `${f.id}：${m} 应进 RESTRICTED_MODELS`);
      }
    }
    const vega = FAMILIES.find((f) => f.id === "wand-video")!;
    assert.deepEqual(vega.restricted, ["wand-vega-video-1.0-pro", "wand-vega-video-1.5-pro", "wand-vega-video-1.0-pro-fast", "wand-vega-video-1.0-pro-mini", "wand-vega-video-1.5-flash"]);
    // 1.0-lite 不在受限清单里，且仍是可用模型
    assert.ok(vega.models.includes("wand-vega-video-1.0-lite") && !(vega.restricted ?? []).includes("wand-vega-video-1.0-lite"));
  });
});
