import { providerGroups } from "./provider-groups.cjs";
import { fields, importNativeXray } from "./xray-native.cjs";
import { scrub } from "./diagnostics-service.cjs";
import { errorMessage } from "./errors";
import type { StoredProfile } from "./types";
type ProviderRecord = Record<string, any>;
import { createHash } from "node:crypto";
const TYPES = new Set([
  "vless",
  "vmess",
  "trojan",
  "shadowsocks",
  "hysteria2",
  "tuic",
  "socks",
  "http",
  "anytls",
]);
const b64 = (s: string) =>
  Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(
    "utf8",
  );
const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const clean = (o: ProviderRecord): ProviderRecord =>
  Object.fromEntries(
    Object.entries(o).filter(
      ([, v]) => v !== undefined && v !== null && v !== "",
    ),
  );
function requireField<T>(v: T, label: string) {
  if (!v) throw Error(`Нет поля ${label}`);
  return v;
}
function endpoint(host: string, port: string | number) {
  host = String(host || "").replace(/^\[|\]$/g, "");
  port = Number(port);
  if (
    !host ||
    /[\s/@?#]/.test(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw Error("Некорректный адрес сервера");
  return { server: host, server_port: Number(port) };
}
function tls(q: URLSearchParams, host: string, security = "tls") {
  if (!security || security === "none") return undefined;
  if (!["tls", "reality"].includes(security))
    throw Error(`Не поддерживается security=${security}`);
  const fp = q.get("fp");
  return clean({
    enabled: true,
    server_name: q.get("sni") || q.get("peer") || host,
    alpn: q.get("alpn")?.split(",").filter(Boolean),
    utls:
      fp || security === "reality"
        ? { enabled: true, fingerprint: fp || "chrome" }
        : undefined,
    reality:
      security === "reality"
        ? {
            enabled: true,
            public_key: requireField(q.get("pbk"), "pbk"),
            short_id: q.get("sid") || "",
          }
        : undefined,
  });
}
function transport(q: URLSearchParams) {
  const type = (q.get("type") || "tcp").toLowerCase();
  const host = q.get("host");
  const p = q.get("path");
  switch (type) {
    case "tcp":
    case "raw":
      if (
        q.get("headerType") &&
        !["none", ""].includes(q.get("headerType") ?? "")
      )
        throw Error("TCP header не поддерживается");
      return undefined;
    case "ws":
      return clean({
        type: "ws",
        path: p || "/",
        headers: host ? { Host: host } : undefined,
      });
    case "grpc":
      if (q.get("mode") === "multi")
        throw Error("gRPC multi не поддерживается");
      return { type: "grpc", service_name: q.get("serviceName") || p || "" };
    case "http":
    case "h2":
      return clean({ type: "http", host: host?.split(","), path: p || "/" });
    case "httpupgrade":
      return clean({ type: "httpupgrade", host, path: p || "/" });
    case "quic":
      return { type: "quic" };
    default:
      throw Error(`Транспорт ${type} не поддерживается sing-box`);
  }
}
function canonical(o: unknown): unknown {
  if (Array.isArray(o)) return o.map(canonical);
  if (o && typeof o === "object")
    return Object.fromEntries(
      Object.entries(o)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return o;
}
function makeProfile(name: unknown, o: ProviderRecord): StoredProfile {
  if (["vless", "vmess", "tuic"].includes(o.type)) requireField(o.uuid, "uuid");
  if (["trojan", "hysteria2", "tuic", "anytls", "shadowsocks"].includes(o.type))
    requireField(o.password, "password");
  if (o.type === "shadowsocks") requireField(o.method, "method");
  if (!TYPES.has(o.type)) throw Error(`Протокол ${o.type} не поддерживается`);
  const e = endpoint(o.server, o.server_port);
  const outbound = clean({ ...o, ...e });
  delete outbound.tag;
  const id = createHash("sha256")
    .update(JSON.stringify(canonical(outbound)))
    .digest("hex")
    .slice(0, 24);
  return {
    id,
    name: String(name || `${o.type} ${e.server}`).slice(0, 180),
    type: o.type,
    server: e.server,
    port: e.server_port,
    outbound,
  };
}
function parseUri(line: string) {
  const scheme = line.split(":")[0].toLowerCase();
  if (scheme === "vmess") {
    const v = JSON.parse(b64(line.slice(8).split("#")[0]));
    const e = endpoint(v.add, v.port);
    const q = new URLSearchParams(
      clean({
        type: v.net || "tcp",
        host: v.host,
        path: v.path,
        serviceName: v.path,
        sni: v.sni,
        alpn: v.alpn,
        fp: v.fp,
        headerType: v.type,
      }),
    );
    return makeProfile(v.ps, {
      type: "vmess",
      ...e,
      uuid: requireField(v.id, "uuid"),
      security: v.scy || "auto",
      alter_id: Number(v.aid || 0),
      tls: tls(q, e.server, v.tls === "tls" ? "tls" : "none"),
      transport: transport(q),
    });
  }
  if (scheme === "ss") {
    let raw = line.slice(5);
    const idx = raw.indexOf("#");
    const name = idx < 0 ? "" : decode(raw.slice(idx + 1));
    raw = idx < 0 ? raw : raw.slice(0, idx);
    const qi = raw.indexOf("?");
    const q = new URLSearchParams(qi < 0 ? "" : raw.slice(qi + 1));
    raw = qi < 0 ? raw : raw.slice(0, qi);
    if (q.get("plugin"))
      throw Error("Shadowsocks plugin пока не поддерживается");
    if (!raw.includes("@")) raw = b64(raw);
    const at = raw.lastIndexOf("@");
    if (at < 0) throw Error("Некорректный Shadowsocks URI");
    let creds = decode(raw.slice(0, at));
    if (!creds.includes(":")) creds = b64(creds);
    const c = creds.indexOf(":");
    if (c < 0) throw Error("Нет credentials");
    const u = new URL("http://" + raw.slice(at + 1));
    return makeProfile(name, {
      type: "shadowsocks",
      ...endpoint(u.hostname, u.port),
      method: creds.slice(0, c),
      password: creds.slice(c + 1),
    });
  }
  const u = new URL(line),
    q = u.searchParams,
    e = endpoint(u.hostname, u.port || 443),
    name = decode(u.hash.slice(1)),
    user = decode(u.username),
    password = decode(u.password);
  let o;
  switch (scheme) {
    case "vless":
      if (
        q.get("type") === "xhttp" ||
        (q.get("type") === "grpc" && q.get("mode") === "multi") ||
        (q.get("encryption") && q.get("encryption") !== "none")
      ) {
        const network = q.get("type") || "tcp";
        if (!["xhttp", "tcp", "raw", "grpc"].includes(network))
          throw Error(
            "Для этого сочетания транспорта и VLESS encryption импортируйте нативный Xray JSON",
          );
        const supported = new Set([
          "type",
          "security",
          "sni",
          "fp",
          "pbk",
          "sid",
          "spx",
          "alpn",
          "encryption",
          "flow",
          "mode",
          "host",
          "path",
          "allowInsecure",
          "insecure",
        ]);
        if (network === "grpc") {
          supported.add("serviceName");
          supported.add("authority");
          if (!["", "multi", "gun"].includes(q.get("mode") ?? ""))
            throw Error("Неподдерживаемый режим gRPC");
        }
        if (network === "xhttp") supported.add("extra");
        if (q.getAll("headerType").every((v) => !v || v === "none"))
          supported.add("headerType");
        if (q.getAll("pqv").every((v) => !v)) supported.add("pqv");
        if ([...q.keys()].some((k) => !supported.has(k)))
          throw Error(
            "Неподдерживаемые параметры VLESS. Импортируйте нативный Xray JSON",
          );
        const security = q.get("security") || "none";
        const t = tls(q, e.server, security);
        if (security === "reality" && t?.alpn)
          throw Error("ALPN не переносится в REALITY");
        const common = {
          serverName: t?.server_name,
          fingerprint: t?.utls?.fingerprint,
        };
        let extra;
        if (network === "xhttp" && q.get("extra")) {
          try {
            extra = fields(
              JSON.parse(q.get("extra")!),
              "xPaddingBytes noGRPCHeader noSSEHeader",
              "XHTTP extra",
            );
          } catch {
            throw Error("Некорректные или неподдерживаемые поля XHTTP extra");
          }
        }
        const streamSettings = {
          network,
          security,
          tlsSettings:
            security === "tls" ? { ...common, alpn: t?.alpn } : undefined,
          realitySettings:
            security === "reality"
              ? {
                  ...common,
                  password: t?.reality.public_key,
                  shortId: t?.reality.short_id,
                  spiderX: q.get("spx") ?? undefined,
                }
              : undefined,
          grpcSettings:
            network === "grpc"
              ? {
                  serviceName: q.get("serviceName") ?? q.get("path") ?? "",
                  authority: q.get("authority") ?? undefined,
                  multiMode: q.get("mode") === "multi",
                }
              : undefined,
          xhttpSettings:
            network === "xhttp"
              ? {
                  host: q.get("host") ?? undefined,
                  path: q.get("path") || "/",
                  mode: q.get("mode") || "auto",
                  ...extra,
                }
              : undefined,
        };
        const result = importNativeXray(
          JSON.stringify({
            outbounds: [
              {
                tag: "proxy",
                protocol: "vless",
                settings: {
                  address: e.server,
                  port: e.server_port,
                  id: requireField(user, "uuid"),
                  encryption: q.get("encryption") || "none",
                  flow: q.get("flow") ?? undefined,
                },
                streamSettings,
              },
            ],
          }),
        );
        result.name = String(name || "VLESS " + e.server).slice(0, 180);
        return result;
      }
      o = {
        type: "vless",
        ...e,
        uuid: requireField(user, "uuid"),
        flow: q.get("flow") || undefined,
        tls: tls(q, e.server, q.get("security") || "none"),
        transport: transport(q),
      };
      break;
    case "trojan":
      o = {
        type: "trojan",
        ...e,
        password: requireField(user, "password"),
        tls: tls(q, e.server, q.get("security") || "tls"),
        transport: transport(q),
      };
      break;
    case "hy2":
    case "hysteria2":
      if (q.get("obfs") && q.get("obfs") !== "salamander")
        throw Error("Неизвестный Hysteria obfs");
      o = {
        type: "hysteria2",
        ...e,
        password: requireField(
          password ? `${user}:${password}` : user,
          "password",
        ),
        tls: tls(q, e.server),
        obfs: q.get("obfs")
          ? {
              type: "salamander",
              password: requireField(q.get("obfs-password"), "obfs-password"),
            }
          : undefined,
      };
      break;
    case "tuic":
      o = {
        type: "tuic",
        ...e,
        uuid: requireField(user, "uuid"),
        password: requireField(password, "password"),
        congestion_control: q.get("congestion_control") || "bbr",
        udp_relay_mode: q.get("udp_relay_mode") || undefined,
        tls: tls(q, e.server),
      };
      break;
    case "anytls":
      o = {
        type: "anytls",
        ...e,
        password: requireField(user, "password"),
        tls: tls(q, e.server),
      };
      break;
    default:
      throw Error(`Протокол ${scheme} не поддерживается`);
  }
  return makeProfile(name, clean(o));
}
function fromClash(p: ProviderRecord) {
  const e = endpoint(p.server, p.port),
    q = new URLSearchParams(
      clean({
        type: p.network || "tcp",
        sni: p.servername || p.sni,
        fp: p["client-fingerprint"],
        pbk: p["reality-opts"]?.["public-key"],
        sid: p["reality-opts"]?.["short-id"],
        host: p["ws-opts"]?.headers?.Host || p["http-opts"]?.headers?.Host?.[0],
        path: p["ws-opts"]?.path || p["http-opts"]?.path?.[0],
        serviceName: p["grpc-opts"]?.["grpc-service-name"],
      }),
    );
  const t = p.type === "ss" ? "shadowsocks" : p.type;
  let o: ProviderRecord = { type: t, ...e };
  switch (t) {
    case "vless":
    case "vmess":
      o = {
        ...o,
        uuid: requireField(p.uuid, "uuid"),
        tls: tls(
          q,
          e.server,
          p["reality-opts"] ? "reality" : p.tls ? "tls" : "none",
        ),
        transport: transport(q),
        ...(t === "vless"
          ? { flow: p.flow }
          : { security: p.cipher || "auto", alter_id: Number(p.alterId || 0) }),
      };
      break;
    case "trojan":
      o = {
        ...o,
        password: p.password,
        tls: tls(q, e.server),
        transport: transport(q),
      };
      break;
    case "shadowsocks":
      if (p.plugin) throw Error("SS plugin не поддерживается");
      o = { ...o, method: p.cipher, password: p.password };
      break;
    case "hysteria2":
      o = {
        ...o,
        password: p.password,
        tls: tls(q, e.server),
        obfs: p.obfs
          ? { type: p.obfs, password: p["obfs-password"] }
          : undefined,
      };
      break;
    case "tuic":
      o = {
        ...o,
        uuid: p.uuid,
        password: p.password,
        congestion_control: p["congestion-controller"],
        udp_relay_mode: p["udp-relay-mode"],
        tls: tls(q, e.server),
      };
      break;
    case "anytls":
      o = { ...o, password: p.password, tls: tls(q, e.server) };
      break;
    default:
      throw Error(`Протокол ${t} не поддерживается`);
  }
  return makeProfile(p.name, clean(o));
}
function rejectUnsafe(value: unknown) {
  if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      if (
        (k.endsWith("_path") && k !== "path") ||
        (k === "insecure" && v === true) ||
        k === "detour" ||
        (k === "ech" &&
          typeof v === "object" &&
          v &&
          "enabled" in v &&
          v.enabled)
      )
        throw Error(
          "Неподдерживаемые параметры файла, ECH или небезопасного TLS",
        );
      rejectUnsafe(v);
    }
}
function fromSing(o: ProviderRecord) {
  if (!o || !TYPES.has(o.type)) throw Error("Не поддерживается outbound");
  rejectUnsafe(o);
  const keys = [
    "type",
    "server",
    "server_port",
    "uuid",
    "password",
    "username",
    "method",
    "flow",
    "packet_encoding",
    "security",
    "alter_id",
    "tls",
    "transport",
    "obfs",
    "up_mbps",
    "down_mbps",
    "congestion_control",
    "udp_relay_mode",
    "zero_rtt_handshake",
    "version",
    "path",
    "headers",
    "network",
    "idle_session_check_interval",
    "idle_session_timeout",
    "min_idle_session",
  ];
  return makeProfile(
    o.tag,
    Object.fromEntries(
      keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]),
    ),
  );
}
function skippedName(entry: ProviderRecord | string | null, kind: string) {
  let name: unknown;
  if (typeof entry === "string") {
    const hash = entry.indexOf("#");
    if (hash >= 0) name = decode(entry.slice(hash + 1));
    if (!name && /^vmess:\/\//i.test(entry)) {
      try {
        name = JSON.parse(b64(entry.slice(8).split("#")[0]))?.ps;
      } catch {
        return "";
      }
    }
  } else {
    name = kind === "sing" ? entry?.tag : entry?.name;
  }
  return typeof name === "string"
    ? scrub(
        name.replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, " "),
      )
        .trim()
        .slice(0, 180)
    : "";
}
function parseSubscription(body: string) {
  if (body.length > 8_000_000) throw Error("Слишком большая подписка");
  let original = body;
  let s = String(body)
    .trim()
    .replace(/^\uFEFF/, "");
  const nativeWarnings =
    "Импорт sing-box извлёк серверы. Маршрутизация провайдера сохранена в оригинале. Для подключения действует профиль salo.connect.";
  if (!s) throw Error("Пустая подписка");
  if (s.length > 8_000_000) throw Error("Слишком большая подписка");
  let singSource: string | undefined;
  let singPolicy = false;
  let rawGroups: unknown;
  const members = new Map<string, StoredProfile>();
  const ambiguous = new Set<string>();
  let entries: any[] = [],
    kind = "uri",
    warnings = [];
  if (/^[A-Za-z0-9+/_=\s-]+$/.test(s)) {
    const d = b64(s.replace(/\s/g, ""));
    if (/:\/\/|"outbounds"|"proxies"|^\s*proxies:/m.test(d)) {
      original = d;
      s = d.trim();
    }
  }
  if (s.startsWith("{") || s.startsWith("[")) {
    let j;
    try {
      j = JSON.parse(s);
    } catch {
      throw Error("Некорректный JSON подписки");
    }
    if (Array.isArray(j) && j.every((x) => typeof x === "string")) entries = j;
    else if (
      Array.isArray(j) &&
      j.length &&
      j.every(
        (x: ProviderRecord) =>
          Array.isArray(x?.outbounds) &&
          x.outbounds.some((o: ProviderRecord) => o?.protocol),
      )
    ) {
      if (j.length > 1000) throw Error("Слишком много документов Xray");
      const id = createHash("sha256").update(original).digest("hex");
      const profiles = j.map((doc: ProviderRecord) => ({
        ...importNativeXray(JSON.stringify(doc)),
        sourceDocument: id,
      }));
      return {
        profiles,
        warnings: [] as string[],
        format: "xray",
        original: { id, text: original },
      };
    } else if (Array.isArray(j?.outbounds)) {
      if (j.outbounds.some((v: ProviderRecord) => v?.protocol))
        return {
          profiles: [importNativeXray(original)],
          warnings: [] as string[],
          format: "xray",
          original: undefined,
        };
      singSource = createHash("sha256").update(original).digest("hex");
      singPolicy = !!j.route && Object.keys(j.route).length > 0;
      entries = j.outbounds.filter((x: ProviderRecord) => TYPES.has(x.type));
      rawGroups = j.outbounds;
      kind = "sing";
    } else if (Array.isArray(j?.proxies)) {
      entries = j.proxies;
      rawGroups = j["proxy-groups"];
      kind = "clash";
    } else throw Error("Неизвестный JSON формат");
  } else if (/^\s*proxies\s*:/m.test(s)) {
    const j = require("yaml").parse(s, { maxAliasCount: 20 });
    if (!Array.isArray(j.proxies)) throw Error("Некорректный Clash YAML");
    entries = j.proxies;
    rawGroups = j["proxy-groups"];
    kind = "clash";
  } else {
    entries = s
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter((x) => /^[a-z0-9+.-]+:\/\//i.test(x));
  }
  const profiles = [];
  const ids = new Set();
  for (const [i, x] of entries.slice(0, 1000).entries()) {
    try {
      const p =
        kind === "uri"
          ? parseUri(x)
          : kind === "clash"
            ? fromClash(x)
            : fromSing(x);
      const tag = kind === "sing" ? x.tag : x.name;
      if (typeof tag === "string" && !x.detour && !x["dialer-proxy"]) {
        if (members.has(tag)) ambiguous.add(tag);
        members.set(tag, p);
      }
      if (!ids.has(p.id)) {
        if (singSource) {
          p.sourceDocument = singSource;
          p.sourceFormat = "sing";
          p.singPolicy = singPolicy;
        }
        profiles.push(p);
        ids.add(p.id);
      }
    } catch (e) {
      const name = skippedName(x, kind);
      const reason =
        e instanceof SyntaxError
          ? "Некорректный JSON записи"
          : scrub(errorMessage(e));
      warnings.push(
        `Запись ${i + 1}${name ? ` «${name}»` : ""}: ${reason.slice(0, 160)}`,
      );
    }
  }
  for (const tag of ambiguous) members.delete(tag);
  profiles.push(
    ...providerGroups(rawGroups, kind === "clash", members, warnings).map(
      (p) => ({ ...p, sourceDocument: singSource }),
    ),
  );
  if (!profiles.length)
    throw Error(
      `Не найдено поддерживаемых серверов. ${warnings.slice(0, 3).join("; ")}`,
    );
  return {
    profiles,
    warnings,
    format: kind,
    advisory: singPolicy ? nativeWarnings : undefined,
    original: singSource ? { id: singSource, text: original } : undefined,
  };
}
function publicProfile({
  id,
  name,
  server,
  port,
  type,
  sourceId,
}: StoredProfile) {
  return { id, name, server, port, type, sourceId };
}
export { parseSubscription, parseUri, publicProfile };
