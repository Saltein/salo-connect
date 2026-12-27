import { presets } from "../src/shared/api/routing";
import { freePort } from "../electron/net.cjs";
import { XrayControl } from "../electron/xray-control.cjs";
import test from "node:test";
import assert from "node:assert/strict";
import { XrayAdapter } from "../electron/xray-adapter.cjs";
import { parseUri, parseSubscription } from "../electron/subscription.cjs";
import { legacyProfile } from "../electron/profile-routing.cjs";
import {
  compileXray,
  currentPool,
  runtimeRouting,
} from "../electron/xray-config.cjs";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { connect, type AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
const bin = process.env.XRAY_BIN ?? "xray";
const signal = new AbortController().signal;
const exec = promisify(execFile);

test("official Xray validates TUN, DAT categories and rejects missing GeoSite", async () => {
  const adapter = new XrayAdapter(() => {});
  const p = parseUri("trojan://synthetic@127.0.0.1:12345");
  const routing = legacyProfile({}, false);
  routing.rules[0].condition = {
    operator: "and",
    children: [
      { field: "geoSite", value: "geosite:youtube" },
      { field: "geoIP", value: "geoip:private" },
    ],
  };
  const o = { selectedId: p.id, profiles: [p], routing };
  await adapter.check(bin, o, signal);
  for (const profile of presets)
    await adapter.check(bin, { ...o, routing: profile }, signal);
  routing.rules[0].condition = {
    field: "geoSite",
    value: "geosite:salo-category-missing",
  };
  await assert.rejects(adapter.check(bin, o, signal), /GeoIP\/GeoSite/);
});
test("official Xray validates translated URI, native XHTTP and proxy transports", async () => {
  const adapter = new XrayAdapter(() => {});
  const uuid = "00000000-0000-4000-8000-000000000001";
  const cases = [
    parseUri(
      "vless://" +
        uuid +
        "@127.0.0.1:443?security=tls&type=xhttp&mode=auto&headerType=none&extra=%7B%22xPaddingBytes%22%3A%22100-200%22%7D",
    ),
    parseUri(
      "vless://" +
        uuid +
        "@127.0.0.1:443?security=tls&type=grpc&mode=multi&serviceName=test&authority=test.example",
    ),
    parseUri(
      "vless://" +
        uuid +
        "@gateway.example:443?security=tls&type=ws&path=%2Ftest",
    ),
    parseUri("hy2://secret@127.0.0.1:8443?obfs=salamander&obfs-password=test"),
    ...["vmess", "shadowsocks", "http", "socks"].map(
      (type) =>
        parseSubscription(
          JSON.stringify({
            outbounds: [
              {
                type,
                server: "127.0.0.1",
                server_port: 23456,
                ...(type === "vmess"
                  ? { uuid }
                  : type === "shadowsocks"
                    ? { method: "aes-128-gcm", password: "secret" }
                    : { username: "test", password: "secret" }),
              },
            ],
          }),
        ).profiles[0],
    ),
  ];
  for (const p of cases)
    await adapter.check(bin, { profiles: [p], selectedId: p.id }, signal);
});
test("official authenticated-by-filesystem API confirms balancer overrides and apply/undo of rules and outbounds", async () => {
  const adapter = new XrayAdapter(
    () => {},
    undefined,
    () => true,
  );
  const first = parseUri("trojan://test@127.0.0.1:12345");
  const second = parseUri("trojan://test@127.0.0.1:12346");
  const base = { profiles: [first], selectedId: first.id };
  const session = await adapter.launch(bin, base, false, signal);
  try {
    const initial = await session.xrayStatus!();
    assert.equal(initial.upload, null);
    const monitor = await session.monitor!.read(signal);
    assert.equal(monitor.rows, null);
    assert.equal(monitor.total.upload, null);
    assert(monitor.outbounds instanceof Map);
    assert.equal(session.monitor!.close, undefined);
    await session.setZapretMode!("discord", signal);
    assert(
      (await session.xrayStatus!()).rules.includes("zapret-discord-process"),
    );
    const routing = legacyProfile({}, false);
    routing.rules[0].action = { type: "group", ids: [first.id, second.id] };
    const undo = await session.applyPolicy!(
      { ...base, profiles: [first, second], routing },
      signal,
    );
    assert(undo);
    const after = await session.xrayStatus!();
    assert(after.outbounds.includes("node-" + second.id));
    assert(after.rules.includes("zapret-domains"));
    const pool = after.pools[0];
    assert.deepEqual(
      pool.members.sort(),
      ["node-" + first.id, "node-" + second.id].sort(),
    );
    await assert.rejects(session.xrayBalance!(pool.tag, "direct"));
    await session.xrayBalance!(pool.tag, "node-" + second.id);
    assert.equal(
      (await session.xrayStatus!()).pools[0].override,
      "node-" + second.id,
    );
    await session.xrayBalance!(pool.tag, null);
    assert.equal((await session.xrayStatus!()).pools[0].override, null);
    await undo();
    await session.setZapretMode!("off", signal);
    assert.deepEqual((await session.xrayStatus!()).rules, initial.rules);
    assert.deepEqual(
      (await session.xrayStatus!()).outbounds.sort(),
      initial.outbounds.sort(),
    );
  } finally {
    await session.stop();
  }
});

test("Xray switches installed nodes, isolates the internal pool and keeps the selected exit across rule updates", async () => {
  const first = parseUri("trojan://synthetic@127.0.0.1:12345");
  const second = parseUri("trojan://synthetic@127.0.0.1:12346");
  const base = {
    profiles: [first, second],
    selectedId: first.id,
    switchCandidates: [first.id, second.id],
  };
  const adapter = new XrayAdapter(() => {});
  const session = await adapter.launch(bin, base, false, signal);
  try {
    const selector = session.selector!;
    assert.deepEqual(selector.ids, base.switchCandidates);
    assert.deepEqual((await session.xrayStatus!()).pools, []);
    await assert.rejects(
      session.xrayBalance!(currentPool, "node-" + second.id),
    );
    await assert.rejects(selector.select("unknown", signal));
    await selector.select(second.id, signal);
    assert.equal(await selector.current(signal), second.id);
    await session.setZapretMode!("discord", signal);
    assert.equal(await selector.current(signal), second.id);
    const undo = await session.applyPolicy!(
      { ...base, selectedId: second.id, routing: legacyProfile({}, false) },
      signal,
    );
    assert(undo);
    assert.equal(await selector.current(signal), second.id);
    await undo();
    assert.equal(await selector.current(signal), second.id);
    await selector.select(first.id, signal);
    assert.equal(await selector.current(signal), first.id);
  } finally {
    await session.stop();
  }
});

// Only a fresh Linux network namespace with a single loopback device is
// accepted. The test deliberately leaves the host DNS service out of scope.
test(
  "isolated Linux TUN routes by actual process and counts payload bytes",
  {
    skip: process.env.SALO_XRAY_NETNS !== "1",
    timeout: 30000,
  },
  async (t) => {
    assert.equal(process.platform, "linux");
    const ip = (...args: string[]) => exec("ip", args);
    const links = JSON.parse((await ip("-j", "link")).stdout) as {
      ifname: string;
    }[];
    assert.deepEqual(
      links.map((l) => l.ifname),
      ["lo"],
    );
    assert.match(process.env.SALO_PARENT_NETNS ?? "", /^net:\[\d+\]$/);
    assert.notEqual(
      await fs.readlink("/proc/self/ns/net"),
      process.env.SALO_PARENT_NETNS,
    );
    await ip("link", "set", "lo", "up");
    await ip("link", "add", "uplink", "type", "dummy");
    await ip("addr", "add", "192.0.2.1/24", "dev", "uplink");
    await ip("link", "set", "uplink", "up");
    await ip("route", "add", "default", "dev", "uplink", "metric", "100");
    const before = (await ip("route", "show")).stdout;
    async function exit(marker: string) {
      const proxy = http.createServer();
      proxy.on("connect", (req, socket) => {
        socket.on("error", () => {});
        socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
        if (req.url?.endsWith(":18082")) {
          socket.on("data", () => socket.write(marker));
        } else {
          socket.once("data", () =>
            socket.end(
              "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nsalo",
            ),
          );
        }
      });
      proxy.listen(0, "127.0.0.1");
      await once(proxy, "listening");
      t.after(() => proxy.close());
      return parseSubscription(
        JSON.stringify({
          outbounds: [
            {
              type: "http",
              server: "127.0.0.1",
              server_port: (proxy.address() as AddressInfo).port,
            },
          ],
        }),
      ).profiles[0];
    }
    const p = await exit("first"),
      other = await exit("second");
    const switchCandidates = [p.id, other.id];
    const routing = legacyProfile({}, false);
    routing.rules = [
      {
        id: "node",
        name: "Node process",
        enabled: true,
        condition: {
          field: "processPath",
          value: await fs.realpath(process.execPath),
        },
        action: { type: "current" },
      },
    ];
    routing.fallback = { type: "block" };
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-xr-it-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const socket = path.join(dir, "api");
    const cfg = compileXray(
      { selectedId: p.id, profiles: [p, other], routing, switchCandidates },
      socket + ",0600",
      true,
      process.platform,
      undefined,
      {
        port: await freePort(),
        qualityPort: await freePort(),
        ids: switchCandidates,
        secret: "isolated-test",
      },
      true,
    );
    const tun = cfg.inbounds.find((i) => i.protocol === "tun")!;
    Object.assign(tun.settings, { autoSystemDnsToGateway: false });
    const file = path.join(dir, "runtime.json");
    await fs.writeFile(
      file,
      JSON.stringify({ ...cfg, routing: runtimeRouting(cfg) }),
      { mode: 0o600 },
    );
    const child = spawn(bin, ["run", "-c", file], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (c) => {
      output = (output + c).slice(-2000);
    });
    child.stderr.resume();
    const stopped = once(child, "exit");
    try {
      for (let i = 0; i < 120 && !output.includes("26.11.9 started"); i++) {
        assert.equal(child.exitCode, null, "fixture core exited: " + output);
        await sleep(50);
      }
      assert(output.includes("26.11.9 started"), output);
      assert.match(
        (await ip("route", "get", "198.18.11.1")).stdout,
        /dev salo-xray/,
      );
      const response = await fetch("http://198.18.11.1:18080", {
        signal: AbortSignal.timeout(6000),
      });
      assert.equal(await response.text(), "salo");
      const api = async (cmd: string, ...args: string[]) =>
        (await exec(bin, ["api", cmd, "-s", "unix://" + socket, ...args]))
          .stdout;
      const counters = JSON.parse(
        await api("statsquery", "-pattern", "inbound>>>tun>>>traffic>>>"),
      ).stat as { name: string; value: string }[];
      for (const dir of ["uplink", "downlink"])
        assert(Number(counters.find((c) => c.name.endsWith(dir))?.value) > 0);
      const control = new XrayControl(cfg, (cmd, args) =>
        api(cmd, ...(args ?? [])),
      );
      const sample = await control.sample(
        signal,
        new Map([["node-" + p.id, p.name]]),
      );
      assert(
        (sample.total.download ?? 0) > 0 && (sample.total.upload ?? 0) > 0,
      );
      const exit = sample.outbounds?.get("node-" + p.id);
      assert(exit && exit.route === "VPN" && exit.server.includes(p.name));
      assert((exit.bytes.upload ?? 0) > 0 && (exit.bytes.download ?? 0) > 0);
      assert.equal(sample.rows, null);
      assert.equal((await fs.stat(socket)).mode & 0o777, 0o600);
      const open = async () => {
        const socket = connect(18082, "198.18.11.1");
        socket.on("error", () => {});
        t.after(() => {
          socket.destroy();
        });
        await once(socket, "connect", { signal: AbortSignal.timeout(3000) });
        return async () => {
          const data = once(socket, "data", {
            signal: AbortSignal.timeout(3000),
          });
          socket.write("ping");
          return (await data)[0].toString();
        };
      };
      assert.equal(await control.selected(signal), p.id);
      const old = await open();
      assert.equal(await old(), "first");
      await control.select(other.id, signal);
      assert.equal(await control.selected(signal), other.id);
      assert.equal(await (await open())(), "second");
      assert.equal(await old(), "first");
      await control.select(p.id, signal);
      assert.equal(await (await open())(), "first");
      await api("rmrules", "rule-node-0");
      await assert.rejects(
        fetch("http://198.18.11.1:18081", {
          signal: AbortSignal.timeout(1500),
        }),
      );
    } finally {
      child.kill();
      await stopped;
    }
    assert.equal((await ip("route", "show")).stdout, before);
    assert(!(await ip("-brief", "link")).stdout.includes("salo-xray"));
  },
);
