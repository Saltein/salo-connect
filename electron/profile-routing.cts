import { isIP } from "node:net";
import path from "node:path";
import {
  conditionLabels,
  type RoutingAction,
  type RoutingCondition,
  type RoutingProfile,
  type RoutingRule,
  type Field,
} from "../src/shared/api/routing";
import { normalizeDestinations } from "./destinations.cjs";
import { NetworkError } from "./errors";
import type { ConfigOptions } from "./types";
const fail = (message: string): never => {
  throw Error(message);
};
function record(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x))
    return fail("Ожидается объект профиля");
  return x as Record<string, unknown>;
}
function string(x: unknown, max = 1024, empty = false): string {
  if (
    typeof x !== "string" ||
    (!empty && !x.trim()) ||
    x.length > max ||
    /[\x00-\x1f]/.test(x)
  )
    return fail("Проверьте текстовое поле профиля");
  return x.trim();
}
function id(x: unknown) {
  const v = string(x, 160);
  if (!/^[a-zA-Z0-9_:.\-]+$/.test(v)) return fail("Некорректный ID");
  return v;
}
function action(x: unknown): RoutingAction {
  const a = record(x);
  switch (a.type) {
    case "block":
    case "direct":
    case "current":
      return { type: a.type };
    case "server":
      return { type: "server", id: id(a.id) };
    case "group":
    case "auto": {
      if (!Array.isArray(a.ids) || !a.ids.length || a.ids.length > 128)
        return fail("Выберите серверы группы");
      return { type: a.type, ids: [...new Set(a.ids.map(id))] };
    }
    default:
      return fail("Неизвестное действие");
  }
}
function normalize(field: Field, raw: unknown): string {
  const v = string(raw, 1024, field === "lan");
  switch (field) {
    case "lan":
      return "";
    case "domain":
    case "suffix": {
      const [n] = normalizeDestinations([v]);
      if (n.includes("/")) return fail("Требуется домен");
      return n;
    }
    case "ip":
      if (!isIP(v) || v.includes("%")) return fail("Требуется IP-адрес");
      break;
    case "cidr":
      if (!v.includes("/") || !isIP(v.split("/")[0]))
        return fail("Требуется CIDR");
      return normalizeDestinations([v])[0];
    case "port":
    case "portRange": {
      const parts = v.split("-").map(Number);
      if (
        !(field === "port" ? /^\d+$/ : /^\d+-\d+$/).test(v) ||
        parts.some((n) => n < 1 || n > 65535) ||
        parts[1] < parts[0]
      )
        return fail("Порт 1–65535 или диапазон через дефис");
      return parts.join("-");
    }
    case "network":
      if (!["tcp", "udp"].includes(v)) return fail("Укажите tcp или udp");
      break;
    case "ipVersion":
      if (!["4", "6"].includes(v)) return fail("Укажите 4 или 6");
      break;
    case "processName":
      if (/[\\/]/.test(v)) return fail("Укажите имя процесса без пути");
      break;
    case "processPath":
      if (!path.posix.isAbsolute(v) && !path.win32.isAbsolute(v))
        return fail("Укажите полный путь");
      break;
    case "geoIP":
    case "geoSite":
    case "ruleSet":
      if (/^[a-f0-9]{64}$/.test(v)) break;
      if (
        !/^(geoip|geosite|remote):[a-z0-9][a-z0-9_@.!-]{0,150}$/.test(v) ||
        (field === "geoIP" && !v.startsWith("geoip:")) ||
        (field === "geoSite" && !v.startsWith("geosite:"))
      )
        return fail("Введите категорию или выберите набор правил");
      break;
    case "protocol":
      if (
        ![
          "http",
          "tls",
          "quic",
          "stun",
          "dns",
          "bittorrent",
          "dtls",
          "ssh",
          "rdp",
          "ntp",
        ].includes(v)
      )
        return fail("Неизвестный протокол sniffing");
      break;
  }
  return v;
}
export function readProfile(input: unknown): RoutingProfile {
  const p = record(input);
  if (p.schemaVersion !== 1 || !Array.isArray(p.rules) || p.rules.length > 2048)
    return fail("Некорректная версия или число правил");
  let nodes = 0;
  function condition(x: unknown, depth: number): RoutingCondition {
    const c = record(x);
    if (depth > 12 || ++nodes > 6000) return fail("Слишком сложный профиль");
    if ("operator" in c) {
      const op = c.operator;
      if (
        (op !== "and" && op !== "or" && op !== "not") ||
        !Array.isArray(c.children) ||
        !c.children.length ||
        (op === "not" && c.children.length !== 1)
      )
        return fail("Проверьте состав логической группы");
      return {
        operator: op,
        children: c.children.map((child) => condition(child, depth + 1)),
      };
    }
    if (typeof c.field !== "string" || !Object.hasOwn(conditionLabels, c.field))
      return fail("Неизвестное условие");
    const field = c.field as Field;
    return { field, value: normalize(field, c.value) };
  }
  const ids = new Set<string>();
  const rules = p.rules.map((raw): RoutingRule => {
    const r = record(raw),
      key = id(r.id);
    if (ids.has(key) || typeof r.enabled !== "boolean")
      return fail("Повтор ID или неверный статус правила");
    ids.add(key);
    return {
      id: key,
      name: string(r.name, 160),
      enabled: r.enabled,
      condition: condition(r.condition, 0),
      action: action(r.action),
    };
  });
  const modifiedAt = string(p.modifiedAt, 64);
  if (!Number.isFinite(Date.parse(modifiedAt)))
    return fail("Некорректная дата");
  return {
    id: id(p.id),
    schemaVersion: 1,
    name: string(p.name, 160),
    description: string(p.description, 1024, true),
    icon: string(p.icon, 32),
    modifiedAt,
    rules,
    fallback: action(p.fallback),
  };
}
export function legacyProfile(
  o: Pick<ConfigOptions, "mode" | "apps" | "destinations">,
  awg: boolean,
): RoutingProfile {
  const split = o.mode === "include" || o.mode === "exclude";
  const action: RoutingAction = {
    type: o.mode === "include" ? "current" : "direct",
  };
  const rules: RoutingRule[] = [];
  function add(name: string, field: Field, value: string, target = action) {
    rules.push({
      id: "old-" + rules.length,
      name: name.slice(0, 160),
      condition: { field, value },
      enabled: true,
      action: target,
    });
  }
  if (split)
    for (const v of o.destinations ?? [])
      add(v, v.includes("/") ? "cidr" : "suffix", v);
  if (!awg) add("Локальная сеть", "lan", "", { type: "direct" });
  if (split)
    for (const a of o.apps ?? [])
      add(a.value, a.kind === "path" ? "processPath" : "processName", a.value);
  return {
    id: "legacy",
    name: "Мои настройки",
    icon: "apps",
    description: "Правила из простого режима",
    schemaVersion: 1,
    modifiedAt: "2026-12-12T00:00:00Z",
    rules,
    fallback: { type: o.mode === "include" ? "direct" : "current" },
  };
}
export function serverIds(p: RoutingProfile, selected: string) {
  const ids = new Set([selected]);
  for (const a of [
    ...p.rules.filter((r) => r.enabled).map((r) => r.action),
    p.fallback,
  ]) {
    if (a.type === "server") ids.add(a.id);
    if (a.type === "auto" || a.type === "group")
      for (const id of a.ids) ids.add(id);
  }
  return ids;
}
export interface SingRule {
  [field: string]: unknown;
  action?: string;
  outbound?: string;
  process_path?: string[];
  process_name?: string[];
}
function regexLiteral(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function processMatcher(
  field: "processName" | "processPath",
  value: string,
  platform: string,
): SingRule {
  if (platform !== "win32")
    return field === "processName"
      ? { process_name: [value] }
      : { process_path: [value] };

  // sing-box compares process paths literally. Windows paths can use either
  // separator and OS discovery need not preserve the spelling in the profile.
  const separator = "[\\\\/]";
  const prefix = field === "processName" ? `(?:^|${separator})` : "^";
  const literal = value.split(/[\\/]/).map(regexLiteral).join(separator);
  return { process_path_regex: [`(?i)${prefix}${literal}$`] };
}

export function compilePolicy(
  p: RoutingProfile,
  selected: string,
  resources: Record<string, string>,
  platform: string,
  current = "node-" + selected,
) {
  const sets = new Map<string, string>();
  const groups: {
    type: "selector" | "urltest";
    tag: string;
    outbounds: string[];
  }[] = [];
  function match(c: RoutingCondition): SingRule {
    if ("operator" in c)
      return {
        type: "logical",
        mode: c.operator === "or" ? "or" : "and",
        rules: c.children.map(match),
        ...(c.operator === "not" ? { invert: true } : {}),
      };
    const v = c.value;
    switch (c.field) {
      case "processName":
      case "processPath":
        return processMatcher(c.field, v, platform);
      case "protocol":
        if (v === "dns")
          throw new NetworkError(
            "config",
            "Уберите условие DNS из включённого правила. DNS обрабатывается отдельно от маршрутизации соединений",
          );
        return { protocol: [v] };
      case "lan":
        return { ip_is_private: true };
      case "geoIP":
      case "geoSite":
      case "ruleSet": {
        if (!Object.hasOwn(resources, v))
          return fail("Набор правил недоступен: " + v);
        sets.set(v, resources[v]);
        return { rule_set: ["set-" + v] };
      }
      case "ipVersion":
        return { ip_version: Number(v) };
      case "port":
        return { port: [Number(v)] };
      case "portRange":
        return { port_range: [v.replace("-", ":")] };
      default: {
        const fields = {
          domain: "domain",
          suffix: "domain_suffix",
          keyword: "domain_keyword",
          regex: "domain_regex",
          ip: "ip_cidr",
          cidr: "ip_cidr",
          network: "network",
        };
        return { [fields[c.field]]: [v] };
      }
    }
  }
  function terminal(a: RoutingAction): SingRule {
    if (a.type === "block") return { action: "reject" };
    let outbound: string;
    if (a.type === "group" || a.type === "auto") {
      outbound = "group-" + groups.length;
      groups.push({
        type: a.type === "group" ? "selector" : "urltest",
        tag: outbound,
        outbounds: a.ids.map((id) => "node-" + id),
      });
    } else
      outbound =
        a.type === "direct"
          ? "direct"
          : a.type === "server"
            ? "node-" + a.id
            : current;
    return { action: "route", outbound };
  }
  const rules = p.rules
    .filter((r) => r.enabled)
    .map((r) => ({ ...match(r.condition), ...terminal(r.action) }));
  const fallback = terminal(p.fallback);
  if (!fallback.outbound) rules.push({ inbound: ["tun-in"], ...fallback });
  return {
    rules,
    groups,
    final: fallback.outbound ?? current,
    sets: [...sets].map(([id, path]) => ({
      type: "local",
      tag: "set-" + id,
      format: path.endsWith(".json") ? "source" : "binary",
      path,
    })),
  };
}
