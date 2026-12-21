import { resource } from "./smart-server-selector.cjs";
import { isIP } from "node:net";
import { createHash } from "node:crypto";
import { NetworkError } from "./errors";
import type { StoredProfile } from "./types";

export type Fields = Record<string, unknown>;
export function incompatible(message: string): never {
  throw new NetworkError("incompatible", "Xray: " + message);
}
export function fields(
  value: unknown,
  allowed: string,
  context: string,
): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return incompatible("ожидается объект " + context);
  if (Object.keys(value).some((k) => !allowed.split(" ").includes(k)))
    return incompatible("неподдерживаемые параметры " + context);
  return value as Fields;
}
function list(value: unknown, context: string): unknown[] {
  if (!Array.isArray(value) || value.length > 2048)
    return incompatible("некорректный список " + context);
  return value;
}
function tag(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[a-zA-Z0-9._-][a-zA-Z0-9 ._-]{0,99}$/.test(value)
  )
    return incompatible("некорректный тег провайдера");
  return value;
}
// Every accepted object has an explicit schema. In particular no sockopt,
// file-backed certificates, scripts, external datasets or chained dialers.
function scalars(value: unknown, keys: string, context: string) {
  const data = fields(value, keys, context);
  if (
    !Object.values(data).every((v) =>
      ["number", "boolean", "string"].includes(typeof v),
    )
  )
    return incompatible("некорректные поля " + context);
  return data;
}
const credentials: Record<string, string> = {
  vmess: "id security level email",
  vless: "id encryption flow seed level email",
  hysteria: "version",
  trojan: "password email level",
  shadowsocks: "method password email level",
  socks: "user pass level",
  http: "user pass level",
};
function endpoint(data: Fields) {
  if (
    typeof data.address !== "string" ||
    !/^[a-zA-Z0-9:.\-\[\]]+$/.test(data.address) ||
    !Number.isInteger(data.port) ||
    Number(data.port) < 1 ||
    Number(data.port) > 65535
  )
    incompatible("некорректный адрес outbound");
}
function outbound(value: unknown, i: number) {
  const o = fields(value, "tag protocol settings streamSettings", "outbound");
  const protocol = String(o.protocol);
  const localTag = "provider-" + tag(o.tag ?? "unnamed-" + i);
  if (["freedom", "blackhole", "direct", "block"].includes(protocol)) {
    fields(o.settings ?? {}, "", protocol);
    if (o.streamSettings) incompatible("streamSettings для " + protocol);
    return {
      tag: localTag,
      protocol,
      settings: {},
      streamSettings: undefined,
      server: undefined,
      port: undefined,
    };
  }
  if (!Object.hasOwn(credentials, protocol))
    return incompatible("протокол нативного outbound не поддерживается");
  const accounts = credentials[protocol];
  const collection = ["vless", "vmess"].includes(protocol)
    ? "vnext"
    : "servers";
  const settings = fields(
    o.settings,
    collection + " address port " + accounts,
    protocol,
  );
  let first = settings;
  if (collection in settings) {
    if (Object.keys(settings).length !== 1)
      incompatible("смешаны форматы адресов outbound");
    const servers = list(settings[collection], collection);
    if (!servers.length) incompatible("пустой список адресов outbound");
    for (const [index, s] of servers.entries()) {
      const row = fields(
        s,
        "address port " +
          (["trojan", "shadowsocks"].includes(protocol) ? accounts : "users"),
        protocol,
      );
      endpoint(row);
      if (row.users)
        for (const user of list(row.users, "users"))
          scalars(user, accounts, "users");
      if (!index) first = row;
    }
  } else {
    scalars(settings, "address port " + accounts, protocol);
    endpoint(settings);
  }
  let streamSettings: Fields | undefined;
  if (o.streamSettings) {
    const s = fields(
      o.streamSettings,
      "network security tlsSettings realitySettings wsSettings grpcSettings httpupgradeSettings xhttpSettings hysteriaSettings",
      "streamSettings",
    );
    if (
      ![
        "tcp",
        "raw",
        "ws",
        "grpc",
        "httpupgrade",
        "xhttp",
        "hysteria",
      ].includes(String(s.network ?? "tcp")) ||
      !["none", "tls", "reality"].includes(String(s.security ?? "none"))
    )
      incompatible("транспорт или защита streamSettings");
    if (s.tlsSettings) {
      const tls = fields(
        s.tlsSettings,
        "serverName fingerprint alpn allowInsecure",
        "TLS",
      );
      if (tls.allowInsecure !== undefined && tls.allowInsecure !== false)
        incompatible("отключение проверки TLS запрещено");
      if (
        tls.alpn &&
        !list(tls.alpn, "ALPN").every((v) => typeof v === "string")
      )
        incompatible("некорректный ALPN");
    }
    if (s.realitySettings)
      scalars(
        s.realitySettings,
        "serverName fingerprint publicKey password shortId spiderX",
        "REALITY",
      );
    if (s.wsSettings) {
      const ws = fields(s.wsSettings, "host path headers", "WebSocket");
      if (ws.headers) scalars(ws.headers, "Host", "WebSocket headers");
    }
    if (s.grpcSettings)
      scalars(s.grpcSettings, "serviceName multiMode authority", "gRPC");
    if (s.httpupgradeSettings)
      scalars(s.httpupgradeSettings, "host path", "HTTPUpgrade");
    if (s.hysteriaSettings)
      scalars(s.hysteriaSettings, "version auth udpIdleTimeout", "Hysteria2");
    if (s.xhttpSettings) {
      const x = scalars(
        s.xhttpSettings,
        "host path mode xPaddingBytes noGRPCHeader noSSEHeader",
        "XHTTP",
      );
      for (const flag of [x.noGRPCHeader, x.noSSEHeader])
        if (flag !== undefined && typeof flag !== "boolean")
          incompatible("флаг XHTTP");
      if (
        x.xPaddingBytes !== undefined &&
        !(
          (typeof x.xPaddingBytes === "number" &&
            Number.isSafeInteger(x.xPaddingBytes) &&
            x.xPaddingBytes >= 0) ||
          (typeof x.xPaddingBytes === "string" &&
            /^\d+(-\d+)?$/.test(x.xPaddingBytes))
        )
      )
        incompatible("диапазон xPaddingBytes");
    }
    streamSettings = s;
  }
  return {
    tag: localTag,
    protocol,
    settings,
    streamSettings,
    server: String(first.address),
    port: Number(first.port),
  };
}
function nativeDns(value: unknown) {
  if (!value) return undefined;
  const config = fields(
    value,
    "servers hosts queryStrategy disableCache",
    "DNS провайдера",
  );
  const servers = list(config.servers ?? [], "DNS servers").map((server) => {
    if (typeof server !== "string")
      return incompatible("для нативного DNS поддерживаются IP и DoH по IP");
    if (isIP(server)) return server;
    let url: URL;
    try {
      url = new URL(server);
    } catch {
      return incompatible("некорректный адрес нативного DNS");
    }
    if (
      url.protocol !== "https:" ||
      !isIP(url.hostname.replace(/^\[|\]$/g, "")) ||
      url.username ||
      url.password
    )
      return incompatible("нативный DoH требует HTTPS с IP-адресом");
    return server;
  });
  if (!servers.length) incompatible("явно укажите серверы нативного DNS");
  if (config.hosts !== undefined) {
    if (
      !config.hosts ||
      typeof config.hosts !== "object" ||
      Array.isArray(config.hosts)
    )
      incompatible("некорректный DNS hosts");
    for (const [k, v] of Object.entries(config.hosts)) {
      if (
        !/^(?:full:)?[a-zA-Z0-9._-]+$/.test(k) ||
        !(Array.isArray(v) ? v : [v]).every(
          (ip) => typeof ip === "string" && isIP(ip),
        )
      )
        incompatible("DNS hosts принимает только имена с IP-адресами");
    }
  }
  if (
    config.queryStrategy !== undefined &&
    !["UseIP", "UseIPv4", "UseIPv6"].includes(String(config.queryStrategy))
  )
    incompatible("неизвестная стратегия DNS");
  if (
    config.disableCache !== undefined &&
    typeof config.disableCache !== "boolean"
  )
    incompatible("некорректный disableCache DNS");
  return {
    servers,
    hosts: config.hosts,
    queryStrategy: config.queryStrategy,
    disableCache: config.disableCache,
  };
}
export function nativePolicy(source: string) {
  const doc = fields(
    JSON.parse(source.trim()),
    "remarks outbounds routing log inbounds api stats policy dns observatory",
    "конфигурации провайдера",
  );
  // These sections are owned by the client. A provider policy with semantics
  // outside basic counters cannot be silently replaced.
  if (doc.policy) {
    const policy = fields(doc.policy, "system", "policy");
    if (policy.system)
      scalars(
        policy.system,
        "statsInboundUplink statsInboundDownlink statsOutboundUplink statsOutboundDownlink",
        "счётчиков",
      );
  }
  const parsed = list(doc.outbounds, "outbounds").map(outbound);
  if (!parsed.length) incompatible("пустой список outbounds");
  const tags = parsed.map((o) => o.tag);
  if (new Set(tags).size !== tags.length)
    incompatible("повторяющиеся теги outbounds");
  const routing = fields(
    doc.routing ?? {},
    "rules balancers domainStrategy",
    "routing",
  );
  const domainStrategy = String(routing.domainStrategy ?? "AsIs");
  if (!["AsIs", "IPIfNonMatch", "IPOnDemand"].includes(domainStrategy))
    incompatible("неизвестная стратегия DNS маршрутизации");
  let observatory:
    | {
        subjectSelector: string[];
        probeURL?: string;
        probeInterval?: string;
        enableConcurrency?: boolean;
      }
    | undefined;
  if (doc.observatory !== undefined) {
    const obs = fields(
      doc.observatory,
      "subjectSelector probeURL probeInterval enableConcurrency",
      "observatory",
    );
    const subjects = list(obs.subjectSelector, "subjectSelector").map(
      (value) => "provider-" + tag(value),
    );
    if (
      !subjects.length ||
      subjects.some(
        (prefix) => !parsed.some((p) => p.server && p.tag.startsWith(prefix)),
      ) ||
      parsed.some(
        (p) => !p.server && subjects.some((prefix) => p.tag.startsWith(prefix)),
      )
    )
      incompatible("observatory требует выходы VPN");
    if (
      obs.probeInterval !== undefined &&
      (typeof obs.probeInterval !== "string" ||
        !/^(?:\d+(?:\.\d+)?(?:ms|s|m|h))+$/.test(obs.probeInterval))
    )
      incompatible("интервал observatory");
    if (
      obs.enableConcurrency !== undefined &&
      typeof obs.enableConcurrency !== "boolean"
    )
      incompatible("параллелизм observatory");
    let probeURL;
    try {
      probeURL =
        obs.probeURL === undefined ? undefined : resource(obs.probeURL);
    } catch {
      incompatible("URL observatory");
    }
    observatory = {
      subjectSelector: subjects,
      probeURL,
      probeInterval: obs.probeInterval,
      enableConcurrency: obs.enableConcurrency,
    };
  }
  const balancers = list(routing.balancers ?? [], "balancers").map((raw) => {
    const b = fields(raw, "tag selector strategy fallbackTag", "balancer");
    const selector = list(b.selector, "selector").map(
      (v) => "provider-" + tag(v),
    );
    const members = tags.filter((t) =>
      selector.some((prefix) => t.startsWith(prefix)),
    );
    if (!members.length) incompatible("балансировщик без доступных выходов");
    const strategy = fields(
      b.strategy ?? {},
      "type",
      "стратегии балансировщика",
    );
    if (
      !["random", "roundrobin", ...(observatory ? ["leastping"] : [])].includes(
        String(strategy.type ?? "random").toLowerCase(),
      )
    )
      incompatible("стратегия балансировщика требует observatory");
    const fallbackTag =
      b.fallbackTag === undefined
        ? undefined
        : "provider-" + tag(b.fallbackTag);
    if (fallbackTag && !tags.includes(fallbackTag))
      incompatible("отсутствует резервный выход");
    return {
      tag: "provider-pool-" + tag(b.tag),
      selector,
      strategy,
      fallbackTag,
      members,
    };
  });
  const rules = list(routing.rules ?? [], "rules").map((raw, i) => {
    const r = fields(
      raw,
      "type ruleTag domain ip port network protocol process outboundTag balancerTag",
      "routing rule",
    );
    if (r.type !== undefined && r.type !== "field")
      incompatible("неподдерживаемый тип правила");
    if (!!r.outboundTag === !!r.balancerTag)
      incompatible("правило требует один выход");
    for (const key of ["domain", "ip", "process", "protocol"])
      if (r[key] !== undefined) {
        if (
          !list(r[key], key).every(
            (v) => typeof v === "string" && !/^!*ext[^:]*:/i.test(v),
          )
        )
          incompatible("внешний файл или некорректное условие " + key);
      }
    const outboundTag = r.outboundTag
      ? "provider-" + tag(r.outboundTag)
      : undefined;
    const balancerTag = r.balancerTag
      ? "provider-pool-" + tag(r.balancerTag)
      : undefined;
    if (
      (outboundTag && !tags.includes(outboundTag)) ||
      (balancerTag && !balancers.some((b) => b.tag === balancerTag))
    )
      incompatible("правило ссылается на отсутствующий выход");
    return {
      ...r,
      ruleTag: "provider-rule-" + (r.ruleTag ? tag(r.ruleTag) : i),
      outboundTag,
      balancerTag,
    };
  });
  const dns = nativeDns(doc.dns);
  return {
    parsed,
    rules,
    balancers,
    dns,
    domainStrategy,
    observatory,
    hasPolicy: !!(
      observatory ||
      rules.length ||
      balancers.length ||
      routing.domainStrategy
    ),
  };
}
export function importNativeXray(source: string): StoredProfile {
  const { parsed } = nativePolicy(source);
  const proxy = parsed.find((p) => p.server);
  if (!proxy) return incompatible("в документе нет прокси-сервера");
  return {
    id: createHash("sha256").update(source).digest("hex").slice(0, 24),
    name: String(JSON.parse(source.trim()).remarks ?? proxy.tag.slice(9)).slice(
      0,
      180,
    ),
    server: proxy.server!,
    port: proxy.port!,
    type: proxy.protocol,
    outbound: {},
    nativeXray: source,
  };
}
