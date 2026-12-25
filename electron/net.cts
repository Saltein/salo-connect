import { subscriptionTraffic } from "./traffic-service.cjs";
import { errorMessage, NetworkError } from "./errors";
import net from "node:net";
import { parseSubscription } from "./subscription.cjs";
async function fetchBytes(
  url: string,
  {
    headers = {},
    max = 8_000_000,
    timeout = 20000,
    httpsOnly = true,
    signal: cancel,
  }: {
    headers?: Record<string, string>;
    max?: number;
    timeout?: number;
    httpsOnly?: boolean;
    signal?: AbortSignal;
  } = {},
) {
  const signal = cancel
    ? AbortSignal.any([cancel, AbortSignal.timeout(timeout)])
    : AbortSignal.timeout(timeout);
  let current = new URL(url);
  for (let i = 0; i < 5; i++) {
    if (
      (httpsOnly && current.protocol !== "https:") ||
      !["https:", "http:"].includes(current.protocol) ||
      current.username ||
      current.password
    )
      throw Error("Требуется HTTPS URL без встроенного логина");
    let r;
    try {
      r = await fetch(current, { headers, signal, redirect: "manual" });
    } catch {
      throw Error("Не удалось получить ответ сервера (сеть или таймаут)");
    }
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const location = r.headers.get("location");
      await r.body?.cancel();
      if (!location) throw Error("Редирект без адреса");
      current = new URL(location, current);
      continue;
    }
    if (!r.ok) {
      await r.body?.cancel();
      throw Error(`HTTP ${r.status}`);
    }
    if (!r.body) throw Error("Пустой ответ сервера");
    const reader = r.body.getReader(),
      chunks = [];
    let n = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.length;
        if (n > max) throw Error("Ответ превышает допустимый размер");
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return { body: Buffer.concat(chunks), headers: r.headers };
  }
  throw Error("Слишком много перенаправлений");
}
async function fetchBounded(
  url: string,
  options?: Parameters<typeof fetchBytes>[1],
) {
  const { body, headers } = await fetchBytes(url, options);
  return { body: body.toString("utf8"), headers };
}
async function downloadSubscription(url: string, signal?: AbortSignal) {
  let last;
  const endpoint = new URL(url);
  const clients = ["v2rayN/7.0", "sing-box/1.14", "ClashMeta/1.19"];
  const happ = "Happ/1.0 (salo.connect)";
  if (
    endpoint.origin === "https://ru.easygosub.com" &&
    /^\/subhapp\/[^/]+\/?$/.test(endpoint.pathname)
  )
    clients.unshift(happ);
  else clients.push(happ);
  for (const ua of clients) {
    try {
      const r = await fetchBounded(url, {
        signal,
        headers: { "User-Agent": ua, Accept: "*/*" },
      });
      const parsed = parseSubscription(r.body);
      const info = subscriptionTraffic(r.headers);
      return { ...parsed, info };
    } catch (e) {
      signal?.throwIfAborted();
      last = e;
      if (e instanceof NetworkError && e.code === "incompatible") throw e;
      if (/^HTTP (401|403|404|429)/.test(errorMessage(e))) break;
    }
  }
  throw last || Error("Не удалось обновить подписку");
}
function freePort() {
  return new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close((e) => (e ? reject(e) : resolve(p)));
    });
  });
}
async function api(
  controller: string,
  secret: string,
  endpoint: string,
  timeout = 2000,
  signal?: AbortSignal,
  request?: { method: "PUT" | "DELETE" | "PATCH"; body?: object },
) {
  const r = await fetch(`http://${controller}${endpoint}`, {
    method: request?.method,
    body:
      request?.body === undefined ? undefined : JSON.stringify(request.body),
    headers: {
      Authorization: `Bearer ${secret}`,
      ...(request?.body === undefined
        ? {}
        : { "Content-Type": "application/json" }),
    },
    redirect: "error",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeout)])
      : AbortSignal.timeout(timeout),
  });
  if (!r.ok) {
    await r.body?.cancel();
    throw Error(`Core API: HTTP ${r.status}`);
  }
  if (r.status === 204) return null;
  return r.json() as Promise<unknown>;
}
async function delay(
  controller: string,
  secret: string,
  id: string,
  signal?: AbortSignal,
) {
  try {
    const target = encodeURIComponent(`node-${id}`),
      url = encodeURIComponent("https://www.gstatic.com/generate_204");
    const r = await api(
      controller,
      secret,
      `/proxies/${target}/delay?timeout=8000&url=${url}`,
      10000,
      signal,
    );
    if (
      !r ||
      typeof r !== "object" ||
      !("delay" in r) ||
      typeof r.delay !== "number" ||
      !Number.isFinite(r.delay) ||
      r.delay < 0
    )
      throw Error("Нет задержки");
    return { id, ms: r.delay, error: null };
  } catch {
    return { id, ms: null, error: "Нет ответа через прокси" };
  }
}
export { downloadSubscription, freePort, api, delay, fetchBytes, fetchBounded };
