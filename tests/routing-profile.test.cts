import { compileXray } from "../electron/xray-config.cjs";
import { manualTestProfiles } from "./routing-fixtures.cjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  blankProfile,
  availablePresets,
  presets,
  type RoutingProfile,
  type RoutingCondition,
  type RoutingAction,
} from "../src/shared/api/routing";
import { readProfile, compilePolicy } from "../electron/profile-routing.cjs";
import { ConfigCompiler } from "../electron/config.cjs";
import { routingPreview } from "../electron/routing-preview.cjs";
import { parseUri } from "../electron/subscription.cjs";
import { SettingsService, type StoreData } from "../electron/store.cjs";
import {
  ConnectionService,
  SettingsConfigHistory,
} from "../electron/connection-service.cjs";
import { CoreManager } from "../electron/core.cjs";
import { OperationQueue } from "../electron/core-adapter.cjs";
import { warnings } from "../src/features/RoutingProfiles/warnings";
import type { Snapshot } from "../src/shared/api/contracts";
const n = parseUri("trojan://synthetic-NL@nl.example:443"),
  g = parseUri("trojan://synthetic-DE@de.example:443");
const data = { profiles: [n, g], ruleSets: [] } as unknown as Snapshot;
const chrome: RoutingCondition = { field: "processName", value: "chrome.exe" };
const youtube: RoutingCondition = { field: "suffix", value: "youtube.com" };
function rule(id: string, condition: RoutingCondition, action: RoutingAction) {
  return { id, name: id, enabled: true, condition, action };
}
const profile: RoutingProfile = {
  ...blankProfile,
  id: "personal",
  fallback: { type: "direct" },
  rules: [
    rule(
      "video",
      { operator: "and", children: [chrome, youtube] },
      { type: "server", id: n.id },
    ),
    rule(
      "chat",
      { field: "processName", value: "Discord.exe" },
      { type: "server", id: g.id },
    ),
    rule(
      "steam",
      { field: "processName", value: "steam.exe" },
      { type: "direct" },
    ),
  ],
};
const base = {
  selectedId: n.id,
  profiles: [n, g],
  controller: "127.0.0.1:1234",
  secret: "synthetic-api-secret",
  corePath: "/opt/sing-box",
  platform: "linux",
};
const compile = (routing: RoutingProfile) =>
  ConfigCompiler.compile({ ...base, routing });

test("manual profiles support two assigned exits, rule order and an intentional SRS rejection", () => {
  for (const preset of manualTestProfiles) {
    const routing = readProfile(preset);
    if (routing.id === "builtin-test-missing-srs") {
      assert.throws(() => compile(routing), /Набор правил недоступен/);
      continue;
    }
    if (routing.id === "builtin-test-rule-order") {
      assert(
        warnings(routing, data).some((message) =>
          message.includes("перекрыто"),
        ),
      );
      continue;
    }
    routing.rules[0].action = { type: "server", id: n.id };
    routing.rules[1].action = { type: "server", id: g.id };
    const config = compile(routing);
    assert.deepEqual(
      config.route.rules.slice(3, 5).map((rule) => rule.outbound),
      [`node-${n.id}`, `node-${g.id}`],
    );
  }
});

test("system rules precede ordered terminals, each AND operand has its own matcher", () => {
  const c = compile(profile);
  assert.deepEqual(c.route.rules.slice(0, 3), [
    { process_path: ["/opt/sing-box"], action: "route", outbound: "direct" },
    { action: "sniff" },
    { protocol: "dns", action: "hijack-dns" },
  ]);
  assert.deepEqual(c.route.rules[3], {
    type: "logical",
    mode: "and",
    rules: [
      { process_name: ["chrome.exe"] },
      { domain_suffix: ["youtube.com"] },
    ],
    action: "route",
    outbound: "node-" + n.id,
  });
  assert.deepEqual(
    c.route.rules.slice(3).map((r) => r.outbound),
    ["node-" + n.id, "node-" + g.id, "direct"],
  );
  assert.equal(c.route.final, "direct");
  assert.equal(c.dns.servers[1].detour, "node-" + n.id);
  assert.deepEqual(c.dns.servers[0], {
    tag: "bootstrap",
    type: "https",
    server: "1.1.1.1",
    tls: { enabled: true, server_name: "cloudflare-dns.com" },
    detour: undefined,
  });
  assert(c.dns.reverse_mapping);
  assert.deepEqual(
    c.outbounds.map((o) => o.tag),
    ["node-" + n.id, "node-" + g.id, "direct"],
  );
  const reorder = compile({
    ...profile,
    rules: [profile.rules[1], profile.rules[0]],
  });
  assert.equal(reorder.route.rules[3].outbound, "node-" + g.id);
});

test("Windows process matchers accept case and separator variants with exact boundaries", () => {
  const c = ConfigCompiler.compile({
    ...base,
    platform: "win32",
    corePath: "C:/Program Files (x86)/VPN/sing-box.exe",
    routing: profile,
  });
  const [self] = c.route.rules[0].process_path_regex as string[];
  const [discord] = c.route.rules[4].process_path_regex as string[];
  const match = (pattern: string, value: string) => {
    assert(pattern.startsWith("(?i)"));
    return new RegExp(pattern.slice(4), "i").test(value);
  };
  assert(match(self, "c:\\program files (x86)\\vpn\\SING-BOX.EXE"));
  assert(!match(self, "C:\\Program Files x86\\VPN\\sing-box.exe"));
  assert(match(discord, "C:\\Apps\\DISCORD.EXE"));
  assert(!match(discord, "C:\\Apps\\NotDiscord.exe"));
});

test("an enabled DNS protocol rule is rejected instead of silently bypassing its action", () => {
  const dns = rule(
    "dns",
    { field: "protocol", value: "dns" },
    { type: "block" },
  );
  const old = readProfile({ ...profile, rules: [dns] });
  assert.throws(() => compile(old), { code: "config" });
  old.rules[0].enabled = false;
  assert.doesNotThrow(() => compile(old));
});
test("nested NOT/OR, port range, CIDR and reject fallback", () => {
  const p = {
    ...profile,
    rules: [
      rule(
        "r",
        {
          operator: "not",
          children: [
            {
              operator: "or",
              children: [
                { field: "portRange", value: "53-80" },
                { field: "cidr", value: "2001:db8::/32" },
              ],
            },
          ],
        },
        { type: "current" },
      ),
    ],
    fallback: { type: "block" } as const,
  };
  const c = compile(p);
  assert.deepEqual(c.route.rules[3].rules, [
    {
      type: "logical",
      mode: "or",
      rules: [{ port_range: ["53:80"] }, { ip_cidr: ["2001:db8::/32"] }],
    },
  ]);
  assert.equal(c.route.rules[3].invert, true);
  assert.deepEqual(c.route.rules.at(-1), {
    inbound: ["tun-in"],
    action: "reject",
  });
});
test("selector and urltest only include requested server members", () => {
  const c = compile({
    ...profile,
    rules: [rule("sel", chrome, { type: "group", ids: [g.id, n.id] })],
    fallback: { type: "auto", ids: [n.id, g.id] },
  });
  assert.deepEqual(
    c.outbounds.filter((o) => o.tag.startsWith("group-")),
    [
      {
        type: "selector",
        tag: "group-0",
        outbounds: ["node-" + g.id, "node-" + n.id],
      },
      {
        type: "urltest",
        tag: "group-1",
        outbounds: ["node-" + n.id, "node-" + g.id],
      },
    ],
  );
  assert.equal(c.route.final, "group-1");
});
test("unavailable enabled target or local dataset cannot degrade to direct", () => {
  const id = "a".repeat(64),
    target = rule("lost", chrome, { type: "server", id: "missing" });
  assert.throws(() => compile({ ...profile, rules: [target] }), /недоступен/);
  assert.doesNotThrow(() =>
    compile({ ...profile, rules: [{ ...target, enabled: false }] }),
  );
  for (const field of ["geoSite", "geoIP", "ruleSet"] as const) {
    const p = {
      ...profile,
      rules: [rule("set", { field, value: id }, { type: "block" })],
    };
    assert.throws(() => compile(p), /Набор правил недоступен/);
    const c = ConfigCompiler.compile({
      ...base,
      routing: p,
      ruleSetFiles: { [id]: "trusted.srs" },
    });
    assert.deepEqual(c.route.rule_set, [
      {
        type: "local",
        tag: "set-" + id,
        format: "binary",
        path: "trusted.srs",
      },
    ]);
  }
});
test("import validation rejects ambiguous groups, duplicate IDs and invalid ports", () => {
  for (const bad of [
    { field: "portRange", value: "443-42" },
    { operator: "and", children: [] },
    { operator: "not", children: [chrome, youtube] },
    { field: "ruleSet", value: "../private" },
  ]) {
    assert.throws(() =>
      readProfile({
        ...profile,
        rules: [{ ...profile.rules[0], condition: bad }],
      }),
    );
  }
  assert.throws(() =>
    readProfile({ ...profile, rules: [profile.rules[0], profile.rules[0]] }),
  );
  for (const p of presets) assert.deepEqual(readProfile(p), p);
  assert.equal(
    compilePolicy(readProfile(profile), n.id, {}, "linux").rules.length,
    3,
  );
});
test("public preview suppresses nested provider data and controller secret", () => {
  const p = {
    ...n,
    outbound: {
      ...n.outbound,
      transport: { headers: { Host: "sensitive-header" } },
    },
  };
  const text = routingPreview(
    { ...base, profiles: [p, g], routing: profile },
    base.corePath,
  );
  for (const secret of [
    "synthetic-NL",
    "synthetic-DE",
    "synthetic-api-secret",
    "sensitive-header",
  ])
    assert(!text.includes(secret));
  assert.equal(JSON.parse(text).route.rules[4].outbound, "node-" + g.id);
});
test("warns about a broader preceding domain with conflicting action", () => {
  const p = {
    ...profile,
    rules: [
      rule("parent", youtube, { type: "direct" }),
      rule(
        "child",
        { field: "domain", value: "www.youtube.com" },
        { type: "block" },
      ),
    ],
  };
  assert(
    warnings(p, data).some(
      (x) => x.includes("перекрыто") && x.includes("другим действием"),
    ),
  );
});
test("warns about intersecting port ranges with different actions", () => {
  const p = {
    ...profile,
    rules: [
      rule("one", { field: "portRange", value: "500-600" }, { type: "block" }),
      rule(
        "two",
        { field: "portRange", value: "550-650" },
        { type: "current" },
      ),
    ],
  };
  assert(warnings(p, data).some((n) => n.includes("пересекаются")));
});
test("migration keeps original settings, ordered legacy rules and explicit activation", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-policy-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const vault = {
    isEncryptionAvailable: () => false,
    encryptString: Buffer.from,
    decryptString: (v: Buffer) => v.toString(),
  };
  const store = new SettingsService(dir, vault);
  const apps = [{ kind: "name", value: "discord.exe" }],
    destinations = ["youtube.com"];
  await fs.writeFile(
    store.file,
    JSON.stringify({
      schemaVersion: 1,
      settings: {
        apps,
        destinations,
        mode: "include",
        theme: "dark",
        corePath: "test",
        selectedId: n.id,
      },
      private: { profiles: [n, g], subscriptions: [] },
    }),
  );
  await store.load();
  assert.equal(store.data.routingEditor, "simple");
  assert.equal(store.data.appliedRouting, null);
  const migrated = store.data.routingProfiles[0];
  assert.deepEqual(
    migrated.rules.map((r) => r.condition),
    [
      youtube,
      { field: "lan", value: "" },
      { field: "processName", value: "discord.exe" },
    ],
  );
  await store.save({ ...store.data, routingProfiles: [migrated, profile] });
  const reopened = new SettingsService(dir, vault);
  await reopened.load();
  assert.deepEqual(reopened.data.apps, apps);
  assert.equal(reopened.data.theme, "dark");
  assert.equal(reopened.data.appliedRouting, null);
  await reopened.save({ ...reopened.data, routingEditor: "advanced" });
  const editorOnly = await new SettingsService(dir, vault).load();
  assert.equal(editorOnly.routingEditor, "advanced");
  assert.equal(editorOnly.appliedRouting, null);
  const adapter = {
    inspect: async () => ({
      version: "test",
      tags: [],
      clashApi: true,
      amneziaWG: false,
    }),
    guardReplacement: async () => async () => {},
    launch: async () => ({
      done: new Promise<void>(() => {}),
      stop: async () => {},
      measure: async (id: string) => ({ id, ms: 1, error: null }),
    }),
  };
  const core = new CoreManager(
    adapter,
    new OperationQueue(),
    () => {},
    new SettingsConfigHistory(reopened),
  );
  const service = new ConnectionService(core, () => reopened.data);
  await service.connect();
  assert.equal(reopened.data.routingEditor, "advanced");
  await assert.rejects(
    service.apply(
      () => profile,
      async () => {
        throw Error("check failed");
      },
    ),
  );
  assert.equal(core.phase, "connected");
  assert.equal(reopened.data.appliedRouting, null);
  await service.apply(
    () => profile,
    async (c) => {
      assert.equal(c.options.profiles.length, 2);
    },
  );
  assert.deepEqual(reopened.data.appliedRouting, profile);
  const oldSettings = JSON.parse(await fs.readFile(reopened.file, "utf8"));
  delete oldSettings.settings.routingEditor;
  await fs.writeFile(reopened.file, JSON.stringify(oldSettings));
  const migratedEditor = await new SettingsService(dir, vault).load();
  assert.equal(migratedEditor.routingEditor, "advanced");
  assert.deepEqual(migratedEditor.appliedRouting, profile);
  await reopened.save({
    ...reopened.data,
    routingProfiles: [{ ...profile, fallback: { type: "block" } }],
  });
  assert.deepEqual(reopened.data.appliedRouting, profile);
  let markWritten!: () => void;
  let resume!: () => void;
  const written = new Promise<void>((resolve) => {
    markWritten = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const save = reopened.save.bind(reopened);
  t.mock.method(reopened, "save", async (candidate: StoreData) => {
    await save(candidate);
    if (candidate.appliedRouting === null) {
      markWritten();
      await blocked;
    }
  });
  const applying = assert.rejects(
    service.apply(
      () => null,
      async () => {},
    ),
    {
      code: "cancelled",
    },
  );
  await Promise.race([
    written,
    applying.then(() => assert.fail("settings were not written")),
  ]);
  const stopping = core.stop();
  resume();
  await applying;
  await stopping;
  const afterCancellation = await new SettingsService(dir, vault).load();
  assert.deepEqual(afterCancellation.appliedRouting, profile);
  assert.deepEqual(afterCancellation.lastWorking?.options.routing, profile);
  await fs.writeFile(reopened.file, "{");
  const recovered = await new SettingsService(dir, vault).load();
  assert.deepEqual(recovered.appliedRouting, profile);
  assert.deepEqual(recovered.lastWorking?.options.routing, profile);
  assert.equal(recovered.routingEditor, "advanced");
  await service.connect();
  await service.apply(
    () => null,
    async () => {},
  );
  assert.equal(core.phase, "connected");
  const switched = await new SettingsService(dir, vault).load();
  assert.equal(switched.routingEditor, "simple");
  assert.equal(switched.appliedRouting, null);
  assert.deepEqual(switched.apps, apps);
  assert.deepEqual(switched.destinations, destinations);
  assert.equal(switched.mode, "include");
  await core.stop();
});

test("the Russian sites exception only routes matching domains directly on both cores", () => {
  assert.deepEqual(
    presets.map((p) => p.id),
    ["builtin-full", "builtin-smart", "builtin-except-ru"],
  );
  const routing = readProfile(
    presets.find((p) => p.id === "builtin-except-ru"),
  );
  const category = "geosite:category-ru";
  const policy = compilePolicy(
    routing,
    n.id,
    { [category]: "/test/category.srs" },
    "linux",
  );
  assert.deepEqual(
    policy.rules[0].rules,
    ["ru", "xn--p1ai", "su"].map((v) => ({ domain_suffix: [v] })),
  );
  assert.deepEqual(policy.rules[1].rule_set, ["set-" + category]);
  assert(policy.rules.every((r) => r.outbound === "direct"));
  assert.equal(policy.final, "node-" + n.id);
  assert.throws(
    () => compilePolicy(routing, n.id, {}, "linux"),
    /geosite:category-ru/,
  );
  const xray = compileXray({ ...base, routing }, "/s");
  assert.deepEqual(
    xray.routing.rules
      .filter((r) => r.outboundTag === "direct" && r.domain)
      .map((r) => r.domain),
    [["domain:ru"], ["domain:xn--p1ai"], ["domain:su"], [category]],
  );
  assert.equal(xray.routing.rules.at(-1)?.outboundTag, "node-" + n.id);
});

test("retired templates remain available only when applied and keep stored rules", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-retired-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new SettingsService(dir, {
    isEncryptionAvailable: () => false,
    encryptString: Buffer.from,
    decryptString: (v: Buffer) => v.toString(),
  });
  const old = {
    ...manualTestProfiles[0],
    id: "builtin-gaming",
    name: "Gaming",
  };
  await fs.writeFile(
    store.file,
    JSON.stringify({
      schemaVersion: 2,
      settings: { appliedRouting: old, routingProfiles: [profile] },
      private: { profiles: [], subscriptions: [] },
    }),
  );
  const loaded = await store.load();
  assert.deepEqual(loaded.routingProfiles, [profile]);
  assert.deepEqual(availablePresets(loaded.appliedRouting).at(-1), old);
  assert.equal(
    availablePresets(null).some((p) => p.id === old.id),
    false,
  );
});
