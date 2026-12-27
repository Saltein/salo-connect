import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import net from "node:net";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { SingBoxAdapter } from "../electron/sing-box-adapter.cjs";
import { probeHost } from "../electron/xray-probe.cjs";
import { XrayAdapter } from "../electron/xray-adapter.cjs";
import { parseSubscription } from "../electron/subscription.cjs";
import { qualityDefaults } from "../src/shared/api/quality";
for (const kind of ["sing-box", "xray"] as const)
  test(
    kind + " sends each quality probe through its assigned VPN outbound",
    { timeout: 60000 },
    async (t) => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "quality-core-"));
      t.after(() => fs.rm(dir, { recursive: true, force: true }));
      const cert = path.join(dir, "cert"),
        key = path.join(dir, "key");
      await promisify(execFile)("openssl", [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1,DNS:" + probeHost,
        "-keyout",
        key,
        "-out",
        cert,
      ]);
      const pem = await fs.readFile(cert, "utf8");
      const old = tls.getCACertificates();
      tls.setDefaultCACertificates([...old, pem]);
      t.after(() => tls.setDefaultCACertificates(old));
      let downloads = 0;
      const handle: http.RequestListener = (req, res) => {
        if (req.url === "/download") {
          downloads++;
          res.end(Buffer.alloc(1024 * 1024));
        } else if (req.url === "/offline") res.writeHead(503).end();
        else res.writeHead(204).end();
      };
      async function listen(server: http.Server) {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        t.after(() => {
          server.closeAllConnections();
          server.close();
        });
        return (server.address() as net.AddressInfo).port;
      }
      const securePort = await listen(
        https.createServer({ key: await fs.readFile(key), cert: pem }, handle),
      );
      const plainPort = await listen(http.createServer(handle));
      const hits = [0, 0];
      const profiles = await Promise.all(
        hits.map(async (_, i) => {
          const proxy = http.createServer();
          proxy.on("connect", (req, socket, head) => {
            const port =
              req.url === probeHost + ":443"
                ? securePort
                : Number(req.url?.split(":").at(-1));
            if (![securePort, plainPort].includes(port)) {
              socket.destroy();
              return;
            }
            hits[i]++;
            const upstream = net.connect(port, "127.0.0.1", () => {
              socket.write("HTTP/1.1 200 OK\r\n\r\n");
              if (head.length) upstream.write(head);
              upstream.pipe(socket).pipe(upstream);
            });
            socket.on("error", () => upstream.destroy());
            upstream.on("error", () => socket.destroy());
            socket.on("close", () => upstream.destroy());
            upstream.on("close", () => socket.destroy());
          });
          const port = await listen(proxy);
          return {
            id: "p" + i,
            name: "p" + i,
            type: "http",
            port,
            server: "127.0.0.1",
            outbound: { type: "http", server: "127.0.0.1", server_port: port },
          };
        }),
      );
      const bin =
        kind === "sing-box"
          ? (process.env.SING_BOX_BIN ?? kind)
          : (process.env.XRAY_BIN ?? kind);
      const adapter =
        kind === "sing-box"
          ? new SingBoxAdapter(dir, () => {})
          : new XrayAdapter(() => {});
      const signal = AbortSignal.timeout(45000);
      const session = await adapter.launch(
        bin,
        {
          profiles,
          selectedId: "p0",
          switchCandidates: kind === "xray" ? ["p0", "p1"] : undefined,
        },
        false,
        signal,
      );
      const httpsUrl = "https://127.0.0.1:" + securePort;
      const q = {
        ...qualityDefaults,
        httpsUrl,
        httpUrl: "http://127.0.0.1:" + plainPort,
        services: [httpsUrl + "/offline"],
        downloadUrl: httpsUrl + "/download",
      };
      try {
        if (kind === "xray") {
          const selector = session.selector!;
          await selector.verify("p1", signal);
          await selector.verify(null, signal);
          assert.deepEqual(hits, [1, 1]);
          await selector.select("p1", signal);
          assert.equal(await selector.current(signal), "p1");
          await selector.verify(null, signal);
          assert.deepEqual(hits, [1, 2]);
        }
        for (const i of [1, 0]) {
          const before = [...hits];
          const fast = await session.quality!.run(
            profiles[i].id,
            q,
            false,
            signal,
            true,
          );
          assert.notEqual(fast.ms, null);
          assert.equal(fast.attempts, 1);
          assert.equal(fast.warmMs, null);
          assert.equal(hits[i], before[i] + 1);
          assert.equal(hits[1 - i], before[1 - i]);
          const previous = [...hits];
          const r = await session.quality!.run(
            profiles[i].id,
            q,
            i === 0,
            signal,
          );
          assert.notEqual(r.ms, null);
          assert.notEqual(r.warmMs, null);
          assert.notEqual(r.jitterMs, null);
          assert.notEqual(r.httpMs, null);
          assert.notEqual(r.connectMs, null);
          assert.equal(r.services[0].ms, null);
          assert.equal(r.attempts, 5);
          assert.equal(r.failed, 1);
          assert.equal(downloads, i === 1 ? 0 : 1);
          assert.equal(r.mbps !== null, i === 0);
          assert(hits[i] > previous[i]);
          assert.equal(hits[1 - i], previous[1 - i]);
        }
      } finally {
        await session.stop();
      }
      const provider =
        kind === "sing-box"
          ? {
              outbounds: [
                ...profiles.map((p) => ({ ...p.outbound, tag: p.id })),
                {
                  tag: "LTE Auto",
                  type: "selector",
                  outbounds: ["p0", "p1"],
                  default: "p1",
                },
              ],
            }
          : {
              remarks: "LTE Auto",
              outbounds: [
                { tag: "direct", protocol: "freedom" },
                ...profiles.map((p) => ({
                  tag: p.id,
                  protocol: "http",
                  settings: { servers: [{ address: p.server, port: p.port }] },
                })),
              ],
              routing: {
                balancers: [
                  {
                    tag: "LTE Auto",
                    selector: ["p1"],
                    strategy: { type: "roundRobin" },
                  },
                ],
                rules: [{ network: "tcp", balancerTag: "LTE Auto" }],
              },
            };
      const group = parseSubscription(JSON.stringify(provider)).profiles.find(
        (p) => p.name === "LTE Auto",
      )!;
      const grouped = await adapter.launch(
        bin,
        { profiles: [group], selectedId: group.id },
        false,
        signal,
      );
      try {
        const previous = [...hits];
        const sample = await grouped.quality!.run(group.id, q, false, signal);
        assert.notEqual(sample.ms, null);
        assert.equal(hits[0], previous[0]);
        assert(hits[1] > previous[1]);
      } finally {
        await grouped.stop();
      }
    },
  );
