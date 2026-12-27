import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import {
  SmartServerSelector,
  qualityScore,
  readQuality,
} from "../electron/smart-server-selector.cjs";
import { qualityDefaults as defaults } from "../src/shared/api/quality";
import { emptySample, probeQuality } from "../electron/quality-probe.cjs";
import { LatencyService } from "../electron/latency-service.cjs";
import { parseSubscription, parseUri } from "../electron/subscription.cjs";
import { routingPreview } from "../electron/routing-preview.cjs";
import { buildConfig } from "../electron/config.cjs";
const now = 1_000_000;
const row = (id: string, ms: number | null, failed = 0) => ({
  ...emptySample(id, null),
  ms,
  at: now,
  attempts: 4,
  failed,
  jitterMs: 5,
});
test("custom weights, freshness and missing metrics determine ranking", () => {
  const q = {
    ...defaults,
    mode: "Custom" as const,
    weights: {
      ...defaults.weights,
      latency: 1,
      jitter: 0,
      failures: 0,
      services: 0,
      throughput: 0,
    },
  };
  const a = row("a", 80, 2),
    b = row("b", 100);
  assert(qualityScore([a], q, now) < qualityScore([b], q, now));
  q.weights.failures = 10;
  assert(qualityScore([b], q, now) < qualityScore([a], q, now));
  assert.equal(qualityScore([b], q, now + 3600000), Infinity);
  assert.equal(qualityScore([row("b", null)], q, now), Infinity);
  assert.throws(() =>
    readQuality({ ...q, httpsUrl: "file:///etc/hosts" }, new Set()),
  );
  assert.throws(() => readQuality({ ...q, favorites: ["missing"] }, new Set()));
});
test("automatic switching honors hysteresis, cooldown, failover and group membership", () => {
  const s = new SmartServerSelector(),
    ids = ["a", "b", "c"];
  const q = {
    ...defaults,
    mode: "Fastest" as const,
    group: "g",
    groups: [{ name: "g", ids: ["a", "b"] }],
  };
  const h = { a: [row("a", 100)], b: [row("b", 98)], c: [row("c", 1)] };
  assert.equal(s.choose(ids, "a", h, q, now), undefined);
  h.b = [row("b", 20)];
  assert.equal(s.choose(ids, "a", h, q, now), "b");
  assert.equal(
    s.choose(ids, "a", h, { ...q, mode: "Failover" }, now),
    undefined,
  );
  s.changed(now);
  h.b = [row("b", null, 4)];
  assert.equal(s.choose(ids, "b", h, q, now + 1000), undefined);
  assert.equal(
    s.choose(ids, "b", h, { ...q, mode: "Failover" }, now + 600000),
    "a",
  );
});
test("probe workers stop scheduling after cancellation and release the batch", async () => {
  const profiles = Array.from({ length: 12 }, (_, i) =>
    parseUri("trojan://synthetic@127.0.0.1:" + (1000 + i)),
  );
  const c = new AbortController();
  let started = 0,
    released = 0;
  const results = await LatencyService.measure(
    profiles,
    c.signal,
    async () => ({
      done: new Promise<void>(() => {}),
      stop: async () => {},
      measure: async (id, signal) => {
        if (++started === 4) setImmediate(() => c.abort());
        await once(signal, "abort");
        return { id, ms: 2, error: null };
      },
    }),
    async () => {
      released++;
    },
    () => assert.fail("cancelled result"),
  );
  assert.equal(started, 4);
  assert.equal(released, 1);
  assert.deepEqual(results, []);
});
test("timeouts and cancellation close pending CONNECT without contacting the resource", async (t) => {
  const server = http.createServer();
  server.on("connect", (_r, s) => {
    s.resume();
    s.on("end", () => s.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const access = {
    port: (server.address() as AddressInfo).port,
    user: "u",
    secret: "s",
  };
  let connects = 0;
  server.on("connect", () => {
    connects++;
  });
  const fast = await probeQuality(
    access,
    "a",
    defaults,
    false,
    new AbortController().signal,
    500,
    true,
  );
  assert.equal(connects, 1);
  assert.equal(fast.ms, null);
  assert.equal(fast.attempts, 1);
  assert.equal(fast.failed, 1);
  const result = await probeQuality(
    access,
    "a",
    defaults,
    false,
    new AbortController().signal,
    40,
  );
  assert.equal(result.failed, 4);
  assert.equal(result.attempts, 4);
  assert.equal(result.connectMs, null);
  assert.equal(result.ms, null);
  const c = new AbortController();
  const connected = once(server, "connect", { signal: AbortSignal.timeout(3000) });
  const pending = probeQuality(access, "a", defaults, false, c.signal);
  const [, socket] = await connected;
  const closed = once(socket, "close", { signal: AbortSignal.timeout(3000) });
  c.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await closed;
});
test("provider groups keep declared members, native policy and default", () => {
  const members = ["A", "B"].map((tag, i) => ({
    tag,
    type: "trojan",
    server: "127.0.0.1",
    server_port: 1200 + i,
    password: "synthetic",
  }));
  const parsed = parseSubscription(
    JSON.stringify({
      outbounds: [
        ...members,
        {
          type: "urltest",
          tag: "LTE Auto",
          outbounds: ["B", "A"],
          interval: "7m",
          tolerance: 125,
        },
        { type: "selector", tag: "Auto", outbounds: ["A", "B"], default: "B" },
      ],
    }),
  );
  const group = parsed.profiles.find((p) => p.name === "LTE Auto")!;
  const cfg = buildConfig({
    selectedId: group.id,
    profiles: [group],
    controller: "127.0.0.1:1234",
    secret: "test",
  });
  const out = cfg.outbounds.find((o) => o.tag === "node-" + group.id);
  assert(
    out &&
      "tolerance" in out &&
      out.tolerance === 125 &&
      "interval" in out &&
      out.interval === "7m",
  );
  assert.equal(group.groupNodes?.[0].server_port, 1201);
  assert(
    !routingPreview({ selectedId: group.id, profiles: [group] }, "").includes(
      "synthetic",
    ),
  );
  assert.equal(
    parsed.profiles[3].outbound.default,
    parsed.profiles[3].groupNodes?.[1].tag,
  );
  const incomplete = parseSubscription(
    JSON.stringify({
      outbounds: [
        ...members,
        { type: "urltest", tag: "Auto", outbounds: ["missing"] },
      ],
    }),
  );
  assert.equal(incomplete.profiles.length, 2);
  assert.equal(incomplete.warnings.length, 1);
});

test("an unsuccessful automatic switch preserves selection and a confirmed retry starts cooldown", async () => {
  const s = new SmartServerSelector();
  const q = { ...defaults, mode: "Fastest" as const };
  const h = { a: [row("a", null, 4)], b: [row("b", 40)] };
  let selected = "a";
  const ids = Object.keys(h);
  await assert.rejects(
    s.apply(
      ids,
      selected,
      h,
      q,
      async () => {
        throw Error("rollback");
      },
      now,
    ),
  );
  await s.apply(
    ids,
    selected,
    h,
    q,
    async (id) => {
      selected = id;
    },
    now + 1,
  );
  assert.equal(selected, "b");
  h.b = [row("b", null, 4)];
  h.a = [row("a", 40)];
  await s.apply(
    ids,
    selected,
    h,
    q,
    async () => assert.fail("cooldown"),
    now + 2,
  );
});
test("Xray Auto preserves the provider observatory and rejects direct diagnostics", async () => {
  const { compileXray } = await import("../electron/xray-config.cjs");
  const { profiles } = parseSubscription(
    JSON.stringify({
      remarks: "LTE Auto",
      outbounds: [
        { tag: "direct", protocol: "freedom" },
        {
          tag: "exit",
          protocol: "trojan",
          settings: {
            servers: [{ address: "127.0.0.1", port: 10443, password: "test" }],
          },
        },
      ],
      observatory: {
        subjectSelector: ["exit"],
        probeURL: "https://example.test/health",
        probeInterval: "8m",
        enableConcurrency: false,
      },
      routing: {
        balancers: [
          {
            tag: "LTE Auto",
            selector: ["exit"],
            strategy: { type: "leastPing" },
          },
        ],
        rules: [{ network: "tcp", balancerTag: "LTE Auto" }],
      },
    }),
  );
  const id = profiles[0].id;
  const config = compileXray(
    { selectedId: id, profiles },
    "unix:///test",
    false,
    "linux",
    undefined,
    { port: 2001, qualityPort: 2002, secret: "test", ids: [id] },
  );
  assert.equal(config.observatory?.probeInterval, "8m");
  assert.deepEqual(config.observatory?.subjectSelector, ["provider-exit"]);
  assert.equal(
    config.routing.rules.find((r) => r.ruleTag === "quality-" + id + "-0")
      ?.balancerTag,
    "provider-pool-LTE Auto",
  );
  assert.equal(
    config.routing.rules.find((r) => r.ruleTag === "quality-" + id)
      ?.outboundTag,
    "block",
  );
});
test("upgrading a v2 store retains selection and groups while discarding quality history across restart", async (t) => {
  const { Store } = await import("../electron/store.cjs");
  const fs = await import("node:fs/promises"),
    os = await import("node:os"),
    path = await import("node:path");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "quality-store-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const backend = {
    isEncryptionAvailable: () => false,
    encryptString: Buffer.from,
    decryptString: (v: Buffer) => v.toString(),
  };
  const store = new Store(dir, backend);
  const p = parseUri("trojan://synthetic@127.0.0.1:23456");
  await fs.writeFile(
    store.file,
    JSON.stringify({
      schemaVersion: 2,
      settings: { selectedId: p.id, theme: "light" },
      private: { profiles: [p], qualityHistory: { [p.id]: [row(p.id, 12)] } },
    }),
  );
  await store.load();
  assert.equal(store.data.selectedId, p.id);
  assert.equal(store.data.quality?.mode, "Off");
  assert.deepEqual(store.data.qualityHistory, {});
  const quality = {
    ...defaults,
    favorites: [p.id],
    group: "Pool",
    groups: [{ name: "Pool", ids: [p.id] }],
  };
  const qualityHistory = { [p.id]: [row(p.id, 34)] };
  await store.save({ ...store.data, quality, qualityHistory });
  assert.deepEqual(store.data.qualityHistory, qualityHistory);
  await store.save();
  for (const file of [store.file, store.file + ".bak"]) {
    const envelope = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(envelope.private.qualityHistory, undefined);
  }
  const reopened = new Store(dir, backend);
  await reopened.load();
  assert.deepEqual(reopened.data.quality, quality);
  assert.deepEqual(reopened.data.qualityHistory, {});
  await reopened.save({ ...reopened.data, qualityHistory });
  await reopened.save({ ...reopened.data, profiles: [], selectedId: "" });
  assert.deepEqual(reopened.data.qualityHistory, {});
  assert.deepEqual(reopened.data.quality?.groups[0].ids, []);
});
test("folder checks intersect visible search results with selected members", async () => {
  const { folderMembers } = await import("../src/shared/api/quality.js");
  const q = {
    ...defaults,
    favorites: ["a"],
    groups: [{ name: "Office", ids: ["b", "c"] }],
  };
  const visible = ["a", "b"];
  const ids = (scope: string) =>
    visible.filter((id) => folderMembers(scope, q)?.has(id) ?? true);
  assert.deepEqual(ids("user:Office"), ["b"]);
  assert.deepEqual(ids("favorites"), ["a"]);
  assert.deepEqual(ids(""), visible);
  assert.deepEqual(ids("user:missing"), []);
  assert.throws(() =>
    readQuality(
      {
        ...q,
        groups: Array.from({ length: 11 }, (_, i) => ({
          name: String(i),
          ids: [],
        })),
      },
      new Set(visible),
    ),
  );
});

test("TCP ping needs no engine, reports unsupported UDP separately and sends no application data", async (t) => {
  const net = await import("node:net");
  let connections = 0;
  let bytes = 0;
  const server = net.createServer((socket) => {
    connections++;
    socket.on("data", (chunk) => {
      bytes += chunk.length;
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const profile = parseUri(
    "trojan://synthetic@127.0.0.1:" + (server.address() as AddressInfo).port,
  );
  const rows = await LatencyService.measure(
    [
      profile,
      ...["tuic", "hysteria2", "wireguard", "selector"].map((type) => ({
        ...profile,
        type,
      })),
      {
        ...profile,
        outbound: { ...profile.outbound, transport: { type: "quic" } },
      },
    ],
    new AbortController().signal,
    () => assert.fail("launched core"),
    () => assert.fail("released core"),
    () => {},
    {
      settings: { ...defaults, delayMethod: "tcp" },
      speed: false,
      onSample: () => {},
    },
    () => assert.fail("resolved binary"),
  );
  assert.equal(rows.length, 6);
  assert.equal(rows.filter((r) => r.unavailable && r.ms === null).length, 5);
  assert.equal(rows.filter((r) => r.ms !== null).length, 1);
  assert.equal(connections, 1);
  assert.equal(bytes, 0);
});

test("TCP DNS is outside elapsed time but inside the deadline and cancellation", async (t) => {
  const { tcpPing } = await import("../electron/tcp-ping.cjs");
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const p = parseUri(
    "trojan://synthetic@probe.test:" + (server.address() as AddressInfo).port,
  );
  const c = new AbortController();
  const start = performance.now();
  const result = await tcpPing(p, c.signal, 3000, (_host, _opts, cb) => {
    setTimeout(() => cb(null, [{ address: "127.0.0.1", family: 4 }]), 100);
  });
  assert.notEqual(result.ms, null);
  assert(performance.now() - start - result.ms! >= 85);
  const expired = await tcpPing(p, c.signal, 30, () => {});
  assert.equal(expired.ms, null);
  assert.equal(expired.failed, 1);
  assert.match(expired.error!, /Таймаут/);
  const pending = tcpPing(p, c.signal, 3000, () => {});
  c.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("existing quality settings preserve URLs and default to real delay", () => {
  const legacy = { ...defaults, httpsUrl: "https://example.test/check" };
  Reflect.deleteProperty(legacy, "delayMethod");
  assert.deepEqual(readQuality(legacy, new Set()), {
    ...legacy,
    delayMethod: "real",
  });
  assert.throws(() =>
    readQuality({ ...defaults, delayMethod: "unknown" as never }, new Set()),
  );
});
