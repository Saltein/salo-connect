import { manualTestProfiles } from "./routing-fixtures.cjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import http from "node:http";
import { createSocket } from "node:dgram";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { api, freePort } from "../electron/net.cjs";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { ConfigCompiler } from "../electron/config.cjs";
import { parseUri } from "../electron/subscription.cjs";
import { readProfile } from "../electron/profile-routing.cjs";
import {
  blankProfile,
  presets,
  type Field,
  type RoutingRule,
} from "../src/shared/api/routing";

const exec = promisify(execFile);

// Explicit opt-in via npm run test:routing-core. Never start a tunnel.
test("installed sing-box accepts all templates, matchers and outbound types", async (t) => {
  const binary = process.env.SING_BOX_BIN || "sing-box";
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-check-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const cli = (args: string[]) =>
    exec(binary, args, { cwd: dir, timeout: 15000 });
  const { stdout } = await cli(["version"]);
  t.diagnostic(stdout.split(/\r?\n/)[0]);
  const source = path.join(dir, "source.json"),
    dataset = path.join(dir, "test.srs");
  await fs.writeFile(
    source,
    JSON.stringify({
      version: 3,
      rules: [{ domain_suffix: ["example.test"] }],
    }),
  );
  await cli(["rule-set", "compile", source, "-o", dataset]);
  const id = createHash("sha256")
    .update(await fs.readFile(dataset))
    .digest("hex");
  const a = parseUri("trojan://synthetic@192.0.2.1:443");
  const b = parseUri("trojan://synthetic@192.0.2.2:443");
  const values: Record<Field, string> = {
    processName: "chrome",
    processPath: "/opt/chrome",
    domain: "www.example.test",
    suffix: "example.test",
    keyword: "example",
    regex: "^www\\.",
    ip: "192.0.2.1",
    cidr: "2001:db8::/32",
    geoSite: id,
    geoIP: id,
    ruleSet: id,
    port: "443",
    portRange: "80-100",
    network: "udp",
    ipVersion: "6",
    protocol: "quic",
    lan: "",
  };
  const rules: RoutingRule[] = (Object.keys(values) as Field[]).map(
    (field) => ({
      id: field,
      name: field,
      enabled: true,
      condition: { field, value: values[field] },
      action: { type: "server", id: b.id },
    }),
  );
  rules.push({
    id: "group",
    name: "Group",
    enabled: true,
    condition: {
      operator: "and",
      children: [
        { field: "processName", value: "discord" },
        {
          operator: "not",
          children: [{ field: "suffix", value: "example.test" }],
        },
      ],
    },
    action: { type: "group", ids: [b.id, a.id] },
  });
  const custom = readProfile({
    ...blankProfile,
    rules,
    fallback: { type: "auto", ids: [a.id, b.id] },
  });
  const readyManualProfiles = manualTestProfiles.filter(
    (profile) => profile.id !== "builtin-test-missing-srs",
  );
  for (const platform of ["linux", "win32"]) {
    for (const profile of [...presets, ...readyManualProfiles, custom]) {
      const file = path.join(dir, "config.json");
      const config = ConfigCompiler.compile({
        platform,
        zapretAvailable: platform === "win32",
        selectedId: a.id,
        profiles: [a, b],
        ruleSetFiles: { [id]: dataset, "geosite:category-ru": dataset },
        corePath: binary,
        routing: readProfile(profile),
        controller: "127.0.0.1:19999",
        secret: "test",
      });
      await fs.writeFile(file, JSON.stringify(config), { mode: 0o600 });
      await cli(["check", "-c", file]);
    }
  }
  const invalid = ConfigCompiler.compile({
    selectedId: a.id,
    profiles: [a, b],
    routing: {
      ...custom,
      rules: [{ ...rules[0], condition: { field: "regex", value: "[" } }],
    },
    controller: "127.0.0.1:19999",
    secret: "test",
  });
  await fs.writeFile(path.join(dir, "invalid.json"), JSON.stringify(invalid), {
    mode: 0o600,
  });
  await assert.rejects(cli(["check", "-c", "invalid.json"]));
});

test("real core routes ordered matches, rejects unmatched traffic and intercepts DNS", async (t) => {
  const binary = process.env.SING_BOX_BIN || "sing-box";
  async function localServer(marker: string, originResponse = marker) {
    const server = http.createServer((_req, res) => res.end(originResponse));
    server.on("connect", (_req, socket) => {
      socket.on("error", () => {});
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.once("data", () =>
        socket.end(
          `HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: ${marker.length}\r\n\r\n${marker}`,
        ),
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return (server.address() as AddressInfo).port;
  }
  async function proxy(id: string) {
    const port = await localServer(id, "unexpected-direct");
    return {
      id,
      name: id,
      server: "127.0.0.1",
      port,
      type: "http",
      outbound: { type: "http", server: "127.0.0.1", server_port: port },
    };
  }
  const a = await proxy("first"),
    b = await proxy("second");
  const direct = await localServer("direct"),
    denied = await localServer("must-be-blocked");
  const dns = createSocket("udp4");
  dns.bind(0, "127.0.0.1");
  await once(dns, "listening");
  t.after(() => dns.close());
  const answer = Buffer.from("c00c000100010000003c0004c000020a", "hex");
  const question = Buffer.from("076578616d706c6504746573740000010001", "hex");
  let queries = 0;
  dns.on("message", (request, source) => {
    queries++;
    const header = Buffer.from("000081800001000100000000", "hex");
    request.copy(header, 0, 0, 2);
    dns.send(
      Buffer.concat([header, question, answer]),
      source.port,
      source.address,
    );
  });
  const inbound = await freePort(),
    dnsInbound = await freePort(),
    apiPort = await freePort();
  const controller = "127.0.0.1:" + apiPort;
  const routing = readProfile({
    ...blankProfile,
    rules: [
      {
        id: "both",
        name: "both",
        enabled: true,
        condition: {
          operator: "and",
          children: [
            { field: "ip", value: "127.0.0.1" },
            { field: "port", value: String(a.port) },
          ],
        },
        action: { type: "server", id: a.id },
      },
      {
        id: "later",
        name: "later",
        enabled: true,
        condition: {
          operator: "or",
          children: [
            { field: "port", value: String(a.port) },
            { field: "port", value: String(b.port) },
          ],
        },
        action: { type: "server", id: b.id },
      },
      {
        id: "origin",
        name: "origin",
        enabled: true,
        condition: { field: "port", value: String(direct) },
        action: { type: "direct" },
      },
    ],
  });
  const config = ConfigCompiler.compile({
    profiles: [a, b],
    selectedId: a.id,
    zapretAvailable: true,
    routing,
    controller,
    secret: "test",
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-route-run-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  // Exercise the production route table. A loopback-only inbound avoids touching OS routes.
  const file = path.join(dir, "config.json");
  await fs.writeFile(
    file,
    JSON.stringify({
      ...config,
      dns: {
        ...config.dns,
        servers: [
          { type: "hosts", tag: "local-sites", predefined: { "www.youtube.com": "127.0.0.1", "discord.com": "127.0.0.1" } },
          {
            type: "udp",
            tag: "remote",
            server: "127.0.0.1",
            server_port: dns.address().port,
          },
        ],
      },
      route: { ...config.route, default_domain_resolver: "local-sites" },
      inbounds: [
        {
          type: "mixed",
          tag: "tun-in",
          listen: "127.0.0.1",
          listen_port: inbound,
        },
        {
          type: "direct",
          tag: "test-dns",
          network: "udp",
          listen: "127.0.0.1",
          listen_port: dnsInbound,
          override_address: "192.0.2.1",
          override_port: 53,
        },
      ],
    }),
    { mode: 0o600 },
  );
  const child = spawn(binary, ["run", "-c", file], {
    cwd: dir,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let error = "";
  child.stderr.on("data", (chunk) => {
    error = (error + chunk).slice(-2000);
  });
  const done = once(child, "close");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await done;
  });
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) break;
    try {
      const r = await fetch("http://" + controller + "/version", {
        headers: { Authorization: "Bearer test" },
        signal: AbortSignal.timeout(200),
      });
      ready = r.ok;
      await r.body?.cancel();
      if (ready) break;
    } catch {
      /* Wait for the loopback listener. */
    }
    await sleep(50);
  }
  assert(ready, error || "core did not start");
  const request = (port: number, host = "127.0.0.1") =>
    new Promise<string>((resolve, reject) => {
      const target = host + ":" + port;
      const req = http.get(
        {
          hostname: "127.0.0.1",
          port: inbound,
          path: "http://" + target + "/",
          headers: { Host: target },
          signal: AbortSignal.timeout(3000),
        },
        (res) => {
          let body = "";
          res.on("data", (chunk) => {
            body += chunk;
          });
          res.once("end", () =>
            res.statusCode === 200
              ? resolve(body)
              : reject(Error("HTTP " + res.statusCode)),
          );
          res.once("error", reject);
        },
      );
      req.once("error", reject);
    });
  assert.equal(await request(a.port), "first");
  assert.equal(await request(b.port), "second");
  assert.equal(await request(direct), "direct");
  await assert.rejects(
    request(denied),
    /HTTP [45]\d{2}|socket hang up|ECONNRESET|aborted/i,
  );
  for (const [mode, youtubeDirect, discordDirect] of [
    ["zapret-youtube", true, false], ["zapret-discord", false, true], ["zapret-both", true, true], ["Rule", false, false],
  ] as const) {
    await api(controller, "test", "/configs", 2000, undefined, { method: "PATCH", body: { mode } });
    assert.equal(await request(b.port, "www.youtube.com"), youtubeDirect ? "unexpected-direct" : "second");
    assert.equal(await request(b.port, "discord.com"), discordDirect ? "unexpected-direct" : "second");
  }
  const client = createSocket("udp4");
  t.after(() => client.close());
  const reply = once(client, "message", { signal: AbortSignal.timeout(3000) });
  const header = Buffer.from("123401000001000000000000", "hex");
  client.send(Buffer.concat([header, question]), dnsInbound, "127.0.0.1");
  const [message] = await reply;
  assert.equal(queries, 1);
  assert.deepEqual(message.subarray(0, 2), header.subarray(0, 2));
  assert.deepEqual(message.subarray(-4), answer.subarray(-4));
});

test("RuleSetManager validates imported JSON and SRS with the installed core", async (t) => {
  const { RuleSetManager, cachePath } =
    await import("../electron/rule-set-manager.cjs");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-core-sets-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const binary = process.env.SING_BOX_BIN || "sing-box";
  const items: import("../src/shared/api/routing").SetResource[] = [];
  const manager = new RuleSetManager(
    dir,
    () => items,
    async (s) => {
      items.push(s);
    },
    () => binary,
    () => {},
  );
  await manager.init();
  const file = path.join(dir, "domains.json"),
    srs = path.join(dir, "domains.srs");
  await fs.writeFile(
    file,
    JSON.stringify({
      version: 3,
      rules: [{ domain_suffix: ["example.test"] }],
    }),
  );
  const local = await manager.importFile(file);
  assert.equal(local.format, "json");
  await exec(binary, ["rule-set", "compile", file, "-o", srs]);
  const compiled = await manager.importFile(srs);
  assert.equal(compiled.format, "srs");
  assert.deepEqual(
    await fs.readFile(cachePath(dir, compiled)),
    await fs.readFile(srs),
  );
  await fs.writeFile(
    file,
    JSON.stringify({ version: 3, rules: [{ domain_regex: ["["] }] }),
  );
  await assert.rejects(manager.importFile(file));
  await fs.writeFile(srs, "SRStruncated");
  await assert.rejects(manager.importFile(srs));
  assert.equal(items.length, 2);
});
