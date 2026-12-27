import test from "node:test";
import assert from "node:assert/strict";
import { CoreManager, type ConnectionConfig } from "../electron/core.cjs";
import { CoreRegistry } from "../electron/core-registry.cjs";
import { type CoreAdapter, OperationQueue } from "../electron/core-adapter.cjs";
import {
  compileXray,
  currentPool,
  runtimeRouting,
} from "../electron/xray-config.cjs";
import {
  parseSubscription,
  parseUri,
  publicProfile,
} from "../electron/subscription.cjs";
import { legacyProfile } from "../electron/profile-routing.cjs";
import { XrayControl } from "../electron/xray-control.cjs";
import { previewForCore } from "../electron/routing-preview.cjs";
import { downloadSubscription } from "../electron/net.cjs";
import { presets } from "../src/shared/api/routing";

const proxy = parseUri("trojan://synthetic@127.0.0.1:23456");
const options = { selectedId: proxy.id, profiles: [proxy] };
const native = {
  remarks: "Сервер",
  log: { access: "/untrusted" },
  inbounds: [{ listen: "0.0.0.0", protocol: "tun" }],
  api: { listen: "0.0.0.0:1234" },
  outbounds: [
    {
      protocol: "trojan",
      tag: "remote",
      settings: {
        address: "127.0.0.1",
        port: 23456,
        password: "PRIVATE_MARKER",
      },
    },
    { protocol: "freedom", tag: "direct" },
  ],
  routing: {
    domainStrategy: "IPIfNonMatch",
    rules: [{ ip: ["geoip:private"], outboundTag: "direct" }],
  },
};
const signal = new AbortController().signal;
test("provider JSON remains exact and private; runtime owns listeners and keeps ordered native policy", () => {
  const text = "  " + JSON.stringify(native, null, 2) + "\n";
  const p = parseSubscription(text).profiles[0];
  assert.equal(p.nativeXray, text);
  assert(!JSON.stringify(publicProfile(p)).includes("PRIVATE_MARKER"));
  const c = compileXray({ selectedId: p.id, profiles: [p] }, "/private/api");
  assert.equal(c.api.listen, "/private/api");
  assert.equal(c.inbounds.length, 1);
  assert.equal(c.log.access, "none");
  assert.equal(c.outbounds[0].tag, "provider-remote");
  assert.equal(c.routing.rules.at(-1)?.outboundTag, "provider-direct");
  assert.equal(c.routing.domainStrategy, "IPIfNonMatch");
  assert.throws(
    () =>
      compileXray(
        { selectedId: p.id, profiles: [p], routing: presets[0] },
        "/s",
      ),
    /конфликт/,
  );
  const array = " \n" + JSON.stringify([native, native]) + "\n";
  assert.equal(parseSubscription(array).original?.text, array);
});
test("unsupported native rules, external files and disabled TLS verification fail closed", () => {
  for (const change of [
    {
      routing: {
        rules: [{ domain: ["ext:untrusted.dat:cn"], outboundTag: "direct" }],
      },
    },
    {
      routing: {
        rules: [{ ip: ["!!ext-ip:untrusted.dat:cn"], outboundTag: "direct" }],
      },
    },
    {
      routing: {
        rules: [{ inboundTag: ["provider-tun"], outboundTag: "direct" }],
      },
    },
    {
      outbounds: [
        {
          ...native.outbounds[0],
          streamSettings: {
            security: "tls",
            tlsSettings: { allowInsecure: true },
          },
        },
      ],
    },
    {
      outbounds: [
        { ...native.outbounds[0], streamSettings: { sockopt: { mark: 32 } } },
      ],
    },
  ])
    assert.throws(
      () => parseSubscription(JSON.stringify({ ...native, ...change })),
      { code: "incompatible" },
    );
});
test("universal compilation keeps ordered GeoSite, GeoIP, processes and balancer members", () => {
  const routing = legacyProfile({}, false);
  routing.rules = [
    {
      id: "g",
      name: "Geo",
      enabled: true,
      action: { type: "group", ids: [proxy.id] },
      condition: {
        operator: "and",
        children: [
          { field: "processName", value: "browser.exe" },
          {
            operator: "or",
            children: [
              { field: "geoSite", value: "geosite:youtube" },
              { field: "geoIP", value: "geoip:private" },
            ],
          },
        ],
      },
    },
  ];
  for (const os of ["win32", "linux"]) {
    const c = compileXray({ ...options, routing }, "/s", true, os);
    assert.deepEqual(
      c.routing.rules
        .filter((r) => r.ruleTag.startsWith("rule-g"))
        .map(({ process, domain, ip }) => [process, domain, ip]),
      [
        [["browser.exe"], ["geosite:youtube"], undefined],
        [["browser.exe"], undefined, ["geoip:private"]],
      ],
    );
    assert.deepEqual(c.routing.balancers[0].selector, ["node-" + proxy.id]);
    assert.equal(c.inbounds[0].protocol, "tun");
  }
  routing.rules[0].condition = {
    operator: "not",
    children: [{ field: "processName", value: "firefox" }],
  };
  assert.throws(() => compileXray({ ...options, routing }, "/s"), /Geo.*NOT/);
  assert.throws(
    () =>
      compileXray({ ...options, profiles: [{ ...proxy, type: "tuic" }] }, "/s"),
    /tuic/,
  );
  assert.throws(() => compileXray(options, "/s", true, "unsupported"), /TUN/);
});
function fixture(
  kind: "sing-box" | "xray",
  trace: string[],
  bad: () => boolean = () => false,
): CoreAdapter {
  return {
    inspect: async () => ({
      version: kind,
      clashApi: false,
      amneziaWG: false,
      tags: [],
    }),
    check: async () => {
      trace.push("check " + kind);
    },
    guardReplacement: async () => {
      trace.push("guard");
      return async () => {
        trace.push("unblock");
      };
    },
    launch: async () => {
      trace.push("start " + kind);
      if (bad()) throw Error("отказ запуска Xray");
      let end!: () => void;
      return {
        engine: kind,
        done: new Promise<void>((r) => {
          end = r;
        }),
        stop: async () => {
          trace.push("stop " + kind);
          end();
        },
        measure: async (id) => ({ id, ms: 1, error: null }),
      };
    },
  };
}
test("automatic selection uses source, routing, concrete check and explicit choice reports its own failure", async () => {
  const trace: string[] = [];
  const sing = fixture("sing-box", trace),
    xr = fixture("xray", trace),
    registry = new CoreRegistry(sing, xr);
  const paths = { "sing-box": "/bin/sing-box", xray: "/bin/xray" };
  const resolve = (
    o: ConnectionConfig["options"],
    choice: "auto" | "sing-box" | "xray" = "auto",
  ) => registry.resolve({ binary: "", options: o }, choice, paths, signal);
  assert.equal((await resolve(options)).binary, paths["sing-box"]);
  const nativeProfile = parseSubscription(JSON.stringify(native)).profiles[0];
  assert.equal(
    (await resolve({ profiles: [nativeProfile], selectedId: nativeProfile.id }))
      .binary,
    paths.xray,
  );
  await assert.rejects(
    resolve(
      { profiles: [nativeProfile], selectedId: nativeProfile.id },
      "sing-box",
    ),
    /нативный документ Xray/,
  );
  sing.check = async () => {
    throw Error("сборка без Clash API");
  };
  assert.equal((await resolve(options)).binary, paths.xray);
  await assert.rejects(resolve(options, "sing-box"), /Clash API/);
});
test("switch stops the only TUN before starting another and restores the previous engine on failure", async () => {
  const trace: string[] = [];
  let bad = false;
  const registry = new CoreRegistry(
    fixture("sing-box", trace),
    fixture("xray", trace, () => bad),
  );
  const manager = new CoreManager(registry, new OperationQueue(), () => {});
  const base = { binary: "/bin/sing-box", options };
  const next = { binary: "/bin/xray", options };
  await manager.start(() => base);
  await manager.start(() => next, true);
  await manager.start(() => base, true);
  bad = true;
  await assert.rejects(
    manager.start(() => next, true),
    /восстановлено.*отказ запуска/,
  );
  assert.equal(manager.phase, "connected");
  await manager.stop();
  assert.deepEqual(
    trace.filter((s) => !s.startsWith("check")),
    [
      "start sing-box",
      "guard",
      "stop sing-box",
      "start xray",
      "unblock",
      "guard",
      "stop xray",
      "start sing-box",
      "unblock",
      "guard",
      "stop sing-box",
      "start xray",
      "start sing-box",
      "unblock",
      "stop sing-box",
    ],
  );
});
test("failed routing RPC restores previous ordered rules and removes a partially added outbound", async () => {
  const before = compileXray(options, "/sock", false);
  const p2 = parseUri("trojan://test@127.0.0.2:23456"),
    routing = legacyProfile({}, false);
  routing.fallback = { type: "server", id: p2.id };
  const after = compileXray(
    { ...options, profiles: [proxy, p2], routing },
    "/sock",
    false,
  );
  let tags = before.outbounds.map((o) => o.tag),
    rules = before.routing.rules,
    fail = true;
  const service = new XrayControl(before, async (cmd, args, input) => {
    switch (cmd) {
      case "lso":
        return JSON.stringify({ outbounds: tags.map((tag) => ({ tag })) });
      case "lsrules":
        return JSON.stringify({ rules });
      case "ado":
        tags.push((input as { outbounds: { tag: string }[] }).outbounds[0].tag);
        break;
      case "rmo":
        tags = tags.filter((t) => t !== args![0]);
        break;
      case "adrules":
        rules = (input as { routing: { rules: typeof rules } }).routing.rules;
        if (fail) {
          fail = false;
          throw Error("RPC");
        }
        break;
    }
    return "{}";
  });
  await assert.rejects(service.apply(after, signal), /RPC/);
  assert.deepEqual(
    tags,
    before.outbounds.map((o) => o.tag),
  );
  assert.deepEqual(rules, before.routing.rules);
});

test("an incompatible native subscription never retries as a policy-free URI list", async (t) => {
  let calls = 0;
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        ++calls === 1
          ? JSON.stringify({ ...native, routing: { script: "unsupported" } })
          : "trojan://synthetic@127.0.0.1:23456",
      ),
  );
  await assert.rejects(downloadSubscription("https://provider.invalid/sub"), {
    code: "incompatible",
  });
  assert.equal(calls, 1);
});
test("draft previews work offline with unused native nodes and redact provider credentials", () => {
  const p = parseSubscription(JSON.stringify(native)).profiles[0];
  const mixed = {
    ...options,
    profiles: [proxy, p],
    switchCandidates: [p.id, proxy.id],
  };
  const paths = {
    "sing-box": "/not-installed/sing-box",
    xray: "/not-installed/xray",
  };
  const sing = previewForCore(mixed, "sing-box", paths);
  assert(!sing.includes("PRIVATE_MARKER"));
  const xr = JSON.parse(
    previewForCore({ ...mixed, selectedId: p.id }, "auto", paths),
  );
  assert.equal(xr.outbounds[0].tag, "provider-remote");
  assert(!JSON.stringify(xr).includes("PRIVATE_MARKER"));
});

test("only current routes follow Xray selection and compound policies stay isolated", () => {
  const second = parseUri("trojan://synthetic@127.0.0.2:23456");
  const compound = parseSubscription(JSON.stringify(native)).profiles[0];
  const single = parseSubscription(
    JSON.stringify({ outbounds: [native.outbounds[0]] }),
  ).profiles[0];
  const profiles = [proxy, second, compound, single];
  const switchCandidates = profiles.map((p) => p.id);
  const probe = {
    port: 11000,
    qualityPort: 11001,
    ids: switchCandidates,
    secret: "test",
  };
  const routing = legacyProfile({}, false);
  routing.rules[0].action = { type: "server", id: proxy.id };
  const base = { profiles, selectedId: proxy.id, switchCandidates };
  const cfg = compileXray(
    { ...base, routing },
    "/s",
    true,
    "linux",
    undefined,
    probe,
  );
  const rule = (tag: string) =>
    cfg.routing.rules.find((r) => r.ruleTag === tag)!;
  for (const tag of ["system-probe", "system-resolver", "fallback"])
    assert.equal(rule(tag).balancerTag, currentPool);
  assert.equal(rule("rule-old-0-0").outboundTag, "node-" + proxy.id);
  assert.equal(rule("quality-" + second.id).outboundTag, "node-" + second.id);
  assert.deepEqual(
    cfg.routing.balancers[0].selector,
    [proxy, second, single].map((p) => "node-" + p.id),
  );
  assert.deepEqual(runtimeRouting(cfg).balancers[0].selector, [
    "node-" + proxy.id,
  ]);
  for (const selectedId of [compound.id, single.id]) {
    const next = compileXray(
      { ...base, selectedId },
      "/s",
      true,
      "win32",
      undefined,
      probe,
    );
    assert.equal(
      next.routing.balancers.some((b) => b.tag === currentPool),
      selectedId === single.id,
    );
  }
  const include = compileXray(
    { ...base, mode: "include", destinations: ["example.org"] },
    "/s",
    true,
    "linux",
    undefined,
    probe,
  );
  assert.equal(
    include.routing.rules.find((r) => r.ruleTag === "system-resolver")
      ?.outboundTag,
    "direct",
  );
});
