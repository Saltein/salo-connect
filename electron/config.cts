import { singZapretRules } from "./zapret-routing.cjs";
import {
  compilePolicy,
  legacyProfile,
  processMatcher,
  serverIds,
  type SingRule,
} from "./profile-routing.cjs";
import type { ConfigOptions } from "./types";
import { isIP } from "node:net";
import { isDeepStrictEqual } from "node:util";
import type { SettingsChange } from "../src/shared/api/contracts";
import type { ConnectionConfig } from "./core.cjs";
export const selectedOutbound = "current-server";

function compileSingBoxConfig({
  routing,
  ruleSetFiles = {},
  profiles,
  selectedId,
  switchCandidates,
  mode = "all",
  apps = [],
  destinations = [],
  controller,
  secret,
  tun = true,
  corePath,
  platform = process.platform,
  linuxReconnect,
  zapretAvailable = false,
}: ConfigOptions & {
  controller: string;
  secret: string;
  tun?: boolean;
  zapretAvailable?: boolean;
  corePath?: string;
  platform?: string;
  linuxReconnect?: { interfaceName: string; mark: number };
}) {
  const chosen = profiles.find((p) => p.id === selectedId);
  if (!chosen) throw Error("Выберите сервер");
  if (tun && !routing && mode !== "all" && !apps.length && !destinations.length)
    throw Error("Добавьте приложение, домен или IP-адрес");
  const policy =
    routing ?? legacyProfile({ mode, apps, destinations }, !!chosen.awg);
  const needed = serverIds(policy, selectedId);
  if (tun && [...needed].some((id) => !profiles.some((p) => p.id === id)))
    throw Error("Сервер из профиля недоступен. Выберите замену");
  const candidates = new Set(switchCandidates);
  const members =
    !chosen.awg && candidates.has(chosen.id)
      ? profiles.filter((p) => !p.awg && !p.nativeXray && candidates.has(p.id))
      : [];
  const selector = members.length
    ? {
        type: "selector",
        tag: selectedOutbound,
        outbounds: members.map((p) => "node-" + p.id),
        default: "node-" + chosen.id,
        interrupt_exist_connections: false,
      }
    : undefined;
  const active = tun
    ? profiles.filter(
        (p) =>
          needed.has(p.id) ||
          (selector && candidates.has(p.id) && !p.awg && !p.nativeXray),
      )
    : profiles;
  const target = selector?.tag ?? "node-" + chosen.id;
  const compiled = tun
    ? compilePolicy(policy, selectedId, ruleSetFiles, platform, target)
    : undefined;
  if (active.some((p) => p.nativeXray))
    throw Error("Нативный документ Xray требует Xray");
  const nodes = active
    .filter((p) => !p.awg)
    .map((p) => ({
      ...p.outbound,
      tag: `node-${p.id}`,
      domain_resolver: p.groupNodes || isIP(p.server) ? undefined : "bootstrap",
    }));
  const rules: SingRule[] = [];
  if (compiled) {
    if (corePath)
      rules.push({
        ...processMatcher("processPath", corePath, platform),
        action: "route",
        outbound: "direct",
      });
    rules.push({ action: "sniff" }, { protocol: "dns", action: "hijack-dns" });
    if (zapretAvailable) rules.push(...singZapretRules(platform));
    rules.push(...compiled.rules);
  }
  const final = compiled?.final ?? target;
  // Shared OS DNS requests cannot reliably be attributed to their original app.
  const dnsRemote = !routing && mode === "include" && tun ? "direct" : target;
  const cloudflare = {
    type: "https",
    server: "1.1.1.1",
    tls: { enabled: true, server_name: "cloudflare-dns.com" },
  };
  return {
    log: { level: "warn", timestamp: true },
    dns: {
      reverse_mapping:
        (tun &&
          (zapretAvailable || !!routing ||
            (mode !== "all" &&
              destinations.some((value) => !value.includes("/"))))) ||
        undefined,
      servers: [
        { ...cloudflare, tag: "bootstrap", detour: undefined },
        ...(chosen.awg?.dns?.length && dnsRemote !== "direct"
          ? chosen.awg.dns.map((server, i) => ({
              type: "udp",
              tag: i ? "remote-" + i : "remote",
              server,
              detour: dnsRemote,
            }))
          : [
              {
                ...cloudflare,
                tag: "remote",
                detour: dnsRemote === "direct" ? undefined : dnsRemote,
              },
            ]),
      ],
      final: "remote",
      strategy: "prefer_ipv4",
    },
    inbounds: tun
      ? [
          {
            type: "tun",
            tag: "tun-in",
            interface_name: linuxReconnect?.interfaceName,
            address: ["172.28.99.1/30", "fdfe:dcba:9876::1/126"],
            mtu: 1400,
            auto_route: true,
            route_address: routing ? undefined : chosen.awg?.allowed,
            strict_route: true,
            stack: "system",
            ...(platform === "linux" ? { auto_redirect: false } : {}),
          },
        ]
      : [],
    endpoints: active
      .filter((p) => p.awg)
      .map((p) => ({
        ...p.outbound,
        tag: "node-" + p.id,
        domain_resolver: isIP(p.server) ? undefined : "bootstrap",
      })),
    outbounds: [
      ...new Map(
        active.flatMap((p) =>
          (p.groupNodes ?? []).map(
            (n) =>
              [
                n.tag,
                {
                  ...n,
                  domain_resolver:
                    typeof n.server === "string" && !isIP(n.server)
                      ? "bootstrap"
                      : undefined,
                },
              ] as const,
          ),
        ),
      ).values(),
      ...nodes,
      ...(selector ? [selector] : []),
      ...(compiled?.groups ?? []),
      { type: "direct", tag: "direct" },
    ],
    route: {
      rule_set: compiled?.sets.length ? compiled.sets : undefined,
      auto_detect_interface: true,
      default_mark: linuxReconnect?.mark,
      default_domain_resolver: "bootstrap",
      rules,
      final,
    },
    experimental: { clash_api: { external_controller: controller, secret } },
  };
}
export const ConfigCompiler = { compile: compileSingBoxConfig };
export { compileSingBoxConfig as buildConfig };

export function classifySettingsChange(
  previous: ConnectionConfig,
  next: ConnectionConfig,
): SettingsChange {
  const compile = ({ binary, options }: ConnectionConfig) =>
    compileSingBoxConfig({
      ...options,
      corePath: binary,
      controller: "",
      secret: "",
    });
  const before = compile(previous);
  const after = compile(next);
  if (!isDeepStrictEqual(before.inbounds, after.inbounds))
    return "tun-recreate";
  if (previous.binary !== next.binary) return "core-restart";
  if (isDeepStrictEqual(before, after)) return "none";
  const withoutSelection = (config: typeof before) => ({
    ...config,
    outbounds: config.outbounds.map((outbound) =>
      outbound.tag === selectedOutbound
        ? { ...outbound, default: undefined }
        : outbound,
    ),
  });
  return isDeepStrictEqual(withoutSelection(before), withoutSelection(after))
    ? "api"
    : "config";
}
