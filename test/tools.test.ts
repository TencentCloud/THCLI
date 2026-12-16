import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Command } from "commander";

import { registerModelCommands } from "../src/commands/models.js";
import { registerToolCatalogCommands } from "../src/commands/tools.js";
import { initLang } from "../src/core/i18n.js";
import { setJsonMode } from "../src/core/output.js";
import { allToolIds } from "../src/core/tool-spec.js";

type Params = Record<string, unknown>;
type Call = { action: string; params: Params };

const cutout = {
  ModelId: "image-cutout",
  ModelName: "AI cutout",
  ModelType: "Tool",
  Brand: "WAND",
  Status: "online",
  Tags: ["图像工具", "编辑处理"],
  FreeTrialInfo: { CapacitySize: 100 },
  ModelChargingInfo: [{ Name: "1080P", ChargingItems: [{ DisplayName: "Output", Price: "1", PriceUnit: "CNY/item" }] }],
};
const upscale = { ModelId: "image-super-resolution", ModelType: "Tool", Tags: ["图像工具", "画质增强"] };
const text = { ModelId: "hy3", ModelType: "Text", FreeTrialInfo: { CapacitySize: 100 } };
const catalog = { ModelSet: [cutout, upscale, text], TotalCount: 3, RequestId: "req-test" };

async function run(args: string[], respond: (action: string, params: Params) => Params = (action) => {
  assert.equal(action, "DescribeModelList");
  return catalog;
}, json = true) {
  const calls: Call[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const { log, error } = console;
  const program = new Command().exitOverride();
  initLang("en");
  registerToolCatalogCommands(program, () => ({}), () => ({
    async call(action, params = {}) {
      calls.push({ action, params });
      if (action === "DescribeModelList") {
        assert.equal(params["Source"], "Tool");
        assert.deepEqual(params["ModelTypes"], ["Tool"]);
      }
      return respond(action, params);
    },
  }));
  setJsonMode(json);
  console.log = (...values) => { stdout.push(values.map(String).join(" ")); };
  console.error = (...values) => { stderr.push(values.map(String).join(" ")); };
  try {
    await program.parseAsync(["tools", ...args], { from: "user" });
    return { calls, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
  } finally {
    setJsonMode(false);
    console.log = log;
    console.error = error;
  }
}

test("tools and models expose the same subcommands and options", () => {
  const program = new Command();
  registerModelCommands(program, () => ({}));
  registerToolCatalogCommands(program, () => ({}));
  const shape = (name: string) => program.commands.find((cmd) => cmd.name() === name)?.commands
    .map((cmd) => [cmd.name(), cmd.options.map((option) => option.flags).sort()] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  assert.deepEqual(shape("tools"), shape("models"));
});

test("list injects the tool scope without --type; filters and pagination reach the API", async () => {
  const result = await run(["list", "--ids", "image-cutout,image-super-resolution", "--names", "AI cutout", "--tags", "图像工具,AIGC 生成", "--limit", "2", "--offset", "1"]);
  assert.deepEqual(result.calls, [{ action: "DescribeModelList", params: {
    Source: "Tool", ModelTypes: ["Tool"], ModelIds: ["image-cutout", "image-super-resolution"],
    ModelNames: ["AI cutout"], Tags: ["图像工具", "AIGC 生成"], Limit: 2, Offset: 1,
  } }]);
  const response = JSON.parse(result.stdout);
  assert.deepEqual(response.ModelSet, [cutout, upscale]);
  assert.equal(response.RequestId, "req-test");
  await assert.rejects(run(["list", "--type", "Text"]), /only queries media tools/);
});

test("get does not fall back to ordinary models", async () => {
  const hit = await run(["get", "--id", cutout.ModelId]);
  assert.deepEqual(JSON.parse(hit.stdout), cutout);
  assert.deepEqual(hit.calls[0]?.params["ModelIds"], [cutout.ModelId]);
  const miss = await run(["get", "--id", text.ModelId]);
  assert.equal(miss.stdout, "null");
  assert.equal(miss.calls.length, 1);
});

test("pricing preserves structured tiers and compare reports non-tool IDs as missing", async () => {
  const pricing = await run(["pricing", "--type", "Tool"]);
  assert.deepEqual(JSON.parse(pricing.stdout).ModelSet[0].ModelChargingInfo, cutout.ModelChargingInfo);
  const compared = await run(["compare", `${upscale.ModelId},${text.ModelId},${cutout.ModelId}`]);
  assert.deepEqual(JSON.parse(compared.stdout), { Models: [upscale, cutout], NotFound: [text.ModelId] });
});

test("search pages through the tool catalog and finds a tool by task keyword", async () => {
  const firstPage = Array.from({ length: 99 }, (_, i) => ({ ...upscale, ModelId: `upscale-${i}` }));
  const result = await run(["search", "去背景", "--type", "图像工具"], (_action, { Offset }) => ({
    ModelSet: Offset === 0 ? firstPage : [cutout, text], TotalCount: 101,
  }));
  assert.deepEqual(result.calls.map(({ params }) => params["Offset"]), [0, 99]);
  const response = JSON.parse(result.stdout);
  assert.equal(response.Total, 1);
  assert.equal(response.Models[0].ModelId, cutout.ModelId);
  assert.ok(response.Models[0].MatchReasons.includes("去背景"));
});

test("free dry-run shows only eligible tools and never writes even with --yes", async () => {
  const result = await run(["free", `${cutout.ModelId},${upscale.ModelId},${text.ModelId}`, "--dry-run", "--yes"]);
  assert.deepEqual(JSON.parse(result.stdout), { ModelIds: [cutout.ModelId], DryRun: true });
  assert.match(result.stderr, /hy3/);
  assert.deepEqual(result.calls.map(({ action }) => action), ["DescribeModelList"]);
});

test("activate all dry-run excludes models and endpoints with enabled or unknown billing", async () => {
  const unknown = { ModelId: "billing-unknown", ModelType: "Tool" };
  const result = await run(["activate", "all", "--dry-run", "--yes"], (action) => {
    if (action === "DescribeModelList") return { ModelSet: [...catalog.ModelSet, unknown], TotalCount: 4 };
    assert.equal(action, "DescribeModelEndpointList");
    return { ModelEndpointSet: [
      { ModelId: cutout.ModelId, PaymentEnabled: false },
      { ModelId: text.ModelId, PaymentEnabled: false },
      { ModelId: upscale.ModelId, PaymentEnabled: false },
      { ModelId: upscale.ModelId, PaymentEnabled: true },
      { ModelId: unknown.ModelId },
    ], TotalCount: 5 };
  });
  assert.deepEqual(JSON.parse(result.stdout), { ModelIds: [cutout.ModelId], DryRun: true });
  assert.deepEqual(result.calls.map(({ action }) => action), ["DescribeModelList", "DescribeModelEndpointList"]);
});

test("activate never writes for an ordinary model ID or without confirmation", async () => {
  const invalid = await run(["activate", text.ModelId, "--yes"]);
  assert.deepEqual(invalid.calls.map(({ action }) => action), ["DescribeModelList"]);
  if (!process.stdin.isTTY) {
    const unconfirmed = await run(["activate", cutout.ModelId], undefined, false);
    assert.deepEqual(unconfirmed.calls.map(({ action }) => action), ["DescribeModelList"]);
  }
});

test("free submits only eligible tool IDs and reports partial failures with a mock client", async () => {
  const result = await run(["free", `${cutout.ModelId},${text.ModelId},${upscale.ModelId},${cutout.ModelId}`, "--yes"], (action, params) => {
    if (action === "DescribeModelList") {
      return { ...catalog, ModelSet: [cutout, { ...upscale, FreeTrialInfo: cutout.FreeTrialInfo }, text] };
    }
    assert.equal(action, "CreateFreeTrialPackage");
    if ((params["ModelIds"] as string[])[0] === upscale.ModelId) throw new Error("Already claimed");
    return { RequestId: "req-free" };
  });
  assert.deepEqual(result.calls.slice(1), [
    { action: "CreateFreeTrialPackage", params: { ModelIds: [cutout.ModelId] } },
    { action: "CreateFreeTrialPackage", params: { ModelIds: [upscale.ModelId] } },
  ]);
  assert.deepEqual(JSON.parse(result.stdout), {
    Requested: 2, Succeeded: 1, Failures: [{ model: upscale.ModelId, reason: "Already claimed" }],
  });
});

test("activate sends only verified tool IDs after confirmation with a mock client", async () => {
  const result = await run(["activate", `${cutout.ModelId},${text.ModelId},${cutout.ModelId}`, "--yes"], (action) => {
    if (action === "DescribeModelList") return catalog;
    assert.equal(action, "ModifyPaymentStateBatch");
    return { RequestId: "req-activate" };
  });
  assert.deepEqual(result.calls.slice(1), [
    { action: "ModifyPaymentStateBatch", params: { ModelIds: [cutout.ModelId], PaymentEnabled: true } },
  ]);
  assert.deepEqual(JSON.parse(result.stdout), { RequestId: "req-activate", ModelIds: [cutout.ModelId] });
});

function invokeTool(args: string[], replies: unknown[] = [], json = true) {
  const home = mkdtempSync(path.join(tmpdir(), "thcli-tool-test-"));
  const cli = path.resolve("dist/main.cjs");
  const script = `
    const calls = [];
    const polls = [];
    let submittedAt;
    const replies = JSON.parse(process.env.THCLI_TEST_REPLIES);
    const delay = (ms, signal) => new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', abort, { once: true });
    });
    globalThis.fetch = async (url, { method, body, signal }) => {
      calls.push({ url, method, body: body && JSON.parse(body) });
      if (method === 'GET' && submittedAt !== undefined) {
        const poll = { atMs: performance.now() - submittedAt, hasSignal: Boolean(signal), aborted: false };
        signal?.addEventListener('abort', () => { poll.aborted = true; }, { once: true });
        polls.push(poll);
      }
      const response = replies.shift();
      if (!response) throw new Error('Unexpected network request');
      if (response.delayMs) await delay(response.delayMs, signal);
      if (response.blockMs) {
        const until = performance.now() + response.blockMs;
        while (performance.now() < until) {}
      }
      if (response.reject) throw new Error(response.reject);
      const result = new Response(JSON.stringify(response.body), { status: response.status ?? 200 });
      if (response.bodyDelayMs || response.bodyBlockMs || response.bodyReject) result.text = async () => {
        if (response.bodyDelayMs) await delay(response.bodyDelayMs, signal);
        if (response.bodyBlockMs) {
          const until = performance.now() + response.bodyBlockMs;
          while (performance.now() < until) {}
        }
        if (response.bodyReject) throw new Error(response.bodyReject);
        return JSON.stringify(response.body);
      };
      if (method === 'POST') submittedAt = performance.now();
      return result;
    };
    process.on('exit', () => {
      process.stderr.write('TEST_CALLS=' + JSON.stringify(calls) + '\\n');
      process.stderr.write('TEST_POLLING=' + JSON.stringify({ polls,
        elapsedMs: submittedAt === undefined ? 0 : performance.now() - submittedAt }) + '\\n');
    });
    require(process.argv[1]);
  `;
  try {
    const result = spawnSync(process.execPath, ["-e", script, cli, "+tool", ...args, "--api-key", "mock-key", ...(json ? ["--json"] : [])], {
      env: { ...process.env, HOME: home, USERPROFILE: home, THCLI_LANG: "en", THCLI_SITE: "cn", THCLI_ENV: "prod", THCLI_PROFILE: "contract-test", THCLI_TEST_REPLIES: JSON.stringify(replies) },
      encoding: "utf8",
      timeout: 8000,
    });
    assert.ifError(result.error);
    const captured = /^TEST_CALLS=(.*)$/m.exec(result.stderr);
    const capturedPolling = /^TEST_POLLING=(.*)$/m.exec(result.stderr);
    assert.ok(captured, result.stderr);
    assert.ok(capturedPolling, result.stderr);
    const calls = (JSON.parse(captured[1]!) as Array<{ url: string; method: string; body?: unknown }>)
      .map(({ url, ...call }) => ({ path: new URL(url).pathname, ...call }));
    const polling = JSON.parse(capturedPolling[1]!) as {
      elapsedMs: number;
      polls: Array<{ atMs: number; hasSignal: boolean; aborted: boolean }>;
    };
    return { status: result.status, stdout: result.stdout,
      stderr: result.stderr.replace(captured[0], "").replace(capturedPolling[0], ""), calls, polling };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const imageInput = "https://example.com/input.png";
const videoInput = "https://example.com/input.mp4";
const queued = { task_id: "sample/task%?", status: "queued", request_id: "rid-submit" };
const done = { task_id: queued.task_id, status: "completed", output: { file_url: "https://example.com/output.png" }, request_id: "rid-query" };

function assertSubmit(args: string[], route: string, body: unknown): void {
  const result = invokeTool(args, [{ body: queued }]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls, [{ method: "POST", path: `/v1/wand/tool/${route}`, body }]);
  assert.deepEqual(JSON.parse(result.stdout), queued);
  assert.match(result.stderr, /sample\/task%\?/);
}

function assertRejected(args: string[], message: RegExp): void {
  const result = invokeTool(args);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(result.calls, []);
  assert.match(result.stderr, message);
}

function assertWaitTimedOut(result: ReturnType<typeof invokeTool>, timeout = 1): void {
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout.trim(), "");
  assert.match(result.stderr, new RegExp(`Timed out after ${timeout}s`));
  assert.match(result.stderr, /sample\/task%\?/);
  assert.ok(result.polling.elapsedMs >= timeout * 1000 - 150, String(result.polling.elapsedMs));
  assert.ok(result.polling.elapsedMs < timeout * 1000 + 1000, String(result.polling.elapsedMs));
  assert.ok(result.polling.polls.every((poll) => poll.hasSignal && poll.aborted));
}

test("wait timeout caps sleep and prevents another query after the deadline", () => {
  const result = invokeTool(["image-repair", imageInput, "--wait", "--timeout", "1", "--interval", "3"], [
    { body: queued }, { body: { task_id: queued.task_id, status: "in_progress" } },
  ]);
  assertWaitTimedOut(result);
  assert.deepEqual(result.calls.map((call) => call.method), ["POST", "GET"]);
});

test("wait timeout aborts a slow query request", () => {
  const result = invokeTool(["image-repair", imageInput, "--wait", "--timeout", "1"], [
    { body: queued }, { body: done, delayMs: 3000 },
  ]);
  assertWaitTimedOut(result);
  assert.deepEqual(result.calls.map((call) => call.method), ["POST", "GET"]);
});

test("wait timeout aborts a slow response body", () => {
  const result = invokeTool(["image-repair", imageInput, "--wait", "--timeout", "1"], [
    { body: queued }, { body: done, bodyDelayMs: 3000 },
  ]);
  assertWaitTimedOut(result);
  assert.deepEqual(result.calls.map((call) => call.method), ["POST", "GET"]);
});

test("wait timeout rejects a completed response received after the deadline", () => {
  const result = invokeTool(["image-repair", imageInput, "--wait", "--timeout", "1"], [
    { body: queued }, { body: done, blockMs: 1100 },
  ]);
  assertWaitTimedOut(result);
  assert.deepEqual(result.calls.map((call) => call.method), ["POST", "GET"]);
});

test("wait timeout takes precedence over request and body errors after the deadline", () => {
  for (const response of [
    { blockMs: 1100, reject: "late connection error" },
    { body: done, bodyBlockMs: 1100, bodyReject: "late response body error" },
  ]) {
    const result = invokeTool(["image-repair", imageInput, "--wait", "--timeout", "1"], [{ body: queued }, response]);
    assertWaitTimedOut(result);
    assert.doesNotMatch(result.stderr, /late connection error|late response body error/);
    assert.deepEqual(result.calls.map((call) => call.method), ["POST", "GET"]);
  }
});

test("task-not-found grace does not extend the wait timeout", () => {
  const result = invokeTool(["image-repair", imageInput, "--wait", "--timeout", "1", "--interval", "3"], [
    { body: queued }, { status: 400, body: { error: { message: "task not found" } } },
  ]);
  assertWaitTimedOut(result);
  assert.match(result.stderr, /last status queued/);
  assert.doesNotMatch(result.stderr, /Request failed HTTP 400/);
  assert.deepEqual(result.calls.map((call) => call.method), ["POST", "GET"]);
});

test("wait timeout uses one deadline for consecutive queries", () => {
  const result = invokeTool(["image-repair", imageInput, "--wait", "--timeout", "2", "--interval", "1"], [
    { body: queued },
    { body: { task_id: queued.task_id, status: "in_progress" }, delayMs: 400 },
    { body: done, delayMs: 1500 },
  ]);
  assertWaitTimedOut(result, 2);
  assert.deepEqual(result.calls.map((call) => call.method), ["POST", "GET", "GET"]);
});

test("wait success clears its deadline timer", () => {
  const result = invokeTool(["image-repair", imageInput, "--wait", "--timeout", "1"], [
    { body: queued }, { body: done },
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), done);
  assert.ok(result.polling.elapsedMs < 800, String(result.polling.elapsedMs));
  assert.deepEqual(result.calls.map((call) => call.method), ["POST", "GET"]);
});

test("wait preserves network and HTTP errors that occur before the deadline", () => {
  for (const response of [{ reject: "connection lost" }, { status: 401, body: { error: { message: "bad key" } } }]) {
    const result = invokeTool(["image-repair", imageInput, "--wait", "--timeout", "1"], [{ body: queued }, response]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /connection lost|Request failed HTTP 401/);
    assert.doesNotMatch(result.stderr, /Timed out after/);
    assert.deepEqual(result.calls.map((call) => call.method), ["POST", "GET"]);
  }
});

test("wait timeout starts after successful submission", () => {
  const result = invokeTool(["image-repair", imageInput, "--wait", "--timeout", "1"], [
    { body: queued, delayMs: 1200 }, { body: done },
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), done);
  assert.ok(result.polling.elapsedMs < 800, String(result.polling.elapsedMs));
});

test("image erase alias submits and polls on the canonical route", () => {
  const result = invokeTool(["image-erase", imageInput, "--prompt", " remove a mark ", "--wait", "--media-name", "edited", "--class-id", "0"], [
    { body: queued }, { body: done },
  ]);
  assert.equal(result.status, 0, result.stderr);
  const route = "/v1/wand/tool/image-erase-1.0";
  assert.deepEqual(result.calls, [
    { method: "POST", path: route, body: { image_url: imageInput, prompt: "remove a mark", output_config: { media_name: "edited", class_id: 0 } } },
    { method: "GET", path: `${route}/tasks/sample%2Ftask%25%3F` },
  ]);
  assert.deepEqual(JSON.parse(result.stdout), done);
  const snapshot = invokeTool(["task", "image-erase", queued.task_id], [{ body: done }]);
  assert.equal(snapshot.status, 0, snapshot.stderr);
  assert.deepEqual(snapshot.calls, [result.calls[1]]);
  assertRejected(["task", "image-erase-1.0", ".."], /Invalid task_id/);
});

test("image submissions use version numbers, new routes and nested optional output_config", () => {
  for (const version of ["1.0-lite", "1.0-flash"]) {
    assertSubmit(["image-cutout", imageInput, "--version", version], "image-cutout", { image_url: imageInput, version });
  }
  for (const version of ["cutout-1.0-lite", "cutout-1.0-flash"]) {
    assertRejected(["image-cutout", imageInput, "--version", version], /--version.*invalid.*1\.0-lite.*1\.0-flash/);
  }
  assertSubmit(["image-repair", "https://example.com/a.png", "--expire-time", "2027-01-01T00:00:00Z"], "image-repair", { image_url: "https://example.com/a.png", output_config: { expire_time: "2027-01-01T00:00:00Z" } });
  assertSubmit(["image-beauty-1.0", imageInput, "--prompt", "Even out the lighting"], "image-beauty-1.0", { image_url: imageInput, prompt: "Even out the lighting" });
  assertSubmit(["image-super-resolution", imageInput, "--percent", "1.5", "--type", "fidelity_v2"], "image-super-resolution", { image_url: imageInput, percent: 1.5, type: "fidelity_v2" });
  assertRejected(["image-beauty-1.0", imageInput, "--prompt", " "], /--prompt needs a non-empty value/);
  assertRejected(["image-super-resolution", imageInput, "--long-side", "10241"], /--long-side.*out of range/);
});

test("image outpainting enforces the gateway dimension combinations", () => {
  assertSubmit(["image-outpainting", imageInput, "--width", "1280", "--aspect-ratio", "16:9"], "image-outpainting", { image_url: imageInput, width: 1280, aspect_ratio: "16:9" });
  assertRejected(["image-outpainting", imageInput, "--aspect-ratio", "16:9"], /Outpainting needs both/);
  assertRejected(["image-outpainting", imageInput, "--width", "2200", "--height", "2200"], /shorter edge.*2048/);
  assertRejected(["image-outpainting", imageInput, "--width", "128.5", "--height", "128"], /--width expects a safe integer/);
});

test("all video tools use the expected submission routes and parameters", () => {
  assertSubmit(["video-transcode", videoInput, "--container", "mp4", "--codec", "h264"], "video-transcode", { video_url: videoInput, container: "MP4", codec: "H264" });
  assertSubmit(["video-enhance-premium", videoInput, "--container", "MoV", "--codec", "h265", "--level", "Standard"], "video-enhance-premium", { video_url: videoInput, container: "MOV", codec: "H265", level: "Standard" });
  assertSubmit(["video-interpolate-frames", videoInput, "--container", "WEBM", "--codec", "av1", "--fps", "120"], "video-interpolate-frames", { video_url: videoInput, container: "WEBM", codec: "AV1", fps: 120 });
  assertSubmit(["video-enhance-color", videoInput, "--container", "mxf", "--codec", "H264_intra", "--level", "Strong"], "video-enhance-color", { video_url: videoInput, container: "MXF", codec: "H264_INTRA", level: "Strong" });
  assertSubmit(["video-erase", videoInput, "--version", "Premium"], "video-erase", { video_url: videoInput, version: "1.0-premium" });
  assertSubmit(["video-privacy-mask", videoInput, "--target", "FacePlate", "--effect", "Mosaic"], "video-privacy-mask", { video_url: videoInput, target: "FacePlate", effect: "Mosaic" });
  assertSubmit(["dubbing", videoInput, "--dst-language", "en"], "dubbing", { video_url: videoInput, dst_language: "en" });
  assertRejected(["video-transcode", videoInput, "--container", "AVI"], /--container.*invalid.*MP4.*MXF/);
  assertRejected(["video-transcode", videoInput, "--codec", "H266"], /--codec.*invalid.*H264.*H264_INTRA/);
  assertRejected(["video-interpolate-frames", videoInput, "--fps", "121"], /--fps.*out of range/);
});

test("video output container and codec combinations follow the full matrix", () => {
  const codecs = ["H264", "H265", "AV1", "VP8", "VP9", "MPEG2", "H264_INTRA"];
  const matrix = {
    MP4: ["H264", "H265", "AV1"],
    FLV: ["H264", "H265"],
    HLS: ["H264", "H265"],
    MOV: ["H264", "H265"],
    TS: ["H264", "H265"],
    WEBM: ["AV1", "VP8", "VP9"],
    MKV: ["H264", "H265", "AV1", "VP8", "VP9"],
    MXF: ["H264", "MPEG2", "H264_INTRA"],
  };
  for (const [container, allowed] of Object.entries(matrix)) {
    for (const codec of codecs) {
      const args = ["video-transcode", videoInput, "--container", container.toLowerCase(), "--codec", codec.toLowerCase()];
      if (allowed.includes(codec)) {
        assertSubmit(args, "video-transcode", { video_url: videoInput, container, codec });
      } else {
        assertRejected(args, new RegExp(`InvalidParameterValue\\.Codec: Container ${container} does not support ${codec};`));
      }
    }
  }
});

test("video output defaults stay server-side; codec validation assumes MP4 when the container is omitted", () => {
  assertSubmit(["video-transcode", videoInput], "video-transcode", { video_url: videoInput });
  assertSubmit(["video-transcode", videoInput, "--container", "webm"], "video-transcode", { video_url: videoInput, container: "WEBM" });
  assertSubmit(["video-transcode", videoInput, "--container", "mxf"], "video-transcode", { video_url: videoInput, container: "MXF" });
  assertSubmit(["video-transcode", videoInput, "--codec", "av1"], "video-transcode", { video_url: videoInput, codec: "AV1" });
  assertRejected(["video-transcode", videoInput, "--codec", "vp9"], /InvalidParameterValue\.Codec.*MP4.*VP9/);
});

test("all four video output tools preserve fractional and integer frame rate inputs", () => {
  for (const id of ["video-transcode", "video-enhance-premium", "video-interpolate-frames", "video-enhance-color"]) {
    for (const [fps, denominator] of [[30000, 1001], [60000, 1001], [1001, 1001], [120000, 1000], [30, 1]]) {
      assertSubmit([id, videoInput, "--fps", String(fps), "--fps-denominator", String(denominator)], id,
        { video_url: videoInput, fps, fps_denominator: denominator });
    }
    assertSubmit([id, videoInput, "--fps", "120"], id, { video_url: videoInput, fps: 120 });
  }
});

test("video frame rate validation checks the effective range before submitting", () => {
  for (const id of ["video-transcode", "video-enhance-premium", "video-interpolate-frames", "video-enhance-color"]) {
    assertRejected([id, videoInput, "--fps", "1", "--fps-denominator", "2"], /--fps.*out of range/);
    assertRejected([id, videoInput, "--fps", "120001", "--fps-denominator", "1000"], /--fps.*out of range/);
    assertRejected([id, videoInput, "--fps", "121"], /--fps.*out of range/);
    assertRejected([id, videoInput, "--fps-denominator", "1001"],
      id === "video-interpolate-frames" ? /required option.*--fps/ : /--fps-denominator requires --fps/);
  }
});

test("video frame rate numerator and denominator must be positive safe integers", () => {
  for (const value of ["0", "-1", "1.5", "NaN", "Infinity", "9007199254740992"]) {
    assertRejected(["video-transcode", videoInput, "--fps", value], /--fps.*(?:out of range|safe integer)/);
    assertRejected(["video-transcode", videoInput, "--fps", "30", "--fps-denominator", value],
      /--fps-denominator.*(?:out of range|safe integer)/);
  }
});

test("fractional frame rate options appear in Chinese and English help for all four tools", () => {
  for (const id of ["video-transcode", "video-enhance-premium", "video-interpolate-frames", "video-enhance-color"]) {
    for (const language of ["zh", "en"]) {
      const result = invokeTool([id, "--help", "--lang", language]);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.calls, []);
      const help = result.stdout.replace(/\s+/g, " ");
      assert.match(help, /--fps-denominator <n>/);
      assert.match(help, language === "zh" ? /实际帧率 \[1,120\]/ : /effective fps \[1,120\]/);
      assert.match(help, /--fps 30000 --fps-denominator 1001/);
    }
  }
});

test("dubbing accepts language codes and preserves regional suffixes", () => {
  for (const language of ["af", "ar-EG", "zh", "yue", "cmn", "ja", "pt-BR", "es-MX", "zu"]) {
    assertSubmit(["dubbing", videoInput, "--dst-language", language], "dubbing", { video_url: videoInput, dst_language: language });
  }
  assertRejected(["dubbing", videoInput], /required option.*--dst-language/);
  assertRejected(["dubbing", videoInput, "--dst-language", " "], /--dst-language needs a non-empty value/);
  assertRejected(["dubbing", videoInput, "--dst-language", "zz"], /--dst-language.*invalid/);
});

test("audio tools accept video inputs and validate output and track combinations", () => {
  assertSubmit(["audio-denoise", "--video-url", videoInput, "--container", "WAV", "--codec", "pcm16", "--sample-rate", "16000"], "audio-denoise", { video_url: videoInput, container: "wav", codec: "pcm16", sample_rate: 16000 });
  assertSubmit(["audio-separate", "https://example.com/a.mp3", "--video-url", videoInput, "--track", "Vocal", "--track", "Sound"], "audio-separate", { video_url: videoInput, track: ["Vocal", "Sound"] });
  assertRejected(["audio-separate", "--video-url", videoInput, "--track", "Vocal", "Background"], /cannot be combined/);
  assertRejected(["audio-separate", "--video-url", videoInput, "--track", "Sound", "--scene", "Music"], /does not support the Sound track/);
  assertRejected(["audio-denoise", "--video-url", videoInput, "--sample-rate", "16000"], /only supported in WAV/);
  assertRejected(["audio-denoise", "--video-url", videoInput, "--container", "mp3", "--codec", "aac"], /Container mp3 supports mp3/);
});

test("all 15 tools can query a task by their registered IDs", () => {
  const ids = allToolIds();
  assert.equal(ids.length, 15);
  for (const id of ids) {
    const result = invokeTool(["task", id, queued.task_id], [{ body: done }]);
    assert.equal(result.status, 0, `${id}: ${result.stderr}`);
    assert.deepEqual(result.calls, [{ method: "GET", path: `/v1/wand/tool/${id}/tasks/sample%2Ftask%25%3F` }]);
    assert.deepEqual(JSON.parse(result.stdout), done);
  }
});
