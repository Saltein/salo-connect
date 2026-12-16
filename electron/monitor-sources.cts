import { api } from "./net.cjs";
import { isIP } from "node:net";
import type { MonitorConnection, Traffic } from "../src/shared/api/monitor";

export const emptyTraffic = (): Traffic => ({ download: null, upload: null });
export const validId = (id: unknown): id is string =>
  typeof id === "string" &&
  /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id);
export interface LiveConnection extends MonitorConnection {
  path: string;
  source: string;
  sourcePort: number | null;
}
export interface CoreSample {
  total: Traffic;
  rows: LiveConnection[] | null;
  outbounds?: Map<string, { bytes: Traffic; route: string; server: string }>;
}
export function serverLabel(
  name: string | undefined,
  address: string,
  port: number,
) {
  const endpoint =
    (isIP(address) === 6 ? "[" + address + "]" : address) + ":" + port;
  return name && name !== endpoint ? name + " · " + endpoint : endpoint;
}
export interface MonitorSource {
  kind: "sing-box" | "xray";
  read(signal: AbortSignal): Promise<CoreSample>;
  close?(id: string, signal: AbortSignal): Promise<void>;
}
export function counter(v: unknown) {
  const n = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function port(v: unknown) {
  const n = counter(v);
  return n && n <= 65535 ? n : null;
}
function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}
function field(v: unknown, max = 1024) {
  return typeof v === "string" && v.length <= max && !/[\x00-\x1f]/.test(v)
    ? v
    : "";
}
export function clashSample(
  raw: unknown,
  servers: Map<string, string>,
): CoreSample {
  const data = record(raw);
  if (!Array.isArray(data.connections)) throw Error("Нет списка соединений");
  const rows: LiveConnection[] = [];
  for (const value of data.connections) {
    const row = record(value),
      m = record(row.metadata);
    if (!validId(row.id)) continue;
    const chain = Array.isArray(row.chains)
      ? row.chains.map((tag) => field(tag, 200)).filter(Boolean)
      : [];
    const outbound = chain[0] ?? "";
    const server = servers.get(outbound) ?? "";
    const route = outbound === "direct" ? "Напрямую" : server ? "VPN" : "";
    const rawPath = field(m.processPath, 4096).replace(/ \([^()]*\)$/, "");
    const path = /^(?:\/|[a-z]:[\\/])/i.test(rawPath) ? rawPath : "";
    const start = Date.parse(field(row.start));
    const ip = field(m.destinationIP);
    rows.push({
      id: row.id,
      process: path.split(/[\\/]/).pop() || "",
      path,
      pid: null,
      domain: field(m.host, 253),
      ip: isIP(ip) ? ip : "",
      port: port(m.destinationPort),
      protocol: field(m.network, 16),
      source: field(m.sourceIP, 64),
      sourcePort: port(m.sourcePort),
      outbound: chain.join(" ← "),
      route,
      server,
      rule: field(row.rule),
      start: Number.isFinite(start) ? start : null,
      download: counter(row.download),
      upload: counter(row.upload),
    });
  }
  return {
    total: {
      download: counter(data.downloadTotal),
      upload: counter(data.uploadTotal),
    },
    rows,
  };
}

export function clashMonitor(
  controller: string,
  secret: string,
  servers: Map<string, string>,
): MonitorSource {
  return {
    kind: "sing-box",
    read: async (signal) =>
      clashSample(
        await api(controller, secret, "/connections", 4000, signal),
        servers,
      ),
    close: async (id, signal) => {
      if (!validId(id)) throw Error("Некорректное соединение");
      const response = await api(
        controller,
        secret,
        "/connections/" + id,
        2000,
        signal,
        { method: "DELETE" },
      );
      if (response !== null)
        throw Error("Ядро не подтвердило закрытие соединения");
    },
  };
}
