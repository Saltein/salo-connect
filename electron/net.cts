import { errorMessage } from "./errors";
import net from "node:net";
import { parseSubscription } from "./subscription.cjs";
async function fetchBounded(
  url: string,
  { headers = {}, max = 8_000_000, timeout = 20000, httpsOnly = true } = {},
) {
  const signal = AbortSignal.timeout(timeout);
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
    return { body: Buffer.concat(chunks).toString("utf8"), headers: r.headers };
  }
  throw Error("Слишком много перенаправлений");
}
async function downloadSubscription(url: string) {
  let last;
  for (const ua of ["v2rayN/7.0", "sing-box/1.14", "ClashMeta/1.19"]) {
    try {
      const r = await fetchBounded(url, {
        headers: { "User-Agent": ua, Accept: "*/*" },
      });
      const parsed = parseSubscription(r.body);
      const info: Record<string, number> = {};
      for (const item of (r.headers.get("subscription-userinfo") || "").split(
        ";",
      )) {
        const [key, value] = item.trim().split("=");
        if (
          ["upload", "download", "total", "expire"].includes(key) &&
          /^\d+$/.test(value || "")
        )
          info[key] = Number(value);
      }
      return { ...parsed, info };
    } catch (e) {
      last = e;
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
) {
  const r = await fetch(`http://${controller}${endpoint}`, {
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(timeout),
  });
  if (!r.ok) throw Error(`Core API: HTTP ${r.status}`);
  return r.json() as Promise<{ delay: number }>;
}
async function delay(controller: string, secret: string, id: string) {
  try {
    const target = encodeURIComponent(`node-${id}`),
      url = encodeURIComponent("https://www.gstatic.com/generate_204");
    const r = await api(
      controller,
      secret,
      `/proxies/${target}/delay?timeout=8000&url=${url}`,
      10000,
    );
    if (!Number.isFinite(r.delay) || r.delay < 0) throw Error("Нет задержки");
    return { id, ms: r.delay, error: null };
  } catch {
    return { id, ms: null, error: "Нет ответа через прокси" };
  }
}
export { downloadSubscription, freePort, api, delay, fetchBounded };
