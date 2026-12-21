import http from "node:http";
import tls from "node:tls";
import { isIP, type Socket } from "node:net";
import { once } from "node:events";
import type { QualitySample, QualitySettings } from "../src/shared/api/quality";

export interface ProbeAccess {
  port: number;
  user: string;
  secret: string;
}
export interface QualityProbe {
  ids: string[];
  run(
    id: string,
    settings: QualitySettings,
    speed: boolean,
    signal: AbortSignal,
    delayOnly?: boolean,
  ): Promise<QualitySample>;
}
export function emptySample(id: string, error: string | null): QualitySample {
  return {
    id,
    error,
    ms: null,
    at: Date.now(),
    connectMs: null,
    httpMs: null,
    warmMs: null,
    jitterMs: null,
    attempts: 0,
    failed: 0,
    services: [],
    mbps: null,
  };
}
async function tunnel(access: ProbeAccess, url: URL, signal: AbortSignal) {
  signal.throwIfAborted();
  const authority =
    url.hostname + ":" + (url.port || (url.protocol === "https:" ? 443 : 80));
  const req = http.request({
    host: "127.0.0.1",
    port: access.port,
    method: "CONNECT",
    path: authority,
    agent: false,
    signal,
    headers: {
      Host: authority,
      "Proxy-Authorization":
        "Basic " +
        Buffer.from(access.user + ":" + access.secret).toString("base64"),
    },
  });
  const ready = once(req, "connect", { signal });
  req.end();
  const [res, socket, head] = (await ready) as [
    http.IncomingMessage,
    Socket,
    Buffer,
  ];
  if (res.statusCode !== 200 || signal.aborted) {
    socket.destroy();
    throw Error("CONNECT");
  }
  if (head.length) socket.unshift(head);
  return socket;
}
// HTTP framing and pooling are handled by Node. The only socket factory is
// authenticated CONNECT to the loopback core, including for plain HTTP.
class ProbeAgent extends http.Agent {
  constructor(
    private access: ProbeAccess,
    private url: URL,
    private signalForRequest: () => AbortSignal,
  ) {
    super({ keepAlive: true, maxSockets: 1 });
  }
  override createConnection(
    ...[_opts, done]: Parameters<http.Agent["createConnection"]>
  ) {
    if (!done) throw Error("Требуется обработчик соединения");
    // Node invokes this callback with just an error when the dial fails.
    const callback = done as (err: Error | null, socket?: Socket) => void;
    const signal = this.signalForRequest();
    const open = async () => {
      const socket = await tunnel(this.access, this.url, signal);
      if (this.url.protocol === "http:") return socket;
      const host = this.url.hostname.replace(/^\[|\]$/g, "");
      const stream = tls.connect({
        socket,
        host,
        servername: isIP(host) ? undefined : host,
        rejectUnauthorized: true,
        checkServerIdentity: (_server, cert) =>
          tls.checkServerIdentity(host, cert),
      });
      try {
        await once(stream, "secureConnect", { signal });
        return stream;
      } catch (e) {
        stream.destroy();
        throw e;
      }
    };
    void open().then(
      (s) => {
        if (signal.aborted) {
          s.destroy();
          callback(Error("Отменено"));
        } else callback(null, s);
      },
      (e) => callback(e),
    );
    return undefined;
  }
}
interface GetResult {
  ms: number;
  reused: boolean;
  bytes: number;
  elapsed: number;
}
async function get(
  url: URL,
  agent: http.Agent,
  signal: AbortSignal,
  speed: boolean,
  headersOnly: boolean,
): Promise<GetResult> {
  const start = performance.now(),
    limit = speed ? 1024 * 1024 : 32768;
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        host: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: url.pathname + url.search,
        headers: {
          Host: url.host,
          ...(speed ? { Range: "bytes=0-1048575" } : {}),
        },
        agent,
        signal,
      },
      (res) => {
        const ms = Math.round(performance.now() - start);
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.destroy();
          reject(Error("HTTP"));
          return;
        }
        let bytes = 0;
        const finish = () =>
          resolve({
            ms,
            reused: req.reusedSocket,
            bytes,
            elapsed: performance.now() - start,
          });
        if (headersOnly) {
          finish();
          res.destroy();
          return;
        }
        res.on("data", (chunk: Buffer) => {
          bytes = Math.min(limit, bytes + chunk.length);
          if (bytes === limit) {
            finish();
            res.destroy();
          }
        });
        res.on("end", finish);
        res.on("error", reject);
        res.on("aborted", () => reject(Error("Неполный ответ")));
      },
    );
    req.on("error", reject);
  });
}
export async function probeQuality(
  access: ProbeAccess,
  id: string,
  q: QualitySettings,
  speed: boolean,
  cancel: AbortSignal,
  timeoutMs = 8000,
  delayOnly = false,
): Promise<QualitySample> {
  const sample = emptySample(id, null);
  const deadline = () =>
    AbortSignal.any([cancel, AbortSignal.timeout(timeoutMs)]);
  async function series(address: string, count: number, download = false) {
    const url = new URL(address);
    let signal = cancel;
    const agent = new ProbeAgent(access, url, () => signal);
    const results: (GetResult | null)[] = [];
    try {
      for (let i = 0; i < count; i++) {
        cancel.throwIfAborted();
        signal = deadline();
        if (!download) sample.attempts++;
        try {
          results.push(await get(url, agent, signal, download, delayOnly));
        } catch {
          cancel.throwIfAborted();
          results.push(null);
          if (!download) sample.failed++;
        }
      }
    } finally {
      agent.destroy();
    }
    return results;
  }
  const https = await series(q.httpsUrl, delayOnly ? 1 : 3);
  const cold = https.find((r) => r && !r.reused);
  sample.ms = cold?.ms ?? null;
  if (sample.ms === null) sample.error = "Нет успешного HTTPS GET";
  if (delayOnly) {
    sample.at = Date.now();
    return sample;
  }
  const start = performance.now();
  try {
    const socket = await tunnel(access, new URL(q.httpsUrl), deadline());
    sample.connectMs = Math.round(performance.now() - start);
    socket.destroy();
  } catch {
    cancel.throwIfAborted();
  }
  const warm = https.filter((r): r is GetResult => !!r?.reused);
  sample.warmMs = warm.length
    ? Math.round(warm.reduce((n, r) => n + r.ms, 0) / warm.length)
    : null;
  const differences: number[] = [];
  for (let i = 1; i < https.length; i++) {
    const a = https[i - 1],
      b = https[i];
    if (a && b && a.reused === b.reused)
      differences.push(Math.abs(a.ms - b.ms));
  }
  sample.jitterMs = differences.length
    ? differences.reduce((a, b) => a + b, 0) / differences.length
    : null;
  sample.httpMs = (await series(q.httpUrl, 1))[0]?.ms ?? null;
  for (const [index, address] of q.services.entries())
    sample.services.push({
      index,
      ms: (await series(address, 1))[0]?.ms ?? null,
    });
  if (speed && q.downloadUrl) {
    const r = (await series(q.downloadUrl, 1, true))[0];
    if (r && r.bytes >= 65536 && r.elapsed > 0)
      sample.mbps = (r.bytes * 8) / r.elapsed / 1000;
  }
  sample.at = Date.now();
  return sample;
}
