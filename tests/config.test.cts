import test from "node:test";
import assert from "node:assert/strict";
import {
  buildConfig,
  classifySettingsChange,
  selectedOutbound,
} from "../electron/config.cjs";
import { parseUri } from "../electron/subscription.cjs";
const p = parseUri(
  "vless://00000000-0000-4000-8000-000000000001@server.example:443?security=tls",
);
const opts = {
  profiles: [p],
  selectedId: p.id,
  controller: "127.0.0.1:12345",
  secret: "test",
  corePath: "/opt/sing-box",
  platform: "linux",
};
const node = `node-${p.id}`;
test("all traffic uses selected node; LAN and DNS rules present", () => {
  const c = buildConfig(opts);
  assert.equal(c.route.final, node);
  assert.equal(c.inbounds[0].type, "tun");
  assert(c.route.rules.some((r) => r.action === "hijack-dns"));
  assert(c.route.rules.some((r) => r.ip_is_private && r.outbound === "direct"));
  assert.equal(c.dns.servers[1].detour, node);
  assert.equal(
    "domain_resolver" in c.outbounds[0] && c.outbounds[0].domain_resolver,
    "bootstrap",
  );
});
test("include mode routes selected process by path/name, everything else direct", () => {
  const c = buildConfig({
    ...opts,
    mode: "include",
    apps: [
      { kind: "path", value: "/usr/bin/firefox" },
      { kind: "name", value: "chrome" },
    ],
  });
  assert.equal(c.route.final, "direct");
  assert.deepEqual(
    c.route.rules.find((r) => r.process_path?.includes("/usr/bin/firefox"))
      ?.process_path,
    ["/usr/bin/firefox"],
  );
  assert.equal(c.route.rules.find((r) => r.process_name)?.outbound, node);
  assert.equal(c.dns.servers[1].detour, undefined);
});
test("exclude mode routes selected apps direct and rest VPN", () => {
  const c = buildConfig({
    ...opts,
    mode: "exclude",
    apps: [{ kind: "name", value: "foo.exe" }],
  });
  assert.equal(c.route.final, node);
  assert.equal(c.route.rules.find((r) => r.process_name)?.outbound, "direct");
});
test("no TUN for probe, local authenticated controller", () => {
  const c = buildConfig({ ...opts, tun: false });
  assert.deepEqual(c.inbounds, []);
  assert.equal(c.experimental.clash_api.external_controller, opts.controller);
  assert.equal(c.experimental.clash_api.secret, opts.secret);
});
test("empty split selection and missing profile rejected", () => {
  assert.throws(() => buildConfig({ ...opts, mode: "include" }));
  assert.throws(() => buildConfig({ ...opts, selectedId: "bad" }));
});

test("classifies compiled changes and preserves the Selector for routing and DNS", () => {
  const second = { ...p, id: "another" };
  const current = {
    binary: opts.corePath,
    options: {
      profiles: [p, second],
      selectedId: p.id,
      switchCandidates: [p.id, second.id],
    },
  };
  const change = (patch: Partial<typeof current.options>) => ({
    ...current,
    options: { ...current.options, ...patch },
  });
  const compiled = buildConfig({ ...opts, ...current.options });
  assert.equal(compiled.route.final, selectedOutbound);
  assert.equal(compiled.dns.servers[1].detour, selectedOutbound);
  assert.deepEqual(
    compiled.outbounds.find((outbound) => outbound.tag === selectedOutbound),
    {
      type: "selector",
      tag: selectedOutbound,
      outbounds: [node, "node-another"],
      default: node,
      interrupt_exist_connections: false,
    },
  );
  assert.equal(
    classifySettingsChange(current, structuredClone(current)),
    "none",
  );
  assert.equal(
    classifySettingsChange(current, change({ selectedId: second.id })),
    "api",
  );
  assert.equal(
    classifySettingsChange(current, change({ switchCandidates: [p.id] })),
    "config",
  );
  assert.equal(
    classifySettingsChange(current, { ...current, binary: "/other/sing-box" }),
    "core-restart",
  );
  const awg = { ...second, awg: { allowed: ["192.0.2.0/24"] } };
  assert.equal(
    classifySettingsChange(
      current,
      change({ profiles: [p, awg], selectedId: awg.id }),
    ),
    "tun-recreate",
  );
});
test("Windows has no Linux-only auto_redirect option", () => {
  assert.equal(
    buildConfig({ ...opts, platform: "win32" }).inbounds[0].auto_redirect,
    undefined,
  );
});
