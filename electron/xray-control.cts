import { xrayZapretRules } from "./zapret-routing.cjs";
import type { ZapretMode } from "../src/shared/api/contracts";
import {
  counter,
  emptyTraffic,
  serverLabel,
  type CoreSample,
} from "./monitor-sources.cjs";
import { isDeepStrictEqual as equal } from "node:util";
import {
  currentPool,
  runtimeRouting,
  type XrayConfig,
} from "./xray-config.cjs";
import { NetworkError } from "./errors";
import type { XrayStatus } from "../src/shared/api/contracts";

export type Call = (
  command: string,
  args?: string[],
  input?: object,
  signal?: AbortSignal,
) => Promise<string>;
function responseObject(output: string) {
  try {
    const value = JSON.parse(output);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value;
  } catch {
    /* CLI diagnostics can contain provider credentials. */
  }
  throw new NetworkError("config", "Некорректный ответ API Xray");
}
function records(output: string, field: string): Record<string, unknown>[] {
  const values = responseObject(output)[field] ?? [];
  if (
    !Array.isArray(values) ||
    !values.every((v) => v && typeof v === "object")
  )
    throw new NetworkError("config", "Некорректный ответ API Xray");
  return values;
}
export class XrayControl {
  private zapretMode: ZapretMode = "off";
  constructor(
    private current: XrayConfig,
    private call: Call,
  ) {}
  private async outbounds(signal?: AbortSignal) {
    return records(
      await this.call("lso", [], undefined, signal),
      "outbounds",
    ).map((o) => String(o.tag));
  }
  private async ruleTags(signal?: AbortSignal) {
    return records(
      await this.call("lsrules", [], undefined, signal),
      "rules",
    ).map((r) => String(r.ruleTag));
  }
  private get selection() {
    return this.current.routing.balancers.find((b) => b.tag === currentPool);
  }
  get switchIds() {
    return (
      this.selection?.selector.map((tag) => tag.slice("node-".length)) ?? []
    );
  }
  async select(id: string, signal: AbortSignal) {
    if (!this.switchIds.includes(id))
      throw new NetworkError(
        "config",
        "Сервер недоступен в текущей сессии Xray",
      );
    await this.call("bo", ["-b", currentPool, "node-" + id], undefined, signal);
  }
  async selected(signal: AbortSignal) {
    const pool = this.selection;
    const { balancer } = responseObject(
      await this.call("bi", ["-json", currentPool], undefined, signal),
    );
    const defaults = balancer?.principleTarget?.tag;
    const tag =
      balancer?.override?.target ??
      (Array.isArray(defaults) && defaults.length === 1 ? defaults[0] : null);
    if (!pool || typeof tag !== "string" || !pool.selector.includes(tag))
      throw new NetworkError("config", "Xray не подтвердил выбранный выход");
    // adrules replaces balancers too. Make the confirmed target the sole
    // runtime default for the next table swap, including Zapret and undo.
    pool.selector = [tag, ...pool.selector.filter((member) => member !== tag)];
    return tag.slice("node-".length);
  }
  private async pools() {
    const pools: XrayStatus["pools"] = [];
    for (const b of this.current.routing.balancers) {
      if (b.tag === currentPool) continue;
      const response = responseObject(await this.call("bi", ["-json", b.tag]));
      const members = this.current.outbounds
        .filter((o) => b.selector.some((s) => o.tag.startsWith(s)))
        .map((o) => o.tag);
      pools.push({
        tag: b.tag,
        members,
        override: (response.balancer?.override?.target as string) || null,
      });
    }
    return pools;
  }
  async sample(
    signal: AbortSignal,
    names: ReadonlyMap<string, string>,
  ): Promise<CoreSample> {
    const stats = records(
      await this.call("statsquery", [], undefined, signal),
      "stat",
    );
    const total = emptyTraffic();
    const outbounds: NonNullable<CoreSample["outbounds"]> = new Map();
    const exits = new Map(this.current.outbounds.map((o) => [o.tag, o]));
    for (const stat of stats) {
      if (typeof stat.name !== "string") continue;
      const match =
        /^(inbound|outbound)>>>(.+)>>>traffic>>>(downlink|uplink)$/.exec(
          stat.name,
        );
      if (!match) continue;
      const [, scope, tag, direction] = match;
      const field = direction === "downlink" ? "download" : "upload";
      // Protobuf JSON omits the default zero on an existing Stat message.
      const bytes = counter(stat.value === undefined ? 0 : stat.value);
      if (scope === "inbound" && tag === "tun") total[field] = bytes;
      const out = exits.get(tag);
      if (scope !== "outbound" || !out) continue;
      const { protocol } = out;
      const direct = protocol === "freedom" || protocol === "direct";
      if (
        protocol === "blackhole" ||
        protocol === "block" ||
        protocol === "dns"
      )
        continue;
      const config = out.settings ?? {};
      const endpoints = config.servers ?? config.vnext ?? [config];
      const endpoint =
        Array.isArray(endpoints) && endpoints.length === 1
          ? endpoints[0]
          : null;
      const server =
        !direct &&
        typeof endpoint?.address === "string" &&
        Number.isInteger(endpoint.port)
          ? serverLabel(names.get(tag), endpoint.address, endpoint.port)
          : "";
      const item = outbounds.get(tag) ?? {
        bytes: emptyTraffic(),
        route: direct ? "Напрямую" : "VPN",
        server,
      };
      item.bytes[field] = bytes;
      outbounds.set(tag, item);
    }
    return { total, rows: null, outbounds };
  }
  async status(): Promise<XrayStatus> {
    const [stats, rules, outbounds, pools] = await Promise.all([
      this.call("statsquery", ["-pattern", "inbound>>>tun>>>traffic>>>"]),
      this.ruleTags(),
      this.outbounds(),
      this.pools(),
    ]);
    const counters = records(stats, "stat");
    const count = (direction: string) => {
      const s = counters.find(
        (s) => s.name === "inbound>>>tun>>>traffic>>>" + direction,
      );
      if (!s) return null;
      const n = Number(s.value ?? 0);
      return Number.isSafeInteger(n) && n >= 0 ? n : null;
    };
    return {
      upload: count("uplink"),
      download: count("downlink"),
      rules,
      outbounds,
      pools,
    };
  }
  async balance(pool: string, target: string | null) {
    const b = this.current.routing.balancers.find((b) => b.tag === pool);
    if (
      !b ||
      pool === currentPool ||
      (target !== null &&
        !this.current.outbounds.some(
          (o) =>
            o.tag === target &&
            b.selector.some((prefix) => target.startsWith(prefix)),
        ))
    )
      throw new NetworkError(
        "config",
        "Выход не входит в этот балансировщик Xray",
      );
    await this.call("bo", ["-b", pool, target ?? "-r"]);
  }
  // The core builds the complete ordered rule table before atomically swapping
  // it. Add dependencies first and retire old handlers only after that swap.
  async setZapretMode(mode: ZapretMode, signal: AbortSignal) {
    if (!(await this.apply(this.current, signal, mode)))
      throw Error("Xray не применил маршруты Zapret");
    this.zapretMode = mode;
  }
  async apply(next: XrayConfig, signal: AbortSignal, mode = this.zapretMode) {
    next = {
      ...next,
      routing: {
        ...next.routing,
        rules: xrayZapretRules(next.routing.rules, mode),
      },
    };
    const previous = this.current;
    const fixed = ({ routing, outbounds: _o, ...base }: XrayConfig) => ({
      ...base,
      domainStrategy: routing.domainStrategy,
    });
    if (
      previous.outbounds[0].tag !== next.outbounds[0].tag ||
      !equal(fixed(previous), fixed(next)) ||
      next.outbounds.some((o) => {
        const old = previous.outbounds.find((p) => p.tag === o.tag);
        return old && !equal(old, o);
      })
    )
      return undefined;
    const overrides = await this.pools();
    const install = async (config: XrayConfig, cancel?: AbortSignal) => {
      const installed = await this.outbounds(cancel);
      for (const o of config.outbounds.filter(
        (o) => !installed.includes(o.tag),
      ))
        await this.call("ado", ["stdin:"], { outbounds: [o] }, cancel);
      await this.call(
        "adrules",
        ["stdin:"],
        { routing: runtimeRouting(config) },
        cancel,
      );
      for (const p of overrides) {
        const pool = config.routing.balancers.find((b) => b.tag === p.tag);
        if (
          p.override &&
          pool?.selector.some((s) => p.override!.startsWith(s)) &&
          config.outbounds.some((o) => o.tag === p.override)
        )
          await this.call("bo", ["-b", p.tag, p.override], undefined, cancel);
      }
      for (const tag of installed.filter(
        (tag) => !config.outbounds.some((o) => o.tag === tag),
      )) {
        if (!/^(node-|provider-)[a-zA-Z0-9._:-]+$/.test(tag))
          throw new NetworkError("config", "Неизвестный тег выхода Xray");
        await this.call("rmo", [tag], undefined, cancel);
      }
      if (
        !equal(
          await this.ruleTags(cancel),
          config.routing.rules.map((r) => r.ruleTag),
        ) ||
        !equal(
          (await this.outbounds(cancel)).sort(),
          config.outbounds.map((o) => o.tag).sort(),
        )
      )
        throw new NetworkError("config", "Xray не подтвердил правила и выходы");
      this.current = config;
    };
    const undo = async () => {
      try {
        await install(previous);
      } catch {
        throw new NetworkError(
          "rollback",
          "Не удалось восстановить правила Xray",
        );
      }
    };
    try {
      await install(next, signal);
    } catch (error) {
      await undo();
      throw error;
    }
    return undo;
  }
}
