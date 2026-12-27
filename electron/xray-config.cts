import { probeHost, type XrayProbe } from "./xray-probe.cjs";
import { isIP } from "node:net";
import { legacyProfile, serverIds } from "./profile-routing.cjs";
import {
  fields,
  incompatible,
  nativePolicy,
  type Fields,
} from "./xray-native.cjs";
import type { ConfigOptions, StoredProfile } from "./types";
import type {
  RoutingAction,
  RoutingCondition,
} from "../src/shared/api/routing";

export interface XrayOutbound {
  tag: string;
  protocol: string;
  settings?: Fields;
  streamSettings?: Fields;
}
export const currentPool = "system-current";
export const qualityUser = (id: string) =>
  "q-" + Buffer.from(id).toString("base64url");
export interface XrayRule extends Fields {
  ruleTag: string;
}
export interface Pool {
  tag: string;
  selector: string[];
  strategy: Fields;
  fallbackTag?: string;
}
function translate(p: StoredProfile): XrayOutbound {
  if (
    p.awg ||
    ![
      "vless",
      "vmess",
      "shadowsocks",
      "trojan",
      "socks",
      "http",
      "hysteria2",
    ].includes(p.type)
  )
    return incompatible("протокол " + p.type + " не поддерживается адаптером");
  if (p.singPolicy) incompatible("импорт содержит нативную политику sing-box");
  const allowed: Record<string, string> = {
    vless: "uuid flow",
    vmess: "uuid security alter_id",
    trojan: "password",
    hysteria2: "password obfs",
    shadowsocks: "method password",
    socks: "username password version",
    http: "username password",
  };
  const o = fields(
    p.outbound,
    "type server server_port tls transport " + allowed[p.type],
    p.type,
  );
  if (o.alter_id || (o.version && o.version !== "5"))
    incompatible("требуется VMess AEAD или SOCKS5");
  let settings: Fields = { address: p.server, port: p.port };
  switch (p.type) {
    case "vless":
      Object.assign(settings, { id: o.uuid, encryption: "none", flow: o.flow });
      break;
    case "vmess":
      Object.assign(settings, { id: o.uuid, security: o.security });
      break;
    case "shadowsocks":
      Object.assign(settings, { password: o.password, method: o.method });
      break;
    case "hysteria2":
      settings.version = 2;
      break;
    case "trojan":
      settings = { servers: [{ ...settings, password: o.password }] };
      break;
    default:
      settings = {
        servers: [
          {
            ...settings,
            users:
              o.username || o.password
                ? [{ user: o.username, pass: o.password }]
                : undefined,
          },
        ],
      };
  }
  const stream: Fields = {};
  if (o.tls) {
    const t = fields(
      o.tls,
      "enabled server_name alpn reality utls insecure",
      "TLS",
    );
    if (t.insecure || t.enabled !== true)
      incompatible("требуется проверяемый TLS");
    const u = t.utls
      ? fields(t.utls, "enabled fingerprint", "uTLS")
      : undefined;
    const common = {
      serverName: t.server_name,
      fingerprint: u?.enabled ? u.fingerprint : undefined,
    };
    if (t.reality) {
      const r = fields(t.reality, "enabled public_key short_id", "REALITY");
      if (!r.enabled || t.alpn) incompatible("параметры REALITY или ALPN");
      Object.assign(stream, {
        security: "reality",
        realitySettings: {
          ...common,
          password: r.public_key,
          shortId: r.short_id,
        },
      });
    } else
      Object.assign(stream, {
        security: "tls",
        tlsSettings: { ...common, alpn: t.alpn },
      });
  }
  if (p.type === "hysteria2") {
    if (o.transport || stream.security !== "tls")
      incompatible("Hysteria2 требует TLS и собственный транспорт");
    Object.assign(stream, {
      network: "hysteria",
      hysteriaSettings: { version: 2, auth: o.password },
    });
    if (o.obfs) {
      const obfs = fields(o.obfs, "type password", "Hysteria2 obfs");
      if (obfs.type !== "salamander" || typeof obfs.password !== "string")
        incompatible("поддерживается только obfs Salamander");
      stream.finalmask = {
        udp: [{ type: "salamander", settings: { password: obfs.password } }],
      };
    }
  }
  if (o.transport) {
    const typ = (o.transport as Fields).type;
    if (typ === "ws") {
      const t = fields(o.transport, "type path headers", "WebSocket");
      Object.assign(stream, {
        network: "ws",
        wsSettings: { path: t.path, headers: t.headers },
      });
    } else if (typ === "grpc") {
      const t = fields(o.transport, "type service_name", "gRPC");
      Object.assign(stream, {
        network: "grpc",
        grpcSettings: { serviceName: t.service_name },
      });
    } else if (typ === "httpupgrade") {
      const t = fields(o.transport, "type host path", "HTTPUpgrade");
      Object.assign(stream, {
        network: typ,
        httpupgradeSettings: { host: t.host, path: t.path },
      });
    } else
      incompatible("транспорт " + String(typ) + " не поддерживается адаптером");
  }
  return {
    tag: "node-" + p.id,
    protocol: p.type === "hysteria2" ? "hysteria" : p.type,
    settings,
    streamSettings: stream,
  };
}

// AND across fields is native. OR expands into adjacent rules. AND on the
// same field cannot be expressed as a list (Xray interprets lists as OR).
function conditions(c: RoutingCondition, platform: string): Fields[] {
  if ("operator" in c) {
    if (c.operator === "not")
      return incompatible("условие NOT нельзя перенести без изменения правила");
    let rows: Fields[] = c.operator === "and" ? [{}] : [];
    for (const child of c.children) {
      const parts = conditions(child, platform);
      if (c.operator === "or") rows.push(...parts);
      else {
        if (rows.length * parts.length > 2048)
          incompatible("слишком большое раскрытие AND/OR");
        rows = rows.flatMap((row) =>
          parts.map((part) => {
            if (Object.keys(part).some((k) => k in row))
              incompatible("AND по одному полю требует sing-box");
            return { ...row, ...part };
          }),
        );
      }
      if (rows.length > 2048) incompatible("слишком много вариантов OR");
    }
    return rows;
  }
  const v = c.value;
  switch (c.field) {
    case "processPath":
    case "processName":
      if (!["win32", "linux"].includes(platform))
        incompatible("определение процессов недоступно на этой ОС");
      if (c.field === "processPath" && (v.endsWith("/") || v.endsWith("\\")))
        incompatible("требуется путь к файлу процесса");
      return [
        { process: [platform === "win32" ? v.replaceAll("\\", "/") : v] },
      ];
    case "port":
    case "portRange":
      return [{ port: v }];
    case "network":
      return [{ network: v }];
    case "ipVersion":
      return [{ ip: [v === "4" ? "0.0.0.0/0" : "::/0"] }];
    case "ip":
    case "cidr":
      return [{ ip: [v] }];
    case "lan":
      return [
        {
          ip: [
            "10.0.0.0/8",
            "172.16.0.0/12",
            "192.168.0.0/16",
            "127.0.0.0/8",
            "169.254.0.0/16",
            "fc00::/7",
            "fe80::/10",
            "::1/128",
            "0.0.0.0/32",
            "::/128",
            "224.0.0.0/4",
            "ff00::/8",
          ],
        },
      ];
    case "ruleSet":
      return incompatible("набор SRS/JSON требует sing-box");
    case "geoSite":
    case "geoIP":
      if (!v.startsWith(c.field === "geoSite" ? "geosite:" : "geoip:"))
        incompatible("файловый набор не является категорией DAT");
      return [c.field === "geoSite" ? { domain: [v] } : { ip: [v] }];
    case "protocol":
      if (!["http", "tls", "quic", "bittorrent"].includes(v))
        incompatible("sniffing протокола " + v + " недоступен");
      return [{ protocol: [v] }];
    default:
      return [
        {
          domain: [
            {
              domain: "full:",
              suffix: "domain:",
              keyword: "keyword:",
              regex: "regexp:",
            }[c.field] + v,
          ],
        },
      ];
  }
}
export function compileXray(
  o: ConfigOptions,
  listen: string,
  tun = true,
  platform: string = process.platform,
  link?: { interfaceName: string; mark: number },
  probe?: XrayProbe,
  monitorOutbounds = false,
) {
  if (!["win32", "linux"].includes(platform))
    incompatible("TUN доступен клиенту только на Windows и Linux");
  const chosen = o.profiles.find((p) => p.id === o.selectedId);
  if (!chosen) return incompatible("выберите сервер");
  if (
    !o.routing &&
    o.mode &&
    o.mode !== "all" &&
    !o.apps?.length &&
    !o.destinations?.length
  )
    incompatible("добавьте приложение, домен или IP-адрес");
  const policy = o.routing ?? legacyProfile(o, false);
  const outbounds: XrayOutbound[] = [
    { protocol: "blackhole", tag: "block" },
    { protocol: "freedom", tag: "direct" },
    { protocol: "dns", tag: "dns-out" },
  ];
  const rules: XrayRule[] = [
    {
      ruleTag: "system-dns",
      inboundTag: ["tun"],
      port: 53,
      outboundTag: "dns-out",
    },
  ];
  const balancers: Pool[] = [];
  const observed = new Set<string>();
  const targets = new Map<string, string>();
  let native: ReturnType<typeof nativePolicy> | undefined;
  for (const id of serverIds(policy, chosen.id)) {
    const p = o.profiles.find((s) => s.id === id);
    if (!p) incompatible("сервер из правила недоступен");
    if (p.nativeXray) {
      const n = nativePolicy(p.nativeXray);
      if (
        (p.id !== chosen.id || o.switchCandidates?.includes(p.id)) &&
        n.parsed.length === 1 &&
        !n.hasPolicy &&
        !n.dns
      ) {
        const { server: _s, port: _p, ...out } = n.parsed[0];
        const tag = "node-" + id;
        outbounds.push({ ...out, tag });
        targets.set(id, tag);
        continue;
      }
      if (p.id !== chosen.id || native)
        incompatible(
          "нативный документ Xray должен быть выбран основным профилем",
        );
      if (n.hasPolicy && (o.routing || (o.mode && o.mode !== "all")))
        incompatible(
          "политика провайдера конфликтует с выбранной маршрутизацией",
        );
      native = n;
      outbounds.push(
        ...n.parsed.map(({ server: _s, port: _p, ...out }) => out),
      );
      targets.set(id, n.parsed[0].tag);
    } else {
      const out = translate(p);
      outbounds.push(out);
      targets.set(id, out.tag);
    }
  }
  const probes = new Map(targets);
  if (native) {
    const exits = native.parsed.filter((p) => p.server);
    if (exits.length === 1 && !native.hasPolicy)
      probes.set(chosen.id, exits[0].tag);
    else
      probes.set(
        chosen.id,
        native.parsed[0].server ? native.parsed[0].tag : "block",
      );
  }
  if (probe?.qualityPort) {
    for (const p of o.profiles) {
      if (targets.has(p.id) || !probe.ids?.includes(p.id)) continue;
      try {
        let out: XrayOutbound;
        if (p.nativeXray) {
          const n = nativePolicy(p.nativeXray);
          if (
            n.hasPolicy ||
            n.dns ||
            n.parsed.length !== 1 ||
            !n.parsed[0].server
          )
            continue;
          const { server: _host, port: _port, ...node } = n.parsed[0];
          out = { ...node, tag: "node-" + p.id };
        } else out = translate(p);
        outbounds.push(out);
        probes.set(p.id, out.tag);
      } catch {
        /* Optional probes only cover representable outbounds. */
      }
    }
  }
  for (const id of probes.keys())
    if (!probe?.ids?.includes(id)) probes.delete(id);
  // A single-target balancer follows the user's selection. Keep fixed rules,
  // groups and per-server probes on their own tags, even for the same node.
  const candidates = new Set(o.switchCandidates);
  const members = [...probes]
    .filter(([id, tag]) => candidates.has(id) && tag === "node-" + id)
    .map(([, tag]) => tag);
  const switching =
    !native && members.length > 1 && members[0] === targets.get(chosen.id);
  if (switching) {
    balancers.push({
      tag: currentPool,
      selector: members,
      strategy: { type: "random" },
    });
  }
  const current = switching
    ? { balancerTag: currentPool }
    : { outboundTag: targets.get(chosen.id) };
  function action(a: RoutingAction, owner: string) {
    if (a.type === "group" || a.type === "auto") {
      const selector = a.ids.map((id) => targets.get(id)!);
      const tag = (a.type === "group" ? "manual-" : "auto-") + owner;
      balancers.push({
        tag,
        selector,
        strategy: { type: a.type === "group" ? "random" : "leastPing" },
        fallbackTag: selector[0],
      });
      if (a.type === "auto") selector.forEach((id) => observed.add(id));
      return { balancerTag: tag };
    }
    if (a.type === "current") return current;
    return { outboundTag: a.type === "server" ? targets.get(a.id) : a.type };
  }
  // An explicit DNS upstream avoids a dependency on the system resolver being redirected.
  rules.push({
    ruleTag: "system-resolver",
    inboundTag: ["dns-client"],
    ...(!o.routing && o.mode === "include"
      ? { outboundTag: "direct" }
      : current),
  });
  if (native?.hasPolicy) {
    rules.push(...native.rules);
    balancers.push(...native.balancers.map(({ members: _m, ...b }) => b));
  } else {
    for (const r of policy.rules.filter((r) => r.enabled)) {
      const target = action(r.action, "rule-" + r.id);
      try {
        conditions(r.condition, platform).forEach((condition, i) =>
          rules.push({
            ruleTag: "rule-" + r.id + "-" + i,
            ...condition,
            ...target,
          }),
        );
      } catch (e) {
        if (e instanceof Error)
          incompatible("правило «" + r.name + "». " + e.message);
        throw e;
      }
      if (rules.length > 8192)
        incompatible("конфигурация превышает лимит правил");
    }
  }
  // Reproduce provider routing for a compound profile. A direct/DNS branch
  // cannot establish VPN availability, so reject that diagnostic request.
  function diagnosticRules(
    id: string,
    match: Fields,
    ruleTag: string,
    fallback: string,
  ): XrayRule[] {
    const tail = { ...match, ruleTag, outboundTag: fallback };
    if (!native?.hasPolicy || id !== chosen!.id) return [tail];
    const vpn = new Set(
      native.parsed.filter((p) => p.server).map((p) => p.tag),
    );
    return [
      ...native.rules.map((r, i) => {
        const pool = native.balancers.find((b) => b.tag === r.balancerTag);
        const tunneled = r.outboundTag
          ? vpn.has(r.outboundTag)
          : pool &&
            pool.members.every((t) => vpn.has(t)) &&
            (!pool.fallbackTag || vpn.has(pool.fallbackTag));
        return {
          ...r,
          ...match,
          ruleTag: ruleTag + "-" + i,
          outboundTag: tunneled ? r.outboundTag : "block",
          balancerTag: tunneled ? r.balancerTag : undefined,
        };
      }),
      tail,
    ];
  }
  if (probe) {
    // Match the fixed destination before evaluating native domain/IP rules.
    // The unrestricted rules below belong only to the authenticated quality listener.
    const fixed =
      probes.get(chosen.id) ??
      (native && !native.parsed[0].server ? "block" : targets.get(chosen.id)!);
    rules.unshift(
      {
        ruleTag: "system-probe",
        inboundTag: ["probe"],
        domain: ["full:" + probeHost],
        port: 443,
        ...(switching ? current : { outboundTag: fixed }),
      },
      {
        ruleTag: "system-probe-deny",
        inboundTag: ["probe"],
        outboundTag: "block",
      },
    );
  }
  if (probe?.qualityPort)
    rules.unshift(
      ...[...probes].flatMap(([id, tag]) =>
        diagnosticRules(
          id,
          { inboundTag: ["quality-in"], user: [qualityUser(id)] },
          "quality-" + id,
          tag,
        ),
      ),
      {
        ruleTag: "quality-deny",
        inboundTag: ["quality-in"],
        outboundTag: "block",
      },
    );
  const bootstrap = new Set<string>();
  for (const out of outbounds) {
    const settings = out.settings ?? {};
    const endpoints = (settings.servers ??
      settings.vnext ?? [settings]) as Fields[];
    for (const entry of endpoints) {
      if (typeof entry.address === "string" && !isIP(entry.address))
        bootstrap.add("full:" + entry.address);
    }
    if (out.protocol !== "blackhole" && out.protocol !== "dns") {
      out.streamSettings = {
        ...out.streamSettings,
        sockopt: { mark: link?.mark, domainStrategy: "ForceIP" },
      };
    }
  }
  if (bootstrap.size)
    rules.unshift({
      ruleTag: "system-bootstrap",
      inboundTag: ["dns-bootstrap"],
      outboundTag: "direct",
    });
  if (native?.hasPolicy) {
    // A catch-all rule would defeat the second DNS pass of IPIfNonMatch.
    const index = outbounds.findIndex((o) => o.tag === native.parsed[0].tag);
    outbounds.unshift(...outbounds.splice(index, 1));
  } else
    rules.push({
      ruleTag: "fallback",
      network: "tcp,udp",
      ...action(policy.fallback, "fallback"),
    });
  return {
    log: { loglevel: "warning", access: "none" },
    api: {
      tag: "control-api",
      listen,
      services: ["StatsService", "HandlerService", "RoutingService"],
    },
    stats: {},
    policy: {
      system: {
        statsInboundUplink: true,
        statsInboundDownlink: true,
        statsOutboundUplink: monitorOutbounds,
        statsOutboundDownlink: monitorOutbounds,
      },
    },
    dns: {
      ...native?.dns,
      tag: "dns-client",
      disableFallbackIfMatch: true,
      servers: [
        ...(bootstrap.size
          ? [
              {
                address: "https://1.1.1.1/dns-query",
                tag: "dns-bootstrap",
                domains: [...bootstrap].sort(),
                skipFallback: true,
                finalQuery: true,
              },
            ]
          : []),
        ...(native?.dns?.servers ?? ["https://1.1.1.1/dns-query"]),
      ],
    },
    inbounds: [
      ...(probe?.qualityPort && probes.size
        ? [
            {
              tag: "quality-in",
              protocol: "http",
              port: probe.qualityPort,
              listen: "127.0.0.1",
              settings: {
                accounts: [...probes.keys()].sort().map((id) => ({
                  user: qualityUser(id),
                  pass: probe.secret,
                })),
              },
            },
          ]
        : []),
      ...(probe
        ? [
            {
              tag: "probe",
              protocol: "http",
              port: probe.port,
              listen: "127.0.0.1",
              settings: { accounts: [{ user: "probe", pass: probe.secret }] },
            },
          ]
        : []),
      ...(tun
        ? [
            {
              tag: "tun",
              protocol: "tun",
              port: 0,
              sniffing: {
                enabled: true,
                destOverride: ["http", "tls", "quic"],
                routeOnly: true,
              },
              settings: {
                name: link?.interfaceName ?? "salo-xray",
                mtu: 1400,
                gateway: ["172.28.99.1/30", "fdfe:dcba:9876::1/126"],
                dns: ["172.28.99.2"],
                autoSystemRoutingTable: [
                  "0.0.0.0/1",
                  "128.0.0.0/1",
                  "::/1",
                  "8000::/1",
                ],
                autoOutboundsInterface: "auto",
                ...(platform === "linux"
                  ? { autoSystemDnsToGateway: true }
                  : { autoSystemWfpBlockLeak: ["dns", "misconfigtun"] }),
              },
            },
          ]
        : []),
    ],
    outbounds,
    routing: {
      domainStrategy: native?.domainStrategy ?? "AsIs",
      rules,
      balancers,
    },
    observatory:
      native?.observatory ??
      (observed.size
        ? {
            subjectSelector: [...observed],
            probeURL: "https://www.gstatic.com/generate_204",
            probeInterval: "3m",
            enableConcurrency: true,
          }
        : undefined),
  };
}
export type XrayConfig = ReturnType<typeof compileXray>;

// A universal manual selector defaults to its first member. Xray accepts
// an explicit override to any installed outbound. Main checks group membership.
export function runtimeRouting(config: XrayConfig) {
  return {
    ...config.routing,
    balancers: config.routing.balancers.map((b) =>
      b.tag === currentPool || b.tag.startsWith("manual-")
        ? { ...b, selector: b.selector.slice(0, 1) }
        : b,
    ),
  };
}
