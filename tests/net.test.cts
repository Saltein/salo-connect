import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  downloadSubscription,
  fetchBounded,
  delay,
  freePort,
} from "../electron/net.cjs";
async function server(fn: http.RequestListener, t: test.TestContext) {
  const s = http.createServer(fn);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  return `127.0.0.1:${(s.address() as import("node:net").AddressInfo).port}`;
}
test("bounded download, redirects and HTTP error", async (t) => {
  const a = await server((q, r) => {
    if (q.url === "/redirect") {
      r.writeHead(302, { Location: "/ok" });
      return r.end();
    }
    if (q.url === "/bad") {
      r.writeHead(403);
      return r.end();
    }
    r.end("hello");
  }, t);
  assert.equal(
    (await fetchBounded(`http://${a}/redirect`, { httpsOnly: false })).body,
    "hello",
  );
  await assert.rejects(fetchBounded(`http://${a}/ok`), /HTTPS/);
  await assert.rejects(
    fetchBounded(`http://${a}/ok`, { httpsOnly: false, max: 2 }),
    /размер/,
  );
  await assert.rejects(
    fetchBounded(`http://${a}/bad`, { httpsOnly: false }),
    /403/,
  );
});
test("Clash API delay sends authenticated request and parses result", async (t) => {
  let checked = false;
  const a = await server((q, r) => {
    checked =
      q.headers.authorization === "Bearer secret" &&
      !!q.url?.startsWith("/proxies/node-id/delay?") &&
      q.url!.includes("timeout=8000");
    r.setHeader("content-type", "application/json");
    r.end('{"delay":87}');
  }, t);
  assert.deepEqual(await delay(a, "secret", "id"), {
    id: "id",
    ms: 87,
    error: null,
  });
  assert(checked);
  assert((await freePort()) > 0);
});

test("EasyGo Happ import and fallback use the original subscription URL", async (t) => {
  const url = "https://ru.easygosub.com/subhapp/test-token?format=auto";
  const agents: (string | null)[] = [];
  let html = false;
  const body = Buffer.from("trojan://test@vpn.example:443#EasyGo").toString(
    "base64",
  );
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    assert.equal(input.href, url);
    const agent = new Headers(init.headers).get("User-Agent");
    agents.push(agent);
    if (html && agent?.startsWith("Happ/"))
      return new Response("<html></html>");
    return new Response(body, {
      headers: { "subscription-userinfo": "total=1234" },
    });
  });
  const first = await downloadSubscription(url);
  assert.equal(first.profiles[0].name, "EasyGo");
  assert.equal(first.info.total, 1234);
  html = true;
  const next = await downloadSubscription(url);
  assert.equal(next.profiles[0].id, first.profiles[0].id);
  assert.deepEqual(agents, [
    "Happ/1.0 (salo.connect)",
    "Happ/1.0 (salo.connect)",
    "v2rayN/7.0",
  ]);
});

test("Happ priority is scoped to EasyGo subscription links", async (t) => {
  const agents: (string | null)[] = [];
  t.mock.method(globalThis, "fetch", async (_input: URL, init: RequestInit) => {
    agents.push(new Headers(init.headers).get("User-Agent"));
    return new Response(null, { status: 403 });
  });
  for (const url of [
    "https://ru.easygosub.com.example/subhapp/test",
    "https://ru.easygosub.com/other/test",
    "https://ru.easygosub.com/subhapp/",
    "https://ru.easygosub.com/subhapp/test",
  ])
    await assert.rejects(downloadSubscription(url), /HTTP 403/);
  assert.deepEqual(agents, [
    "v2rayN/7.0",
    "v2rayN/7.0",
    "v2rayN/7.0",
    "Happ/1.0 (salo.connect)",
  ]);
});

test("generic HTTPS subscriptions import v2rayN and Happ payloads", async (t) => {
  const links = ["one.example", "two.example"]
    .map(
      (host) =>
        `vless://00000000-0000-4000-8000-000000000001@${host}:443?type=tcp&security=tls`,
    )
    .join("\n");
  let requiredAgent = "v2rayN/7.0";
  const agents: (string | null)[] = [];
  t.mock.method(globalThis, "fetch", async (_input: URL, init: RequestInit) => {
    const ua = new Headers(init.headers).get("User-Agent");
    agents.push(ua);
    if (ua !== requiredAgent) return new Response("<html></html>");
    return new Response(
      ua.startsWith("Happ/") ? links : Buffer.from(links).toString("base64"),
    );
  });
  const url = "https://subscription.example/key";
  const first = await downloadSubscription(url);
  assert.deepEqual(
    first.profiles.map((p) => p.server),
    ["one.example", "two.example"],
  );
  assert.deepEqual(agents, [requiredAgent]);
  requiredAgent = "Happ/1.0 (salo.connect)";
  agents.length = 0;
  const refreshed = await downloadSubscription(url);
  assert.deepEqual(refreshed.profiles, first.profiles);
  assert.deepEqual(agents, [
    "v2rayN/7.0",
    "sing-box/1.14",
    "ClashMeta/1.19",
    requiredAgent,
  ]);
});
