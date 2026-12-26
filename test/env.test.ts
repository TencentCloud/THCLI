/**
 * 环境解析与注入测试。
 *
 * 代码只内置 prod，其余环境由用户在 ~/.thcli/config.json 里声明（私有网络地址、集群 IP
 * 这类基础设施信息不进仓库——src/ 会被 bundle 进 dist/main.cjs 随包公开）。所以这里
 * 测的不是"内置了哪几个环境"，而是**用户配置能否被正确加载并生效**：那条链路断了，
 * 自建的测试环境会静默回落到 prod，拿测试凭证打生产、报错还看不出根因。
 *
 * EnvConfig 各字段里最容易回归的是 routeByUserId：缺了会让非广州地域全部返回
 * InternalError（那个报错完全看不出根因），多注入到正式环境又是无谓的账号信息外泄，
 * 两个方向都得钉住。
 *
 * config.ts 的配置是模块级缓存、同进程内无法重载，因此走子进程 + 临时 HOME
 * （与 settings.test.ts 同一套路）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  allowedEnvs,
  apiEndpointOf,
  allowedRegions,
  chatHostOf,
  cloudApiHostOf,
  cloudRegionArea,
  DEFAULT_ENV,
  deepMerge,
  envConfigOf,
  cloudApiHostIpOf,
  insecureTlsOf,
} from "../src/core/config.js";
import { resolveEnv } from "../src/core/credentials.js";

const CLI = path.join(process.cwd(), "dist", "main.cjs");
let home: string;

// 本进程内直接调 loadConfig() 的用例（下方 describe("内置环境") 等）必须与本机真实
// ~/.thcli/config.json 隔离——否则"只内置 prod"会被用户本地声明的环境顶翻。把
// THCLI_CONFIG 指到一个不存在的文件，loadConfig 读不到就只剩内置 DEFAULT_CONFIG。
// 子进程（run()）不继承这个变量，仍用它自己临时 HOME 下的 config.json。
process.env["THCLI_CONFIG"] = path.join(os.tmpdir(), "thcli-no-such-config.json");

/**
 * 一份自定义环境配置。刻意用文档示例网段（RFC 5737 的 203.0.113.0/24）而不是
 * 真实集群 IP——测试文件同样会随开源公开。
 */
const USER_CONFIG = {
  envs: {
    staging: {
      apiEndpoint: "tokenhub.staging.example.com",
      cloudApiInfix: "staging.",
      cloudApiHostIp: "203.0.113.10",
      chatHostPrefix: "staging-",
      routeByUserId: true,
      insecureTls: true,
    },
  },
};

/** 在隔离 HOME 下跑 CLI，可选写入一份用户配置 */
function run(args: string[], config?: unknown): string {
  if (config !== undefined) {
    fs.writeFileSync(
      path.join(home, ".thcli", "config.json"),
      JSON.stringify(config, null, 2),
    );
  }
  try {
    // 子进程用自己的临时 HOME 下的 config.json，不能继承父进程为隔离设的 THCLI_CONFIG
    const childEnv: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, THCLI_LANG: "" };
    delete childEnv["THCLI_CONFIG"];
    return execFileSync("node", [CLI, ...args], {
      encoding: "utf8",
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    });
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    return `${e.stdout ?? ""}${e.stderr ?? ""}`;
  }
}

/** 「内置环境」这组断言在隔离子进程里的求值结果 */
interface Builtin {
  envs: string[];
  defaultEnv: string;
  defaultEnvConfig: Record<string, unknown>;
  unknownEnvConfig: Record<string, unknown>;
  unknownHostIp: string | undefined;
  prod: { apiEndpoint?: string; chatHostPrefix?: string; routeByUserId?: boolean };
  prodEndpoint: string | undefined;
  camHost: string;
  monitorHost: string;
}

/**
 * 在「没有 config.json 的临时 HOME」的子进程里读取内置配置。
 *
 * 本测试进程 import config 模块时，就已经读过开发机真实的 ~/.thcli/config.json（模块级
 * 缓存，同进程无法重载）。直接在本进程断言「只内置 prod」，测到的是开发机的本地配置
 * 而不是代码：本机只要声明过自定义环境，这条就会失败，并连带卡住 npm publish 的
 * prepublishOnly。
 */
function readBuiltin(): Builtin {
  const config = pathToFileURL(path.join(process.cwd(), "dist-test", "src", "core", "config.js")).href;
  const script = `
    import(process.argv[1]).then((m) => process.stdout.write(JSON.stringify({
      envs: m.allowedEnvs(),
      defaultEnv: m.DEFAULT_ENV,
      defaultEnvConfig: m.envConfigOf(m.DEFAULT_ENV),
      unknownEnvConfig: m.envConfigOf("nope"),
      unknownHostIp: m.cloudApiHostIpOf("nope"),
      prod: m.envConfigOf("prod"),
      prodEndpoint: m.apiEndpointOf("prod"),
      camHost: m.cloudApiHostOf("prod", "cam"),
      monitorHost: m.cloudApiHostOf("prod", "monitor"),
    })));
  `;
  // 不继承 THCLI_* / TENCENTCLOUD_*：这些变量能在子进程里盖过内置配置
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(THCLI_|TENCENTCLOUD_)/.test(key)));
  const out = execFileSync(process.execPath, ["-e", script, config], {
    encoding: "utf8",
    env: { ...env, HOME: home, USERPROFILE: home },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  });
  return JSON.parse(out) as Builtin;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "thcli-env-test-"));
  fs.mkdirSync(path.join(home, ".thcli"), { recursive: true });
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  delete process.env["THCLI_ENV"];
  delete process.env["THCLI_USER_ID"];
  delete process.env["THCLI_API_ENDPOINT"];
});

describe("内置环境", () => {
  // 首次用到时在隔离 HOME 的子进程里求值一次，组内复用（此时 beforeEach 已建好临时 HOME）
  let builtin: Builtin | undefined;
  const b = (): Builtin => (builtin ??= readBuiltin());

  it("只内置 prod —— 其余环境是用户配置的事，不进仓库", () => {
    assert.deepEqual(b().envs, ["prod"]);
    assert.equal(b().defaultEnv, "prod");
  });

  it("prod 不换 endpoint、不加前缀、不带账号头", () => {
    // apiEndpoint 为 undefined 表示交给 SDK 用内置正式地址，而不是传空串
    assert.equal(b().prodEndpoint, undefined);
    assert.ok(!b().prod.chatHostPrefix);
    assert.ok(!b().prod.routeByUserId);
  });

  it("prod 的其它云产品 host 不带中缀", () => {
    assert.equal(b().camHost, "cam.tencentcloudapi.com");
    assert.equal(b().monitorHost, "monitor.tencentcloudapi.com");
  });

  it("未知环境按缺省环境处理，不抛错", () => {
    assert.deepEqual(b().unknownEnvConfig, b().defaultEnvConfig);
    assert.equal(b().unknownHostIp, undefined);
  });
});

describe("用户配置定义的环境", () => {
  it("config.json 里声明的环境会出现在 env list 里", () => {
    const out = run(["env", "list"], USER_CONFIG);
    assert.match(out, /prod/);
    assert.match(out, /staging/, `staging 未被加载：\n${out}`);
    assert.match(out, /tokenhub\.staging\.example\.com/);
  });

  it("没有 config.json 时只有 prod —— 这正是「测试环境突然连不上」的样子", () => {
    const out = run(["env", "list"]);
    assert.match(out, /prod/);
    assert.doesNotMatch(out, /staging/);
  });

  it("切到未声明的环境会被拒绝，并提示去 config.json 配", () => {
    const out = run(["env", "use", "--name", "staging"]);
    assert.match(out, /staging/);
    assert.match(out, /config\.json/, `缺少配置引导，用户只会看到"不支持的环境"：\n${out}`);
  });

  it("切过去之后各字段生效：endpoint / 云产品中缀", () => {
    // env current 显示的是**当前生效**环境，所以要先切过去，否则只会看到 prod
    run(["env", "use", "--name", "staging"], USER_CONFIG);
    const out = run(["env", "current"]);
    assert.match(out, /staging/, `未切到 staging：\n${out}`);
    assert.match(out, /tokenhub\.staging\.example\.com/, `apiEndpoint 未生效：\n${out}`);
    assert.match(out, /cam\.staging\./, `cloudApiInfix 未生效：\n${out}`);
  });

  it("deepMerge 是局部覆盖：只声明一个环境不会顶掉内置的 prod", () => {
    const out = run(["env", "list"], USER_CONFIG);
    assert.match(out, /prod/, `内置 prod 被用户配置顶掉了：\n${out}`);
  });
});

describe("数据面 host 的四地域 × 两环境矩阵", () => {
  // 主域由站点决定（tencentmaas / tencentcloudmaas）、-intl 由地域决定，两维独立
  // ——「国内广州」与「国际广州」是不同的 host，曾因 intl 照抄 cn 的值而全错。
  const MATRIX: Array<[string, string, string]> = [
    ["cn", "gz", "tokenhub.tencentmaas.com"],
    ["cn", "sg", "tokenhub-intl.tencentmaas.com"],
    ["intl", "gz", "tokenhub.tencentcloudmaas.com"],
    ["intl", "sg", "tokenhub-intl.tencentcloudmaas.com"],
  ];

  for (const [site, region, prod] of MATRIX) {
    it(`${site}/${region} 的 prod host`, () => {
      assert.equal(chatHostOf(site, region, "prod"), prod);
    });
  }

  it("两站的同名地域 host 不同（主域随站点变）", () => {
    assert.notEqual(chatHostOf("cn", "gz", "prod"), chatHostOf("intl", "gz", "prod"));
  });

  it("省略 env 参数时按 prod 处理", () => {
    assert.equal(chatHostOf("cn", "gz"), chatHostOf("cn", "gz", "prod"));
  });

  it("intl 只有 gz/sg 两个地域（ae 是未经验证的占位，已移除）", () => {
    assert.deepEqual(allowedRegions("intl"), ["gz", "sg"]);
  });
});

describe("env 的解析优先级", () => {
  it("环境变量 > settings.json / 缺省", () => {
    process.env["THCLI_ENV"] = "whatever";
    assert.equal(resolveEnv(), "whatever");
  });

  it("不收命令行参数——环境是会话级状态，避免单条命令跨环境用错凭证", () => {
    // 签名上就不接受参数，这里用类型层面的调用形式钉住：传参会编译不过
    assert.equal(resolveEnv.length, 0);
  });

  it("THCLI_API_ENDPOINT 能盖过环境自带的 endpoint", () => {
    process.env["THCLI_API_ENDPOINT"] = "custom.example.com";
    // 连 prod 也能被指走，便于临时打到别的网关排查
    assert.equal(apiEndpointOf("prod"), "custom.example.com");
    assert.equal(apiEndpointOf("nope"), "custom.example.com");
  });
});

describe("跳过 TLS 校验的边界", () => {
  // 这是安全不变量，不能因为"配置里写了"就放开：一旦生产也能跳过证书校验，
  // 中间人就能截获 access_token
  it("prod 永远不跳过", () => {
    assert.equal(insecureTlsOf("prod"), false);
  });

  it("未知环境按 prod 处理，也不跳过", () => {
    assert.equal(insecureTlsOf("nope"), false);
  });

  it("用户配置就算给 prod 写了 insecureTls 也无效", () => {
    // 用户配置能新增环境，但不能放开正式环境的证书校验——insecureTlsOf 对
    // DEFAULT_ENV 无条件返回 false，这条比配置优先级更硬
    const out = run(["env", "current"], { envs: { prod: { insecureTls: true } } });
    assert.doesNotMatch(out, /跳过 TLS|skips TLS/, `prod 的 TLS 校验被配置放开了：\n${out}`);
  });
});

describe("诊断地域（doctor model --region → 数据面 area）", () => {
  it("ap-guangzhou→gz、ap-singapore→sg；未传 / 未知地域回 gz", () => {
    assert.equal(cloudRegionArea("ap-guangzhou"), "gz");
    assert.equal(cloudRegionArea("ap-singapore"), "sg");
    assert.equal(cloudRegionArea(undefined), "gz");
    assert.equal(cloudRegionArea("ap-shanghai"), "gz");
  });
});

describe("deepMerge", () => {
  it("深合并对象、整体替换数组、override 为 undefined 时保留 base", () => {
    assert.deepEqual(deepMerge({ a: 1 }, undefined), { a: 1 });
    assert.deepEqual(deepMerge({ a: { x: 1, y: 2 }, l: [1] }, { a: { y: 3 }, l: [2] }), { a: { x: 1, y: 3 }, l: [2] });
  });

  it("跳过原型链键名", () => {
    const merged = deepMerge({ a: 1 } as Record<string, unknown>, JSON.parse('{"__proto__":{"polluted":1},"b":2}'));
    assert.deepEqual(merged, { a: 1, b: 2 });
    assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
  });
});
