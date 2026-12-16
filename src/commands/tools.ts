import { Command } from "commander";
import type { Model, ModelChargingItem } from "tencentcloud-sdk-nodejs-tokenhub/tencentcloud/services/tokenhub/v20260322/tokenhub_models.js";

import { buildClient, type Client } from "../core/client.js";
import type { GlobalArgs } from "../core/credentials.js";
import { human, printAligned, printTable, splitCsv, summaryLine } from "../core/format.js";
import { t } from "../core/i18n.js";
import { emitJson, isJson } from "../core/output.js";
import { confirm } from "../core/prompt.js";

type CatalogClient = Pick<Client, "call">;
type Tool = Model & { ModelId: string; ModelType: "Tool"; SupportExperience?: boolean };
type Params = Record<string, unknown>;
type Options = Record<string, string | undefined>;
type BillingOptions = { yes?: boolean; dryRun?: boolean };

const PAGE_SIZE = 99;
const COMPARE_MAX = 4;

function describeTools(client: CatalogClient, params: Params = {}): Promise<Params> {
  // 正式环境的媒体工具目录由 Source 决定，不能仅按 ModelTypes 过滤。
  return client.call("DescribeModelList", { ...params, Source: "Tool", ModelTypes: ["Tool"] });
}

function rowsOf<T>(response: Params, key: string): T[] {
  const rows = response[key];
  return Array.isArray(rows) ? (rows as T[]) : [];
}

function isTool(model: Model): model is Tool {
  return model?.ModelType === "Tool" && typeof model.ModelId === "string" && model.ModelId.length > 0;
}

async function fetchPages<T>(request: (params: Params) => Promise<Params>, key: string): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const response = await request({ Limit: PAGE_SIZE, Offset: offset });
    const page = rowsOf<T>(response, key);
    rows.push(...page);
    if (page.length < PAGE_SIZE || rows.length >= Number(response["TotalCount"] ?? Infinity)) return rows;
  }
}

async function fetchTools(client: CatalogClient): Promise<Tool[]> {
  return (await fetchPages<Model>((params) => describeTools(client, params), "ModelSet")).filter(isTool);
}

function integer(value: string, flag: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(t("tools.opt.badInteger", { flag, min, max }));
  }
  return n;
}

function listParams(opts: Options): Params {
  if (opts.type !== undefined) {
    const types = splitCsv(opts.type);
    if (!types.length || types.some((type) => type !== "Tool")) throw new Error(t("tools.opt.badType"));
  }
  const params: Params = {};
  for (const [option, field] of [["ids", "ModelIds"], ["names", "ModelNames"], ["tags", "Tags"]] as const) {
    const raw = opts[option];
    if (raw === undefined) continue;
    const values = option === "ids" ? splitCsv(raw) : raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (values.length) params[field] = values;
  }
  if (opts.limit !== undefined) params["Limit"] = integer(opts.limit, "--limit", 1, 100);
  if (opts.offset !== undefined) params["Offset"] = integer(opts.offset, "--offset", 0);
  return params;
}

function chargingGroups(tool: Tool): Array<{ tier: string; items: ModelChargingItem[] }> {
  return (tool.ModelChargingInfo ?? []).map((group) => ({
    tier: [group.Name, group.Scenario].filter(Boolean).join(" · "),
    items: group.ChargingItems ?? [],
  }));
}

function priceLabel(item: ModelChargingItem): string {
  return item.DisplayName || item.PriceName || "-";
}

function priceText(item: ModelChargingItem): string {
  return `${item.Price ?? "-"} ${item.PriceUnit ?? ""}`.trimEnd();
}

async function listCommand(opts: Options, client: CatalogClient, pricing: boolean): Promise<void> {
  const params = listParams(opts);
  const response = await describeTools(client, params);
  const raw = rowsOf<Model>(response, "ModelSet");
  const tools = raw.filter(isTool);
  if (emitJson(raw.length === tools.length ? response : { ...response, ModelSet: tools })) return;

  if (pricing) {
    printTable(["TOOL_ID", "NAME", "PRICING"], tools.map((tool) => {
      const groups = chargingGroups(tool).filter(({ items }) => items.length).map(({ tier, items }) => {
        const prices = items.map((item) => `${priceLabel(item)}=${priceText(item)}`).join(" ");
        return tier ? `[${tier}] ${prices}` : prices;
      });
      return [tool.ModelId, tool.ModelName ?? "", groups.join(" ｜ ") || "-"];
    }));
  } else {
    printTable(["TOOL_ID", "NAME", "TYPE", "STATUS", "TAGS"], tools.map((tool) => [
      tool.ModelId, tool.ModelName ?? "", tool.ModelType, tool.Status ?? "", (tool.Tags ?? []).join(","),
    ]));
  }
  console.log(summaryLine(response["TotalCount"], tools.length, params["Offset"]));
}

async function getCommand(id: string, client: CatalogClient): Promise<void> {
  const response = await describeTools(client, { ModelIds: [id] });
  const tool = rowsOf<Model>(response, "ModelSet").find((model): model is Tool => isTool(model) && model.ModelId === id);
  if (emitJson(tool ?? null)) return;
  if (!tool) {
    console.log(t("tools.get.notFound", { id }));
    return;
  }

  const { ModelName: name, DisplayName: display, ModelSpec: spec } = tool;
  const rows: Array<[string, string]> = [
    [t("tools.label.id"), tool.ModelId],
    [t("models.label.name"), name && display && name !== display ? t("models.nameWithDisplay", { name, display }) : display || name || "-"],
    [t("models.label.type"), tool.ModelType],
    [t("models.label.brand"), `${tool.Brand || "-"} / ${tool.Provider || "-"}`],
    [t("models.label.status"), tool.Status ?? "-"],
    [t("models.label.tags"), tool.Tags?.join(",") || "-"],
  ];
  if (tool.Description) rows.push([t("models.label.description"), tool.Description]);
  if (spec) {
    const { ContextLength: context, MaxInputToken: maxInput, MaxOutputToken: maxOutput, TPM: tpm, QPM: qpm } = spec;
    if (context || maxInput || maxOutput || tpm || qpm) {
      rows.push([t("models.label.spec"), t("models.specValue", {
        context: context ?? "-", maxInput: maxInput ?? "-", maxOutput: maxOutput ?? "-", tpm: tpm ?? "-", qpm: qpm ?? "-",
      })]);
    }
    if (spec.Concurrency) rows.push([t("tools.label.concurrency"), spec.Concurrency]);
    if (spec.InputDescription) rows.push([t("tools.label.input"), spec.InputDescription]);
  }
  const groups = chargingGroups(tool).filter(({ items }) => items.length);
  if (groups.length) rows.push([t("models.label.pricing"), ""]);
  printAligned(rows);
  for (const { tier, items } of groups) {
    if (tier) console.log(`  [${tier}]`);
    for (const item of items) console.log(`${tier ? "    " : "  "}${priceLabel(item)}  ${priceText(item)}`);
  }
}

const SYNONYMS = [
  ["抠图", "去背景", "移除背景", "透明底", "换底", "cutout", "background removal"],
  ["扩图", "补画布", "换比例", "outpaint"],
  ["超分", "放大", "高清化", "upscale", "super-resolution"],
  ["画质增强", "画质", "视频增强", "enhance"],
  ["调色", "色彩增强", "enhance-color"],
  ["擦除", "去水印", "去字幕", "抹除", "erase"],
  ["转码", "压缩", "transcode", "compress"],
  ["插帧", "补帧", "interpolate"],
  ["打码", "隐私", "马赛克", "模糊人脸", "车牌", "privacy-mask"],
  ["配音", "视频翻译", "dubbing"],
  ["降噪", "denoise"],
  ["人声分离", "分离人声", "人声背景声分离", "separate"],
];

function toolText(tool: Tool): string {
  return [tool.ModelId, tool.ModelName, tool.DisplayName, tool.Summary, tool.Brand, ...(tool.Tags ?? [])].join(" ").toLowerCase();
}

function matchType(tool: Tool, type: string | undefined, text: string): boolean {
  if (!type || type === "Tool" || tool.Tags?.includes(type)) return true;
  const value = type.trim().toLowerCase();
  return SYNONYMS.some((terms) => terms.includes(value) && terms.some((term) => text.includes(term)));
}

function contextSize(value: string | undefined): number {
  const match = /^(\d+(?:\.\d+)?)([kmb])?$/i.exec(value?.trim() ?? "");
  if (!match) return 0;
  const scale = { k: 1e3, m: 1e6, b: 1e9 } as const;
  return Number(match[1]) * (scale[match[2]?.toLowerCase() as keyof typeof scale] ?? 1);
}

function primaryPrice(tool: Tool): { value: number; unit: string } | undefined {
  const items = chargingGroups(tool).flatMap(({ items }) => items)
    .filter((item) => item.Price?.trim() && Number.isFinite(Number(item.Price)));
  const preferred = ["Input", "TextInput", "ImageInput", "VideoInput", "Token"];
  const item = preferred.map((name) => items.find((entry) => entry.PriceName === name)).find(Boolean) ?? items[0];
  return item ? { value: Number(item.Price), unit: item.PriceUnit ?? "" } : undefined;
}

async function searchCommand(query: string | undefined, opts: Options & { freeTrial?: boolean; experience?: boolean }, client: CatalogClient): Promise<void> {
  const input = query?.trim().toLowerCase() ?? "";
  const tokens = [...new Set(input.match(/[a-z0-9][a-z0-9-]+|[\p{Script=Han}]+/gu) ?? [])];
  const terms = SYNONYMS.flatMap((group) => {
    const matched = group.find((word) => input.includes(word));
    return matched ? [{ matched, group }] : [];
  });
  const wantFree = /免费|试用|\bfree\b/.test(input);
  const wantExperience = /体验|try-out/.test(input);
  const wantCheap = /便宜|低价|省钱|cheap/.test(input);
  const limit = integer(opts.limit ?? "10", "--limit", 1);
  const maxPrice = opts.maxInputPrice === undefined ? undefined : Number(opts.maxInputPrice);
  if (maxPrice !== undefined && (!opts.maxInputPrice?.trim() || !Number.isFinite(maxPrice) || maxPrice < 0)) {
    throw new Error(t("tools.search.badPrice"));
  }

  const ranked = (await fetchTools(client)).flatMap((tool) => {
    if (opts.status && tool.Status !== opts.status) return [];
    if (opts.brand && tool.Brand !== opts.brand) return [];
    if (opts.freeTrial && !tool.FreeTrialInfo) return [];
    if (opts.experience && !tool.SupportExperience) return [];
    if (opts.minContext !== undefined && contextSize(tool.ModelSpec?.ContextLength) < contextSize(opts.minContext)) return [];

    const text = toolText(tool);
    if (!matchType(tool, opts.type, text)) return [];
    const price = primaryPrice(tool);
    if (maxPrice !== undefined && (!price || price.value > maxPrice)) return [];
    const matchedTerms = terms.filter(({ group }) => group.some((word) => text.includes(word)));
    const matchedTokens = tokens.filter((token) => text.includes(token));
    const reasons = new Set([...matchedTerms.map(({ matched }) => matched), ...matchedTokens]);
    let score = matchedTerms.length * 10 + matchedTokens.length * 5;
    if (input === tool.ModelId.toLowerCase()) score += 100;
    if (wantFree && tool.FreeTrialInfo) {
      score += 3;
      reasons.add(t("models.search.reasonFree"));
    }
    if (wantExperience && tool.SupportExperience) {
      score += 3;
      reasons.add(t("models.search.reasonExperience"));
    }
    if (input && score === 0 && !(wantCheap && price && !terms.length)) return [];
    if (terms.length && !matchedTerms.length && input !== tool.ModelId.toLowerCase()) return [];
    if (wantCheap && !price) return [];
    return [{ tool, score, price, reasons: [...reasons] }];
  });
  // 只有单价单位一致时才用价格排序。
  const priceComparable = wantCheap && new Set(ranked.map(({ price }) => price?.unit)).size === 1;
  ranked.sort((a, b) => b.score - a.score || (priceComparable ? (a.price?.value ?? 0) - (b.price?.value ?? 0) : 0)
    || (a.tool.RecommendWeight ?? 0) - (b.tool.RecommendWeight ?? 0));
  const top = ranked.slice(0, limit);
  if (emitJson({ Total: ranked.length, Models: top.map(({ tool, score, reasons }) => ({
    ...tool, MatchScore: score, MatchReasons: reasons,
  })) })) return;
  if (!top.length) {
    console.log(t("tools.search.noMatch"));
    return;
  }
  console.log(t("models.search.foundQuery", { found: ranked.length, shown: top.length }));
  printTable(["#", "TOOL_ID", "BRAND", "TYPE", t("models.compare.row.context"), t("tools.search.col.price"), t("models.search.col.matched")],
    top.map(({ tool, price, reasons }, i) => [String(i + 1), tool.ModelId, tool.Brand ?? "-", tool.ModelType,
      tool.ModelSpec?.ContextLength ?? "-", price ? `${price.value} ${price.unit}`.trimEnd() : "-", reasons.join("、") || "-"]));
  if (input) console.log(t("tools.search.footer"));
}

async function compareCommand(target: string | undefined, client: CatalogClient): Promise<void> {
  const ids = splitCsv(target ?? "");
  if (!ids.length) {
    console.log(t("tools.compare.needIds"));
    return;
  }
  if (ids.length > COMPARE_MAX) {
    console.log(t("tools.compare.tooMany", { max: COMPARE_MAX, count: ids.length }));
    return;
  }
  const response = await describeTools(client, { ModelIds: [...new Set(ids)] });
  const byId = new Map(rowsOf<Model>(response, "ModelSet").filter(isTool).map((tool) => [tool.ModelId, tool]));
  const found = ids.map((id) => byId.get(id)).filter((tool): tool is Tool => tool !== undefined);
  const missing = ids.filter((id) => !byId.has(id));
  if (emitJson({ Models: found, NotFound: missing })) return;
  if (missing.length) console.log(t("models.compare.notFound", { names: missing.join(", ") }));
  if (!found.length) {
    console.log(t("tools.compare.noneFound"));
    return;
  }

  const fields: Array<[string, (tool: Tool) => string | undefined]> = [
    [t("models.compare.row.name"), (tool) => tool.ModelName],
    [t("models.compare.row.type"), (tool) => tool.ModelType],
    [t("models.compare.row.brand"), (tool) => tool.Brand],
    [t("models.compare.row.status"), (tool) => tool.Status],
    [t("models.compare.row.context"), (tool) => tool.ModelSpec?.ContextLength],
    [t("models.compare.row.maxInput"), (tool) => tool.ModelSpec?.MaxInputToken],
    [t("models.compare.row.maxOutput"), (tool) => tool.ModelSpec?.MaxOutputToken],
    [t("models.compare.row.tpm"), (tool) => tool.ModelSpec?.TPM],
    [t("models.compare.row.qpm"), (tool) => tool.ModelSpec?.QPM],
    [t("tools.label.concurrency"), (tool) => tool.ModelSpec?.Concurrency],
    [t("models.compare.row.freeTrial"), ({ FreeTrialInfo: info }) => info && t("models.compare.freeTrialValue", {
      size: human(Number(info.CapacitySize ?? 0)), unit: info.Unit ?? "", days: info.ValidityDays ?? "-",
    })],
    [t("models.compare.row.tags"), (tool) => tool.Tags?.join(",")],
  ];
  const rows = fields.map(([label, read]) => [label, ...found.map((tool) => read(tool) || "-")]);
  const prices = found.map((tool) => new Map(chargingGroups(tool).flatMap(({ tier, items }) => items.map((item) => [
    tier ? `${priceLabel(item)} [${tier}]` : priceLabel(item), priceText(item),
  ] as const))));
  const labels = new Set(prices.flatMap((price) => [...price.keys()]));
  for (const label of labels) rows.push([label, ...prices.map((price) => price.get(label) ?? "-")]);
  printTable(["", ...found.map((tool) => tool.ModelId)], rows);
}

function report(key: string, params?: Params): void {
  if (isJson()) console.error(t(key, params));
  else console.log(t(key, params));
}

async function resolveTargets(client: CatalogClient, target: string, all: boolean): Promise<Tool[]> {
  const byId = new Map((await fetchTools(client)).map((tool) => [tool.ModelId, tool]));
  if (all) return [...byId.values()];
  const requested = [...new Set(splitCsv(target))];
  const unknown = requested.filter((id) => !byId.has(id));
  if (unknown.length) report("tools.target.unknown", { names: unknown.join(", ") });
  return requested.map((id) => byId.get(id)).filter((tool): tool is Tool => tool !== undefined);
}

async function confirmPlan(action: "free" | "activate", ids: string[], opts: BillingOptions): Promise<boolean> {
  if (!ids.length) {
    report(`tools.${action}.nothing`);
    return false;
  }
  const names = ids.length > 6 ? t("common.andMore", { head: ids.slice(0, 6).join(", "), count: ids.length }) : ids.join(", ");
  report(`tools.${action}.plan`, { count: ids.length, names });
  if (action === "activate") report("models.activate.billingWarn");
  if (opts.dryRun) {
    if (!emitJson({ ModelIds: ids, DryRun: true })) report("billing.dryRun");
    return false;
  }
  if (!(await confirm(t("billing.confirmPrompt"), opts.yes))) {
    report("billing.aborted");
    return false;
  }
  return true;
}

async function freeCommand(target: string | undefined, opts: BillingOptions, client: CatalogClient): Promise<void> {
  if (!target?.trim()) {
    report("tools.free.noTarget");
    return;
  }
  const all = target.trim().toLowerCase() === "all";
  const tools = await resolveTargets(client, target, all);
  const unavailable = tools.filter((tool) => !tool.FreeTrialInfo).map((tool) => tool.ModelId);
  if (!all && unavailable.length) report("models.free.noFreePackage", { names: unavailable.join(", ") });
  const ids = tools.filter((tool) => tool.FreeTrialInfo).map((tool) => tool.ModelId);
  if (!(await confirmPlan("free", ids, opts))) return;

  const failures: Array<{ model: string; reason: string }> = [];
  for (const id of ids) {
    try {
      await client.call("CreateFreeTrialPackage", { ModelIds: [id] });
    } catch (error) {
      failures.push({ model: id, reason: (error as Error).message });
    }
  }
  const ok = ids.length - failures.length;
  if (emitJson({ Requested: ids.length, Succeeded: ok, Failures: failures })) return;
  if (failures.length) {
    report("models.free.partial", { ok, failed: failures.length });
    for (const failure of failures) report("models.free.itemFail", failure);
  } else {
    report("tools.free.ok", { count: ok });
  }
}

async function activateCommand(target: string | undefined, opts: BillingOptions, client: CatalogClient): Promise<void> {
  if (!target?.trim()) {
    report("tools.activate.noTarget");
    return;
  }
  const all = target.trim().toLowerCase() === "all";
  let ids = (await resolveTargets(client, target, all)).map((tool) => tool.ModelId);
  if (all && ids.length) {
    const endpoints = await fetchPages<{ ModelId?: string; PaymentEnabled?: boolean }>(
      (params) => client.call("DescribeModelEndpointList", params), "ModelEndpointSet",
    );
    const disabled = new Map<string, boolean>();
    const allowed = new Set(ids);
    for (const { ModelId, PaymentEnabled } of endpoints) {
      if (ModelId && allowed.has(ModelId)) {
        disabled.set(ModelId, (disabled.get(ModelId) ?? true) && PaymentEnabled === false);
      }
    }
    ids = ids.filter((id) => disabled.get(id) === true);
  }
  if (!(await confirmPlan("activate", ids, opts))) return;
  const response = await client.call("ModifyPaymentStateBatch", { ModelIds: ids, PaymentEnabled: true });
  if (emitJson({ ...response, ModelIds: ids })) return;
  report("tools.activate.ok", { count: ids.length });
}

export function registerToolCatalogCommands(
  program: Command,
  getGlobals: () => GlobalArgs,
  createClient: (args: GlobalArgs) => CatalogClient = buildClient,
): void {
  const tools = program.command("tools").description(t("group.tools.desc"));
  const client = (): CatalogClient => createClient(getGlobals());
  const filters = (cmd: Command): Command => cmd
    .option("--type <types>", t("tools.opt.type"))
    .option("--ids <ids>", t("tools.opt.ids"))
    .option("--names <names>", t("tools.opt.names"))
    .option("--tags <tags>", t("models.opt.tags"))
    .option("--limit <n>", t("opt.limit"))
    .option("--offset <n>", t("opt.offset"));

  filters(tools.command("list").description(t("tools.list.desc")))
    .action((opts: Options) => listCommand(opts, client(), false));
  tools.command("get").description(t("tools.get.desc"))
    .requiredOption("--id <id>", t("tools.label.id"))
    .action((opts: { id: string }) => getCommand(opts.id, client()));
  filters(tools.command("pricing").description(t("tools.pricing.desc")))
    .action((opts: Options) => listCommand(opts, client(), true));
  tools.command("search").description(t("tools.search.desc"))
    .argument("[query]", t("tools.search.arg"))
    .option("--type <type>", t("tools.search.opt.type"))
    .option("--brand <brand>", t("tools.search.opt.brand"))
    .option("--status <status>", t("models.search.opt.status"))
    .option("--min-context <n>", t("models.search.opt.minContext"))
    .option("--max-input-price <n>", t("tools.search.opt.maxInputPrice"))
    .option("--free-trial", t("models.search.opt.freeTrial"))
    .option("--experience", t("models.search.opt.experience"))
    .option("--limit <n>", t("opt.limit"), "10")
    .action((query, opts) => searchCommand(query, opts, client()));
  tools.command("compare").description(t("tools.compare.desc"))
    .argument("[tools]", t("tools.compare.arg"))
    .action((target: string | undefined) => compareCommand(target, client()));
  for (const [action, run] of [["free", freeCommand], ["activate", activateCommand]] as const) {
    tools.command(action).description(t(`tools.${action}.desc`))
      .argument("[tools]", t(`tools.${action}.arg`))
      .option("--yes", t("opt.yes"))
      .option("--dry-run", t("opt.dryRun"))
      .action((target: string | undefined, opts: BillingOptions) => run(target, opts, client()));
  }
}
