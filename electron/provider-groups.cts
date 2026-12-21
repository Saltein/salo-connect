import { createHash } from "node:crypto";
import type { StoredProfile } from "./types";
import { resource } from "./smart-server-selector.cjs";
// Only import fully resolved member lists. Never infer a provider policy from
// the display name of an ordinary server or an incomplete group.
export function providerGroups(
  raw: unknown,
  clash: boolean,
  members: Map<string, StoredProfile>,
  warnings: string[],
) {
  const groups: StoredProfile[] = [];
  if (!Array.isArray(raw)) return groups;
  for (const g of raw.slice(0, 1000)) {
    if (!g || typeof g !== "object") continue;
    const name = clash ? g.name : g.tag;
    if (typeof name !== "string" || !/^(?:LTE\s+)?Auto$/i.test(name)) continue;
    if (!clash && !["selector", "urltest"].includes(g.type)) continue;
    try {
      if (groups.some((group) => group.name === name) || groups.length >= 2)
        throw Error();
      const selector = clash ? g.type === "select" : g.type === "selector";
      const keys = clash
        ? [
            "name",
            "type",
            "proxies",
            ...(selector ? [] : ["url", "interval", "tolerance"]),
          ]
        : [
            "tag",
            "type",
            "outbounds",
            "interrupt_exist_connections",
            ...(selector
              ? ["default"]
              : ["url", "interval", "idle_timeout", "tolerance"]),
          ];
      if (
        (!selector && g.type !== (clash ? "url-test" : "urltest")) ||
        Object.keys(g).some((k) => !keys.includes(k))
      )
        throw Error();
      const names = clash ? g.proxies : g.outbounds;
      if (
        !Array.isArray(names) ||
        !names.length ||
        names.length > 1000 ||
        new Set(names).size !== names.length
      )
        throw Error();
      const nodes = names.map((n) => {
        const p = members.get(n);
        if (!p || p.nativeXray) throw Error();
        return p;
      });
      const policy: Record<string, unknown> = {
        type: selector ? "selector" : "urltest",
      };
      if (g.url !== undefined) policy.url = resource(g.url);
      if (g.tolerance !== undefined) {
        if (
          !Number.isInteger(g.tolerance) ||
          g.tolerance < 0 ||
          g.tolerance > 65535
        )
          throw Error();
        policy.tolerance = g.tolerance;
      }
      if (
        clash &&
        !selector &&
        (g.url === undefined ||
          g.tolerance === undefined ||
          g.interval === undefined)
      )
        throw Error();
      for (const key of ["interval", "idle_timeout"])
        if (g[key] !== undefined) {
          if (clash) {
            if (!Number.isSafeInteger(g[key]) || g[key] <= 0) throw Error();
            policy[key] = g[key] + "s";
          } else {
            if (
              typeof g[key] !== "string" ||
              !/^(?:\d+(?:\.\d+)?(?:ms|s|m|h))+$/.test(g[key])
            )
              throw Error();
            policy[key] = g[key];
          }
        }
      if (g.interrupt_exist_connections !== undefined) {
        if (typeof g.interrupt_exist_connections !== "boolean") throw Error();
        policy.interrupt_exist_connections = g.interrupt_exist_connections;
      }
      const defaultIndex =
        g.default === undefined ? undefined : names.indexOf(g.default);
      if (defaultIndex === -1) throw Error();
      const id = createHash("sha256")
        .update(
          JSON.stringify([name, policy, nodes.map((p) => p.id), defaultIndex]),
        )
        .digest("hex")
        .slice(0, 24);
      const tags = nodes.map((_, i) => "member-" + id + "-" + i);
      groups.push({
        id,
        name,
        server: "",
        port: 0,
        type: policy.type as string,
        outbound: {
          ...policy,
          outbounds: tags,
          ...(defaultIndex !== undefined
            ? { default: tags[defaultIndex] }
            : {}),
        },
        groupNodes: nodes.map((p, i) => ({ ...p.outbound, tag: tags[i] })),
      });
    } catch {
      warnings.push(
        "Группа " + name + ": неподдерживаемые параметры или состав",
      );
    }
  }
  return groups;
}
