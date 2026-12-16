import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fetchBounded, delay, freePort } from "../electron/net.cjs";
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
