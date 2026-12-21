import test from "node:test";
import assert from "node:assert/strict";
import {
  parseSubscription,
  parseUri,
  publicProfile,
} from "../electron/subscription.cjs";
const uuid = "00000000-0000-4000-8000-000000000001";
const b64 = (x: string) => Buffer.from(x).toString("base64");
const vless = `vless://${uuid}@example.com:443?security=reality&type=tcp&flow=xtls-rprx-vision&pbk=publickey&sid=1234&sni=example.org&fp=chrome#%D0%A2%D0%B5%D1%81%D1%82`;
test("VLESS REALITY and stable profile ID", () => {
  const p = parseUri(vless);
  assert.equal(p.name, "Тест");
  assert.equal(p.outbound.uuid, uuid);
  assert.equal(p.outbound.tls?.reality?.public_key, "publickey");
  assert.equal(p.outbound.flow, "xtls-rprx-vision");
  assert.equal(parseUri(vless.replace("Тест", "other")).id, p.id);
  assert.equal(
    parseUri(vless.replace("#%D0%A2%D0%B5%D1%81%D1%82", "#other")).id,
    p.id,
  );
  assert(!("outbound" in publicProfile(p)));
});
test("Base64, deduplication, skipped transport", () => {
  const p = parseSubscription(
    b64(
      [
        vless,
        vless.replace("#%D0%A2%D0%B5%D1%81%D1%82", "#duplicate"),
        vless.replace("type=tcp", "type=unsupported"),
      ].join("\n"),
    ),
  );
  assert.equal(p.profiles.length, 1);
  assert.equal(p.warnings.length, 1);
  assert.match(p.warnings[0], /unsupported/);
});
test("VMess uses decoded endpoint and websocket", () => {
  const p = parseUri(
    "vmess://" +
      b64(
        JSON.stringify({
          add: "vm.example",
          port: "443",
          id: uuid,
          ps: "VM",
          net: "ws",
          tls: "tls",
          host: "host.example",
          path: "/a",
        }),
      ),
  );
  assert.equal(p.server, "vm.example");
  assert.equal(p.port, 443);
  assert.equal(p.outbound.transport?.headers?.Host, "host.example");
  assert.equal(p.outbound.tls?.server_name, "vm.example");
});
test("SIP002 and legacy Shadowsocks", () => {
  const a = parseUri(
    "ss://" + b64("aes-256-gcm:abc:def") + "@ss.example:8388#A",
  );
  const b = parseUri(
    "ss://" + b64("aes-256-gcm:abc:def@ss.example:8388") + "#B",
  );
  assert.equal(a.outbound.password, "abc:def");
  assert.equal(a.id, b.id);
});
test("VLESS TLS gRPC and WS", () => {
  const a = parseUri(
    `vless://${uuid}@example.com:443?security=tls&type=grpc&serviceName=foo#A`,
  );
  assert.equal(a.outbound.transport?.service_name, "foo");
  const b = parseUri(
    `vless://${uuid}@example.com:443?security=tls&type=ws&path=%2Fa&host=ws.example#B`,
  );
  assert.equal(b.outbound.transport?.path, "/a");
});
test("Trojan and Hysteria2", () => {
  assert.equal(
    parseUri("trojan://abc%21@t.example:443?sni=t.example#T").outbound.password,
    "abc!",
  );
  const p = parseUri(
    "hy2://abc@h.example:443?obfs=salamander&obfs-password=x#H",
  );
  assert.equal(p.outbound.obfs?.password, "x");
});
test("IPv6 endpoint and unknown scheme", () => {
  const p = parseUri(`vless://${uuid}@[2001:db8::1]:443?security=tls`);
  assert.equal(p.server, "2001:db8::1");
  assert.throws(() => parseSubscription("https://example.com"), /Не найдено/);
});
test("sing-box JSON ignores provider routing and excludes dependent outbounds", () => {
  const p = parseSubscription(
    JSON.stringify({
      outbounds: [
        {
          type: "vless",
          server: "x.example",
          server_port: 443,
          uuid,
          tag: "X",
        },
        { type: "direct", tag: "direct" },
        {
          type: "vless",
          server: "y.example",
          server_port: 443,
          uuid,
          tag: "Y",
          detour: "X",
        },
      ],
      route: { final: "direct" },
    }),
  );
  assert.equal(p.profiles.length, 1);
  assert.match(p.warnings[0], /Запись 2 «Y»/);
});
test("provider verification overrides import as ordinary verified TLS", () => {
  const cleanUri = `vless://${uuid}@example.com:443?security=tls&sni=cert.example`;
  const expected = parseUri(cleanUri);
  for (const flag of ["allowInsecure=1", "insecure=true"]) {
    assert.deepEqual(parseUri(cleanUri + "&" + flag), expected);
  }
  const clash = parseSubscription(
    JSON.stringify({
      proxies: [
        {
          type: "vless",
          uuid,
          server: "example.com",
          port: 443,
          tls: true,
          servername: "cert.example",
          "skip-cert-verify": true,
        },
      ],
    }),
  );
  assert.deepEqual(clash.profiles[0].outbound, expected.outbound);
  assert.deepEqual(clash.warnings, []);
});
test("skipped records identify the server from provider metadata", () => {
  const vmess = "vmess://" + b64(JSON.stringify({ ps: "Москва", port: 0 }));
  const bad = "ss://hidden?plugin=x#%D0%A2%D0%B5%D1%81%D1%82";
  const { warnings } = parseSubscription(
    [vless, vmess, bad, "ss://hidden"].join("\n"),
  );
  assert.match(warnings[0], /^Запись 2 «Москва»:/);
  assert.match(warnings[1], /^Запись 3 «Тест»:/);
  assert.match(warnings[2], /^Запись 4:/);
  assert.ok(warnings.every((w) => !w.includes("hidden")));
  assert.throws(
    () => parseSubscription(JSON.stringify({ proxies: [{ name: "Париж" }] })),
    /Запись 1 «Париж»/,
  );
});
test("reject arbitrary file paths", () => {
  assert.throws(
    () =>
      parseSubscription(
        JSON.stringify({
          outbounds: [
            {
              type: "trojan",
              server: "x.example",
              server_port: 443,
              password: "abc",
              tls: { enabled: true, certificate_path: "/private/file" },
            },
          ],
        }),
      ),
    /Не найдено/,
  );
});
test("Clash JSON and REALITY", () => {
  const p = parseSubscription(
    JSON.stringify({
      proxies: [
        {
          name: "Clash",
          type: "vless",
          server: "a.example",
          port: 443,
          uuid,
          tls: true,
          servername: "test.example",
          "reality-opts": { "public-key": "abc", "short-id": "ff" },
          "client-fingerprint": "chrome",
        },
      ],
    }),
  );
  assert.equal(p.profiles[0].outbound.tls?.reality?.short_id, "ff");
});
test("invalid input preserves error", () => {
  for (const x of ["", "not a subscription", "<html>login</html>", "ss://bad"])
    assert.throws(() => parseSubscription(x));
});
let yamlAvailable = true;
try {
  require.resolve("yaml");
} catch {
  yamlAvailable = false;
}
test(
  "Clash YAML parser with real YAML dependency",
  { skip: !yamlAvailable },
  () => {
    const p = parseSubscription(
      `proxies:\n  - name: YAML test\n    type: vless\n    server: x.example\n    port: 443\n    uuid: ${uuid}\n    tls: true\n    network: ws\n    ws-opts:\n      path: /ws\n`,
    );
    assert.equal(p.profiles[0].name, "YAML test");
    assert.equal(p.profiles[0].outbound.transport?.path, "/ws");
  },
);

test("EasyGo-style VLESS records preserve native transport options", () => {
  const base = `vless://${uuid}@vpn.example:443?security=tls&`;
  const grpc =
    "type=grpc&mode=multi&serviceName=foo%2Fbar&authority=grpc.example";
  const xhttp =
    "type=xhttp&headerType=none&pqv=&extra=" +
    encodeURIComponent(
      JSON.stringify({ xPaddingBytes: "100-200", noGRPCHeader: true }),
    );
  const result = parseSubscription(
    [
      base + grpc,
      base + xhttp,
      base + xhttp.replace("none", "http"),
      base + "type=xhttp&extra=%7B%22downloadSettings%22%3A%7B%7D%7D",
    ].join("\n"),
  );
  assert.equal(result.warnings.length, 2);
  assert.equal(result.profiles.length, 2);
  const [g, x] = result.profiles.map(
    (p) => JSON.parse(p.nativeXray!).outbounds[0].streamSettings,
  );
  assert.deepEqual(g.grpcSettings, {
    serviceName: "foo/bar",
    authority: "grpc.example",
    multiMode: true,
  });
  assert.equal(x.xhttpSettings.xPaddingBytes, "100-200");
  assert.equal(x.xhttpSettings.noGRPCHeader, true);
});
