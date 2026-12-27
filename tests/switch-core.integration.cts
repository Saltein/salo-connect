import { clashMonitor, serverLabel } from "../electron/monitor-sources.cjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import type { Duplex } from "node:stream";
import { createSocket } from "node:dgram";
import { Resolver } from "node:dns/promises";
import { CoreManager } from "../electron/core.cjs";
import { OperationQueue, type CoreSession } from "../electron/core-adapter.cjs";
import { SingBoxAdapter } from "../electron/sing-box-adapter.cjs";
import { ConfigCompiler, classifySettingsChange } from "../electron/config.cjs";
import { clashSelector } from "../electron/clash-selector.cjs";
import { api, freePort } from "../electron/net.cjs";
import { blankProfile } from "../src/shared/api/routing";
import type { Snapshot } from "../src/shared/api/contracts";

const exec = promisify(execFile);
const native = process.env.SALO_NATIVE_TUN === "1";
const binary = process.env.SING_BOX_BIN || "sing-box";
const target = "198.19.0.7";
const targetPort = 18081;
const timeout = () => AbortSignal.timeout(10_000);

test(
  "Selector changes actual outbound, preserves or closes TCP, rolls back and coalesces",
  { timeout: 120_000 },
  async (t) => {
    if (native) {
      assert(process.env.SALO_TEST_PARENT_NETNS);
      assert.notEqual(
        await fs.readlink("/proc/self/ns/net"),
        process.env.SALO_TEST_PARENT_NETNS,
      );
    }
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-selector-"));
    const key = path.join(dir, "key.pem"),
      cert = path.join(dir, "cert.pem");
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    await exec("openssl", [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-noenc",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1,DNS:cloudflare-dns.com",
      "-keyout",
      key,
      "-out",
      cert,
    ]);
    const previousCertFile = process.env.SSL_CERT_FILE;
    process.env.SSL_CERT_FILE = cert;
    t.after(() => {
      if (previousCertFile === undefined) delete process.env.SSL_CERT_FILE;
      else process.env.SSL_CERT_FILE = previousCertFile;
    });
    const sockets = new Set<Duplex>();
    const servers: http.Server[] = [];
    let manager: CoreManager | undefined;
    t.after(async () => {
      for (const socket of sockets) socket.destroy();
      for (const server of servers) {
        server.closeAllConnections();
        server.close();
      }
      await manager?.stop();
    });
    function track(socket: Duplex) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.once("close", () => sockets.delete(socket));
    }
    async function listen(server: http.Server) {
      servers.push(server);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      return (server.address() as net.AddressInfo).port;
    }
    let httpsRequests = 0;
    const probe = await listen(
      https.createServer(
        {
          key: await fs.readFile(key),
          cert: await fs.readFile(cert),
        },
        async (req, res) => {
          if (req.url === "/dns-query" && req.method === "POST") {
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk);
            const query = Buffer.concat(chunks);
            // Return the question and one A record, omitting EDNS options.
            const end = query.indexOf(0, 12) + 5;
            const header = Buffer.from("000081800001000100000000", "hex");
            query.copy(header, 0, 0, 2);
            const answer = Buffer.from(
              "c00c000100010000003c0004c0000208",
              "hex",
            );
            res
              .writeHead(200, { "Content-Type": "application/dns-message" })
              .end(Buffer.concat([header, query.subarray(12, end), answer]));
            return;
          }
          httpsRequests++;
          await sleep(5);
          res.writeHead(204).end();
        },
      ),
    );
    const probeUrl = "https://127.0.0.1:" + probe + "/";
    const hits = new Map<string, number>();
    const dnsExits: string[] = [];
    const unavailable = new Set(["offline"]);
    async function outbound(id: string) {
      const server = http.createServer();
      server.on("connect", (req, downstream, head) => {
        track(downstream);
        if (unavailable.has(id)) {
          downstream.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
          return;
        }
        downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        const dns = req.url === "1.1.1.1:443";
        if (dns || req.url === "127.0.0.1:" + probe) {
          if (dns) dnsExits.push(id);
          else hits.set(id, (hits.get(id) ?? 0) + 1);
          const upstream = net.createConnection(probe, "127.0.0.1");
          track(upstream);
          downstream.once("close", () => upstream.destroy());
          upstream.once("close", () => downstream.destroy());
          if (head.length) upstream.write(head);
          downstream.pipe(upstream).pipe(downstream);
        } else {
          const reply = () => downstream.write(id + "\n");
          downstream.on("data", reply);
          if (head.length) reply();
        }
      });
      const port = await listen(server);
      return {
        id,
        name: id,
        server: "127.0.0.1",
        port,
        type: "http",
        outbound: { type: "http", server: "127.0.0.1", server_port: port },
      };
    }
    const profiles = await Promise.all([
      outbound("a"),
      outbound("b"),
      outbound("offline"),
    ]);
    const routing = {
      ...blankProfile,
      rules: [],
      fallback: { type: "current" } as const,
    };
    const config = (
      selectedId: string,
      switchCandidates = profiles.map((p) => p.id),
    ) => ({
      binary,
      options: { selectedId, switchCandidates, profiles, routing },
    });

    const inbound = await freePort();
    let launched = 0;
    let active: CoreSession;
    const singBox = new SingBoxAdapter(
      dir,
      (message) => t.diagnostic(message),
      probeUrl,
    );
    const guarded = async () =>
      (await exec("nft", ["list", "tables"])).stdout.includes(
        "salo_reconnect_",
      );
    const observedPackets = async () => {
      const { stdout } = await exec("nft", [
        "list",
        "chain",
        "inet",
        "salo_test_observer",
        "output",
      ]);
      return Number(/counter packets (\d+)/.exec(stdout)?.[1]);
    };
    async function sendOutsideTun() {
      await Promise.all(
        [
          ["udp4", "198.18.0.2"],
          ["udp6", "2001:db8:1::2"],
        ].map(async ([family, address]) => {
          const socket = createSocket(family === "udp4" ? "udp4" : "udp6");
          try {
            await new Promise<void>((resolve) =>
              socket.send("test", 19099, address, () => resolve()),
            );
          } finally {
            socket.close();
          }
        }),
      );
    }
    if (native) {
      assert.equal(await observedPackets(), 0);
      await sendOutsideTun();
      assert.equal(
        await observedPackets(),
        2,
        "observer sees direct IPv4 and IPv6",
      );
    }
    let expectGuard = false;
    async function launch(
      bin: string,
      options: ReturnType<typeof config>["options"],
      signal: AbortSignal,
    ) {
      launched++;
      if (native) {
        if (expectGuard) {
          assert(await guarded(), "firewall must be installed before launch");
          const before = await observedPackets();
          await sendOutsideTun();
          assert.equal(
            await observedPackets(),
            before,
            "the output hook dropped IPv4 and IPv6 during the gap",
          );
        }
        active = await singBox.launch(bin, options, true, signal);
        return active;
      }
      const controller = "127.0.0.1:" + (await freePort());
      const secret = "local-test";
      const compiled = ConfigCompiler.compile({
        ...options,
        controller,
        secret,
      });
      const selected = path.join(dir, "config.json");
      await fs.writeFile(
        selected,
        JSON.stringify({
          ...compiled,
          inbounds: [
            {
              type: "mixed",
              tag: "tun-in",
              listen: "127.0.0.1",
              listen_port: inbound,
            },
          ],
        }),
        { mode: 0o600 },
      );
      const child = spawn(bin, ["run", "-c", selected], { stdio: "ignore" });
      const done = once(child, "close").then(() => {});
      const stop = async () => {
        child.kill();
        await done;
      };
      try {
        for (let i = 0; i < 80; i++) {
          signal.throwIfAborted();
          assert.equal(child.exitCode, null, "core exited");
          try {
            await api(controller, secret, "/version", 200, signal);
            active = {
              done,
              stop,
              measure: async (id) => ({ id, ms: null, error: null }),
              monitor: clashMonitor(
                controller,
                secret,
                new Map(profiles.map((p) => ["node-" + p.id, serverLabel(p.name, p.server, p.port)])),
              ),
              selector: await clashSelector(controller, secret, probeUrl)(
                options.switchCandidates,
                options.selectedId,
                signal,
              ),
            };
            return active;
          } catch {
            await sleep(25);
          }
        }
        throw Error("Controller did not become ready");
      } catch (error) {
        await stop();
        throw error;
      }
    }
    let state: Snapshot["state"] = { phase: "disconnected" };
    const selected: string[] = [];
    manager = new CoreManager(
      {
        inspect: singBox.inspect.bind(singBox),
        classifyChange: classifySettingsChange,
        launch: (bin, opts, _tun, signal) =>
          launch(bin, opts as ReturnType<typeof config>["options"], signal),
        guardReplacement: native ? singBox.guardReplacement : undefined,
        check: singBox.check.bind(singBox),
      },
      new OperationQueue(),
      (next) => {
        state = next;
      },
      {
        remember: async (next) => {
          selected.push(next.options.selectedId);
        },
        restoreSettings: async () => false,
      },
    );
    t.diagnostic(
      (await singBox.inspect(binary)).version +
        (native ? " · TUN Linux" : " · loopback"),
    );
    const idleRoutes = await routes();
    await manager.start(() => config("a"));

    async function connect() {
      const signal = timeout();
      const socket = native
        ? net.createConnection(targetPort, target)
        : net.createConnection(inbound, "127.0.0.1");
      track(socket);
      const lines = createInterface({ input: socket, crlfDelay: Infinity });
      const iterator = lines[Symbol.asyncIterator]();
      const cancel = () => socket.destroy();
      signal.addEventListener("abort", cancel, { once: true });
      socket.once("close", () => signal.removeEventListener("abort", cancel));
      await once(socket, "connect", { signal });
      if (!native) {
        socket.write(
          "CONNECT " +
            target +
            ":" +
            targetPort +
            " HTTP/1.1\r\nHost: " +
            target +
            "\r\n\r\n",
        );
        assert.match((await iterator.next()).value ?? "", /^HTTP\/1\.[01] 200/);
        while (true) {
          const line = await iterator.next();
          assert(!line.done);
          if (line.value === "") break;
        }
      }
      return {
        socket,
        async next() {
          return (await iterator.next()).value;
        },
        async request() {
          socket.write("test\n");
          return (await iterator.next()).value;
        },
      };
    }
    async function request() {
      const conn = await connect();
      try {
        return await conn.request();
      } finally {
        conn.socket.destroy();
      }
    }

    async function routes() {
      if (!native) return [];
      return Promise.all([
        exec("ip", ["-o", "link", "show"]),
        exec("ip", ["-4", "route", "show", "table", "all"]),
        exec("ip", ["-6", "route", "show", "table", "all"]),
        exec("ip", ["-4", "rule", "show"]),
        exec("ip", ["-6", "rule", "show"]),
      ]).then((values) =>
        values.map(({ stdout }) => stdout.replace(/ expires \d+sec/g, "")),
      );
    }

    const originalRoutes = await routes();
    const originalUptime = state.startedAt;
    async function checkDns(id: string) {
      if (!native) return;
      const resolver = new Resolver({ timeout: 3000, tries: 1 });
      resolver.setServers(["192.0.2.53"]);
      assert.deepEqual(await resolver.resolve4(id + ".example.test"), [
        "192.0.2.8",
      ]);
      assert.equal(dnsExits.at(-1), id, "DoH uses the current Selector exit");
    }
    const monitor = active!.monitor!;
    const monitored = await connect();
    assert.equal(await monitored.request(), "a");
    const measured = await monitor.read(timeout());
    const live = measured.rows?.find(
      (r) => r.ip === target && r.port === targetPort,
    );
    assert(live);
    assert.equal(live.server, "a · 127.0.0.1:" + profiles[0].port);
    assert.equal(live.route, "VPN");
    assert((live.upload ?? 0) > 0 && (live.download ?? 0) > 0);
    await monitor.close!(live.id, timeout());
    assert(
      !(await monitor.read(timeout())).rows?.some((r) => r.id === live.id),
    );
    monitored.socket.destroy();
    await checkDns("a");
    const survivor = await connect();
    assert.equal(await survivor.request(), "a");
    await manager.switchServer("b", "preserve");
    await checkDns("b");
    assert.equal(await survivor.request(), "a");
    assert.equal(await request(), "b");
    assert.equal(
      hits.get("b"),
      2,
      "preflight and post-switch checks use the new outbound",
    );
    assert.equal(state.startedAt, originalUptime);
    assert.equal(launched, 1);
    assert.deepEqual(await routes(), originalRoutes);

    await assert.rejects(manager.switchServer("offline", "preserve"), {
      code: "config",
    });
    assert.equal(state.serverSwitch?.metrics.commandMs, null);
    await assert.rejects(manager.switchServer("offline", "new-connections"), {
      code: "config",
    });
    assert.equal(await request(), "b");
    assert.equal(state.phase, "connected");
    assert.equal(selected.at(-1), "b");
    assert.equal(launched, 1);

    const first = manager.switchServer("offline", "new-connections");
    const second = manager.switchServer("b", "new-connections");
    const last = manager.switchServer("a", "new-connections");
    await Promise.all([first, second, last]);
    assert.equal(await request(), "a");
    const old = await connect();
    assert.equal(await old.request(), "a");
    const closed = once(old.socket, "close", { signal: timeout() });
    await manager.switchServer("b", "force");
    await closed;
    assert.equal(await request(), "b");
    assert.ok((state.serverSwitch?.metrics.closedConnections ?? 0) >= 1);
    assert.equal(launched, 1);
    assert.deepEqual(await routes(), originalRoutes);
    assert.ok(httpsRequests >= 4);

    if (native) {
      expectGuard = true;
      const before = launched;
      await manager.start(() => config("b", ["b"]), true);
      assert.equal(launched, before + 1);
      assert(!(await guarded()));
      await assert.rejects(
        manager.switchServer("offline", "new-connections", async () =>
          config("offline", ["offline"]),
        ),
        { code: "config" },
      );
      assert.equal(await request(), "b");
      assert.equal(launched, before + 3);
      assert(
        !(await guarded()),
        "firewall lease was released after the rollback",
      );
      expectGuard = false;
    }

    if (process.env.SALO_SWITCH_BENCH !== "1") {
      if (native) {
        unavailable.add("b");
        await assert.rejects(
          manager.switchServer("offline", "preserve", async () =>
            config("offline", ["offline"]),
          ),
          { code: "rollback" },
        );
        assert.equal(state.tunnelRunning, false);
        assert.equal(state.trafficBlocked, true);
        assert(await guarded());
        const before = await observedPackets();
        await sendOutsideTun();
        assert.equal(await observedPackets(), before);
      }
      await manager.stop();
      assert.deepEqual(await routes(), idleRoutes);
      if (native) {
        assert(!(await guarded()));
        assert(
          !(await fs.readdir(dir)).some((name) => name.startsWith("session-")),
        );
      }
      return;
    }
    const count = 20;
    await manager.stop();
    await manager.start(() => config("a"));
    const observed: Record<string, number[]> = {};
    const record = (metric: string, value: number) =>
      (observed[metric] ??= []).push(value);
    for (let i = 0; i < count; i++) {
      const id = i % 2 ? "a" : "b";
      const existing = await connect();
      assert.equal(await existing.request(), i % 2 ? "b" : "a");
      const start = performance.now();
      await manager.switchServer(id, "new-connections");
      const metrics = state.serverSwitch!.metrics;
      record("Selector command", metrics.commandMs!);
      record("Selector route ready", metrics.routeReadyMs!);
      record("Selector first HTTPS reply", metrics.firstRequestMs!);
      assert.equal(await request(), id);
      record(
        "Selector first application reply (includes HTTPS check)",
        performance.now() - start,
      );
      assert.equal(await existing.request(), i % 2 ? "b" : "a");
      existing.socket.destroy();
      record("Selector dropped test TCP sessions", 0);
    }
    for (let i = 0; i < count; i++) {
      const id = i % 2 ? "a" : "b";
      const existing = await connect();
      assert.equal(await existing.request(), i % 2 ? "b" : "a");
      // At Linux TCP level an established connection can wait for retransmit
      // across a TUN teardown. Measure whether it still exchanges traffic.
      const start = performance.now();
      await manager.stop();
      await manager.start(() => config(id));
      record("Stop/start route ready", performance.now() - start);
      await active!.selector!.verify(null, timeout());
      record("Stop/start first HTTPS reply", performance.now() - start);
      assert.equal(await request(), id);
      record(
        "Stop/start first application reply (includes HTTPS check)",
        performance.now() - start,
      );
      existing.socket.write("after restart\n");
      const reply = await Promise.race([
        existing.next().catch(() => undefined),
        sleep(150, "no-reply"),
      ]);
      existing.socket.destroy();
      assert(reply === undefined || reply === "no-reply");
      record("Stop/start test TCP sessions with no reply within 150 ms", 1);
    }
    for (const [label, values] of Object.entries(observed)) {
      values.sort((a, b) => a - b);
      const percentile = (p: number) =>
        values[Math.ceil(p * values.length) - 1].toFixed(2);
      const unit = label.includes("sessions") ? "" : " ms";
      t.diagnostic(
        label +
          " · n=" +
          count +
          " · p50=" +
          percentile(0.5) +
          unit +
          " · p95=" +
          percentile(0.95) +
          unit,
      );
    }
  },
);
