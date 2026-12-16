/**
 * +tool 的路由与参数对应各媒体处理工具接口的请求字段。
 * 网关拒绝未知 JSON 字段；未指定的选项保持缺省，不补占位值。
 */
export type ToolCategory = "image" | "video" | "audio";
export type ParamType = "string" | "int" | "float" | "list" | "boolean";

export interface ToolParam {
  /** camelCase CLI 选项名与网关 JSON 字段名。 */
  flag: string;
  field: string;
  type: ParamType;
  parent?: "output_config";
  choices?: readonly string[];
  normalizeCase?: "upper" | "lower";
  /** CLI 兼容值；请求始终发送 choices 中的正式值。 */
  valueAliases?: Readonly<Record<string, string>>;
  min?: number;
  max?: number;
  required?: boolean;
  helpKey: string;
}

export interface ToolSpec {
  /** 对外 tool_id，也是网关路径片段。 */
  id: string;
  alias?: string;
  category: ToolCategory;
  inputField: "image_url" | "video_url" | "audio_url";
  params: readonly ToolParam[];
  descKey: string;
}

const IMAGE_URL = "image_url" as const;
const VIDEO_URL = "video_url" as const;
const AUDIO_URL = "audio_url" as const;

const IMAGE_OUTPUT_SPEC: readonly ToolParam[] = [
  { flag: "mediaName", field: "media_name", parent: "output_config", type: "string", helpKey: "tool.opt.mediaName" },
  { flag: "classId", field: "class_id", parent: "output_config", type: "int", helpKey: "tool.opt.classId" },
  { flag: "expireTime", field: "expire_time", parent: "output_config", type: "string", helpKey: "tool.opt.expireTime" },
];

/** 图片超分参数（image-super-resolution） */
const SUPER_RESOLUTION_PARAMS: readonly ToolParam[] = [
  {
    flag: "type",
    field: "type",
    type: "string",
    choices: ["standard", "super", "ultra", "fidelity_v2"],
    helpKey: "tool.opt.superType",
  },
  {
    flag: "mode",
    field: "mode",
    type: "string",
    choices: ["aspect", "fixed", "percent"],
    helpKey: "tool.opt.superMode",
  },
  { flag: "percent", field: "percent", type: "float", min: 1, max: (2 - 2 ** -23) * 2 ** 127, helpKey: "tool.opt.percent" },
  { flag: "width", field: "width", type: "int", min: 1, max: 10240, helpKey: "tool.opt.width" },
  { flag: "height", field: "height", type: "int", min: 1, max: 10240, helpKey: "tool.opt.height" },
  { flag: "longSide", field: "long_side", type: "int", min: 1, max: 10240, helpKey: "tool.opt.longSide" },
  { flag: "shortSide", field: "short_side", type: "int", min: 1, max: 10240, helpKey: "tool.opt.shortSide" },
];

export const VIDEO_CODECS_BY_CONTAINER = {
  MP4: ["H264", "H265", "AV1"],
  FLV: ["H264", "H265"],
  HLS: ["H264", "H265"],
  MOV: ["H264", "H265"],
  TS: ["H264", "H265"],
  WEBM: ["AV1", "VP8", "VP9"],
  MKV: ["H264", "H265", "AV1", "VP8", "VP9"],
  MXF: ["H264", "MPEG2", "H264_INTRA"],
} as const;

/** 视频输出规格（转码/增强/插帧族共用） */
const VIDEO_OUTPUT_SPEC: readonly ToolParam[] = [
  { flag: "resolution", field: "resolution", type: "string", helpKey: "tool.opt.resolution" },
  {
    flag: "container",
    field: "container",
    type: "string",
    choices: Object.keys(VIDEO_CODECS_BY_CONTAINER),
    normalizeCase: "upper",
    helpKey: "tool.opt.containerVideo",
  },
  {
    flag: "codec",
    field: "codec",
    type: "string",
    choices: [...new Set(Object.values(VIDEO_CODECS_BY_CONTAINER).flat())],
    normalizeCase: "upper",
    helpKey: "tool.opt.codecVideo",
  },
  { flag: "maxVideoBitrate", field: "max_video_bitrate", type: "int", min: 128, max: 35000, helpKey: "tool.opt.maxVideoBitrate" },
  { flag: "fps", field: "fps", type: "int", min: 1, helpKey: "tool.opt.fpsOutput" },
  { flag: "fpsDenominator", field: "fps_denominator", type: "int", min: 1, helpKey: "tool.opt.fpsDenominator" },
];

export const AUDIO_CODECS_BY_CONTAINER = {
  m4a: ["aac", "mp3", "ac3"],
  mp3: ["mp3"],
  flac: ["flac"],
  ogg: ["vorbis", "flac"],
  wav: ["pcm16"],
} as const;

/** 音频输出规格（降噪/分离共用） */
const AUDIO_OUTPUT_SPEC: readonly ToolParam[] = [
  {
    flag: "container",
    field: "container",
    type: "string",
    choices: Object.keys(AUDIO_CODECS_BY_CONTAINER),
    normalizeCase: "lower",
    helpKey: "tool.opt.containerAudio",
  },
  {
    flag: "codec",
    field: "codec",
    type: "string",
    choices: [...new Set(Object.values(AUDIO_CODECS_BY_CONTAINER).flat())],
    normalizeCase: "lower",
    helpKey: "tool.opt.codecAudio",
  },
  {
    flag: "sampleRate",
    field: "sample_rate",
    type: "int",
    choices: ["16000", "22050", "32000", "44100", "48000"],
    helpKey: "tool.opt.sampleRate",
  },
];

/** 全部工具。分类内按对客文档排列 */
export const TOOL_SPECS: readonly ToolSpec[] = [
  // ── 图片 ──
  {
    id: "image-super-resolution",
    category: "image",
    inputField: IMAGE_URL,
    descKey: "tool.desc.superResolution",
    params: [...SUPER_RESOLUTION_PARAMS, ...IMAGE_OUTPUT_SPEC],
  },
  {
    id: "image-outpainting",
    category: "image",
    inputField: IMAGE_URL,
    descKey: "tool.desc.outpainting",
    params: [
      {
        flag: "aspectRatio",
        field: "aspect_ratio",
        type: "string",
        choices: ["1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
        helpKey: "tool.opt.aspectRatio",
      },
      { flag: "width", field: "width", type: "int", min: 128, max: 4096, helpKey: "tool.opt.outpaintWidth" },
      { flag: "height", field: "height", type: "int", min: 128, max: 4096, helpKey: "tool.opt.outpaintHeight" },
      ...IMAGE_OUTPUT_SPEC,
    ],
  },
  {
    id: "image-cutout",
    category: "image",
    inputField: IMAGE_URL,
    descKey: "tool.desc.cutout",
    params: [
      {
        flag: "version",
        field: "version",
        type: "string",
        choices: ["1.0-lite", "1.0-flash"],
        required: true,
        helpKey: "tool.opt.cutoutVersion",
      },
      ...IMAGE_OUTPUT_SPEC,
    ],
  },
  {
    id: "image-erase-1.0",
    alias: "image-erase",
    category: "image",
    inputField: IMAGE_URL,
    descKey: "tool.desc.erase",
    params: [
      { flag: "prompt", field: "prompt", type: "string", required: true, helpKey: "tool.opt.prompt" },
      ...IMAGE_OUTPUT_SPEC,
    ],
  },
  {
    id: "image-repair",
    category: "image",
    inputField: IMAGE_URL,
    descKey: "tool.desc.repair",
    params: IMAGE_OUTPUT_SPEC,
  },
  {
    id: "image-beauty-1.0",
    category: "image",
    inputField: IMAGE_URL,
    descKey: "tool.desc.beauty",
    params: [
      { flag: "prompt", field: "prompt", type: "string", required: true, helpKey: "tool.opt.beautyPrompt" },
      ...IMAGE_OUTPUT_SPEC,
    ],
  },

  // ── 视频 ──
  {
    id: "video-transcode",
    category: "video",
    inputField: VIDEO_URL,
    descKey: "tool.desc.transcode",
    params: [
      ...VIDEO_OUTPUT_SPEC,
      { flag: "removeAudio", field: "remove_audio", type: "boolean", helpKey: "tool.opt.removeAudio" },
      {
        flag: "compressType",
        field: "compress_type",
        type: "string",
        choices: ["standard_compress", "ultra_compress"],
        helpKey: "tool.opt.compressType",
      },
    ],
  },
  {
    id: "video-enhance-premium",
    category: "video",
    inputField: VIDEO_URL,
    descKey: "tool.desc.enhancePremium",
    params: [
      ...VIDEO_OUTPUT_SPEC.map((p) => p.field === "fps" ? { ...p, helpKey: "tool.opt.fpsPremium" } : p),
      { flag: "level", field: "level", type: "string", choices: ["Standard"], helpKey: "tool.opt.levelPremium" },
    ],
  },
  {
    id: "video-interpolate-frames",
    category: "video",
    inputField: VIDEO_URL,
    descKey: "tool.desc.interpolateFrames",
    params: [
      ...VIDEO_OUTPUT_SPEC.filter((p) => p.field !== "fps"),
      { flag: "fps", field: "fps", type: "int", required: true, min: 1, helpKey: "tool.opt.fpsTarget" },
    ],
  },
  {
    id: "video-enhance-color",
    category: "video",
    inputField: VIDEO_URL,
    descKey: "tool.desc.enhanceColor",
    params: [
      ...VIDEO_OUTPUT_SPEC,
      {
        flag: "level",
        field: "level",
        type: "string",
        choices: ["Weak", "Normal", "Strong"],
        helpKey: "tool.opt.levelColor",
      },
    ],
  },
  {
    id: "video-erase",
    category: "video",
    inputField: VIDEO_URL,
    descKey: "tool.desc.videoErase",
    params: [
      {
        flag: "version",
        field: "version",
        type: "string",
        choices: ["1.0-lite", "1.0-premium"],
        normalizeCase: "lower",
        valueAliases: { lite: "1.0-lite", premium: "1.0-premium" },
        helpKey: "tool.opt.eraseVersion",
      },
    ],
  },
  {
    id: "video-privacy-mask",
    category: "video",
    inputField: VIDEO_URL,
    descKey: "tool.desc.privacyMask",
    params: [
      {
        flag: "target",
        field: "target",
        type: "string",
        choices: ["Face", "FacePlate"],
        helpKey: "tool.opt.target",
      },
      {
        flag: "effect",
        field: "effect",
        type: "string",
        choices: ["Blur", "Mosaic"],
        helpKey: "tool.opt.effect",
      },
    ],
  },
  {
    id: "dubbing",
    category: "video",
    inputField: VIDEO_URL,
    descKey: "tool.desc.dubbing",
    params: [
      {
        flag: "dstLanguage",
        field: "dst_language",
        type: "string",
        choices: [
          "af", "ar", "ar-EG", "hy", "az", "bs", "bg", "my", "yue", "ca", "zh", "hr",
          "cs", "da", "nl", "en", "et", "fil", "fi", "fr", "de", "el", "he", "hi",
          "hu", "is", "id", "it", "ja", "ko", "lv", "mk", "ms", "cmn", "mr", "mn",
          "ne", "no", "fa", "pl", "pt", "pt-BR", "ro", "ru", "sk", "sl", "es", "es-MX",
          "sw", "sv", "tg", "ta", "th", "bo", "tr", "uk", "ur", "ug", "uz", "vi", "zu",
        ],
        required: true,
        helpKey: "tool.opt.dstLanguage",
      },
    ],
  },

  // ── 音频 ──
  {
    id: "audio-denoise",
    category: "audio",
    inputField: AUDIO_URL,
    descKey: "tool.desc.denoise",
    params: [...AUDIO_OUTPUT_SPEC],
  },
  {
    id: "audio-separate",
    category: "audio",
    inputField: AUDIO_URL,
    descKey: "tool.desc.separate",
    params: [
      ...AUDIO_OUTPUT_SPEC,
      {
        flag: "track",
        field: "track",
        type: "list",
        choices: ["Vocal", "Background", "Sound"],
        required: true,
        helpKey: "tool.opt.track",
      },
      {
        flag: "scene",
        field: "scene",
        type: "string",
        choices: ["Normal", "Music"],
        helpKey: "tool.opt.scene",
      },
    ],
  },
];

/** tool_id → spec 的索引，供按 id 查找 */
const BY_ID = new Map(TOOL_SPECS.map((s) => [s.id, s]));

/** 按 tool_id 查找工具。 */
export function toolSpecOf(id: string): ToolSpec | undefined {
  return BY_ID.get(id) ?? TOOL_SPECS.find((s) => s.alias === id);
}

/** 全部 tool_id，供错误提示列出可选值 */
export function allToolIds(): string[] {
  return TOOL_SPECS.map((s) => s.id);
}
