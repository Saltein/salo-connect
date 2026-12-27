import { winwsArgs } from "../electron/platform/zapret-windows.cjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { ZapretService, zapretRelease } from "../electron/zapret-service.cjs";
import {
  linuxZapretPlan,
  monitorLinuxZapret,
} from "../electron/platform/zapret-linux.cjs";
import {
  validateRustSettings,
  readZapretEngine,
  singZapretRules,
  xrayZapretRules,
} from "../electron/zapret-routing.cjs";
import { Store } from "../electron/store.cjs";
import { rustLaunch, rustRepo } from "../electron/platform/zapret-rust.cjs";
import {
  defaultRustSettings,
  defaultZapretFilters,
  type RustSettings,
} from "../src/shared/api/zapret";

const repo = "Sergeydigl3/zapret-discord-youtube-rust";
const tag = "zapret-rust-v2.4.0";
const file = Buffer.from("test");
const asset = (name: string) => ({
  name,
  browser_download_url:
    "https://github.com/" + repo + "/releases/download/" + tag + "/" + name,
  size: file.length,
  digest: "sha256:" + createHash("sha256").update(file).digest("hex"),
});
const release = {
  tag_name: tag,
  prerelease: false,
  draft: false,
  assets: [
    asset("zapret-rust-linux-x86_64"),
    asset("zapret-rust-windows-x86_64.exe"),
  ],
};

test("Rust release selects only exact OS assets and validates versions, host, bounds and SHA-256", () => {
  for (const [platform, index] of [
    ["linux", 0],
    ["win32", 1],
  ] as const) {
    const selected = zapretRelease(release, "rust", platform);
    assert.equal(selected.version, "2.4.0");
    assert.equal(selected.url, release.assets[index].browser_download_url);
    for (const patch of [
      { size: 0 },
      { size: 34e6 },
      { digest: "sha256:00" },
      { browser_download_url: "https://example.test/other" },
    ])
      assert.throws(() =>
        zapretRelease(
          { ...release, assets: [{ ...release.assets[index], ...patch }] },
          "rust",
          platform,
        ),
      );
    for (const patch of [
      { draft: true },
      { prerelease: true },
      { tag_name: "2.4.0" },
      { tag_name: "zapret-rust-v../" },
    ])
      assert.throws(() =>
        zapretRelease({ ...release, ...patch }, "rust", platform),
      );
  }
  assert.throws(() => zapretRelease(release, "flowseal"));
  assert.throws(() => zapretRelease(release, "rust", "darwin"));
  assert.equal(readZapretEngine("flowseal", "win32"), "flowseal");
  for (const platform of ["linux", "win32"]) {
    assert.equal(readZapretEngine("rust", platform), "rust");
    for (const input of ["../rust", {}, ["rust"], null, "winws2"])
      assert.throws(() => readZapretEngine(input, platform));
  }
  assert.throws(() => readZapretEngine("flowseal", "linux"));
});

test("Rust updates and sessions use the Rust repository, isolate saved Flowseal filters and restore routes on failure", async () => {
  const launches: string[] = [];
  let complete = false,
    installs = 0;
  let current = "2.3.0",
    fail = false,
    route = "off",
    crash = () => {};
  const service = new ZapretService(
    async (mode) => {
      route = mode;
    },
    (task) => task(),
    () => {},
    {
      engine: "rust",
      supported: true,
      list: async () => [current],
      resources: async () => complete,
      inspect: async () => ({
        cli: true,
        core: complete,
        pack: complete,
        interfaces: [],
      }),
      test: async () => [],
      fetch: async (url) => {
        const meta =
          url === "https://api.github.com/repos/" + repo + "/releases/latest";
        if (!meta) assert.equal(url, zapretRelease(release, "rust").url);
        return {
          headers: new Headers(),
          body: meta ? Buffer.from(JSON.stringify(release)) : file,
        };
      },
      install: async (version) => {
        current = version;
        installs++;
        complete = true;
      },
      start: async (_version, mode, filters) => {
        assert.ok("ttl" in filters);
        launches.push(filters.strategy);
        if (filters.strategy === "alt4") throw Error("bad strategy");
        if (fail && mode === "youtube") throw Error("start failed");
        let alive = true;
        const done = new Promise<void>((resolve) => {
          crash = () => {
            alive = false;
            resolve();
          };
        });
        return {
          get alive() {
            return alive;
          },
          done,
          stop: async () => crash(),
        };
      },
    },
  );
  await service.check("auto");
  assert.equal(current, "2.4.0");
  assert.equal(service.state.updateError, "");
  complete = false;
  await service.check("notify");
  assert.equal(service.state.rust?.pack, false);
  assert.equal(installs, 1);
  await service.check("auto");
  assert.equal(installs, 2);
  assert.equal(service.state.rust?.core, true);
  await service.check("manual");
  assert.equal(installs, 2);
  await service.testStrategies(["general", "alt2"], "off", defaultRustSettings);
  assert.deepEqual(launches, ["general", "alt2"]);
  assert.deepEqual(
    service.state.batch?.rows.map((r) => r.strategy),
    launches,
  );
  assert.equal(service.state.mode, "off");
  const saved = async () => {};
  await service.configure("discord", saved, {
    ...defaultZapretFilters,
    ipset: "any",
    game: "both",
  });
  const custom: RustSettings = {
    ...defaultRustSettings,
    strategy: "alt5",
    ttl: 6,
  };
  await service.configure("discord", saved, custom);
  await assert.rejects(
    service.configure(
      "discord",
      async () => assert.fail("saved broken strategy"),
      { ...custom, strategy: "alt4" },
    ),
    /bad strategy/,
  );
  assert.deepEqual(launches.slice(-3), ["alt5", "alt4", "alt5"]);
  fail = true;
  await assert.rejects(service.configure("youtube", saved), /start failed/);
  assert.equal(route, "discord");
  assert.equal(service.state.mode, "discord");
  await assert.rejects(service.select("flowseal", saved));
  crash();
  await setImmediate();
  assert.equal(route, "off");
  assert.equal(service.state.running, null);
});

test("Linux capture excludes TUN, loopback and generated traffic and restricts profiles to selected services", () => {
  for (const mode of ["discord", "youtube", "both"] as const) {
    const { args, rules } = linuxZapretPlan(winwsArgs(mode), 22334);
    assert(!args.some((a) => a.startsWith("--wf-")));
    assert(args.includes("--qnum=22334"));
    assert(args.includes("--fwmark=0x40000000"));
    assert.match(rules, /meta mark & 0x40000000 != 0 return/);
    assert.match(rules, /oifname "salo\*" return/);
    assert.match(rules, /iifname "lo" return/);
    assert.match(rules, /queue num 22334 bypass/);
    assert.equal(
      args.join(" ").includes("googlevideo.com"),
      mode !== "discord",
    );
    assert.equal(args.join(" ").includes("discord.com"), mode !== "youtube");
    assert.equal(args.includes("--filter-l7=discord,stun"), mode !== "youtube");
    assert.equal(rules.includes("50000-50100"), mode !== "youtube");
  }
  assert.throws(() => linuxZapretPlan(winwsArgs("both"), NaN));
  assert.throws(() => linuxZapretPlan(winwsArgs("both"), 65536));
  const linux = JSON.stringify(singZapretRules("linux"));
  assert.match(linux, /discord\(\?:ptb\|canary\)/);
  assert(!linux.includes(".exe"));
  assert(JSON.stringify(singZapretRules("win32")).includes(".exe"));
  if (process.platform === "linux")
    assert(
      xrayZapretRules([], "discord").some(
        (r) => Array.isArray(r.process) && r.process.includes("Discord"),
      ),
    );
});

test("Linux helper requires readiness, detects exit and releases via EOF", async () => {
  const helper = (source: string) =>
    spawn(process.execPath, ["-e", source], {
      stdio: ["pipe", "pipe", "ignore"],
    });
  await assert.rejects(
    monitorLinuxZapret(helper('console.log("not ready")')),
    /NFQUEUE/,
  );
  const live = await monitorLinuxZapret(
    helper('console.log("ready");process.stdin.resume()'),
  );
  assert(live.alive);
  await live.stop();
  assert(!live.alive);
  const crashed = await monitorLinuxZapret(
    helper('console.log("ready");process.exitCode=1'),
  );
  await crashed.done;
  assert(!crashed.alive);
});

test("1.1.18 settings retain mode and Flowseal options, then remember manual updates and services while stopped", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-zapret-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const safe = {
    isEncryptionAvailable: () => false,
    encryptString: Buffer.from,
    decryptString: (b: Buffer) => b.toString(),
  };
  const store = new Store(dir, safe);
  const filters = { ...defaultZapretFilters, strategy: "alt2", game: "udp" };
  await fs.writeFile(
    store.file,
    JSON.stringify({
      schemaVersion: 2,
      settings: { zapretMode: "youtube", zapretFilters: filters },
      private: {},
    }),
  );
  await store.load();
  assert.deepEqual(store.data.zapretRustSettings, defaultRustSettings);
  assert.equal(store.data.zapretServices, "youtube");
  assert.equal(
    store.data.zapretEngine,
    process.platform === "win32" ? "flowseal" : "rust",
  );
  assert.equal(store.data.zapretAutoUpdate, true);
  await store.save({
    ...store.data,
    zapretMode: "off",
    zapretEngine: "rust",
    zapretAutoUpdate: false,
    zapretRustSettings: { ...defaultRustSettings, strategy: "alt7", ttl: 7 },
  });
  const restored = new Store(dir, safe);
  await restored.load();
  assert.deepEqual(restored.data.zapretFilters, filters);
  assert.deepEqual(restored.data.zapretRustSettings, {
    ...defaultRustSettings,
    strategy: "alt7",
    ttl: 7,
  });
  assert.equal(restored.data.zapretServices, "youtube");
  assert.equal(restored.data.zapretAutoUpdate, false);
  assert.equal(restored.data.zapretEngine, "rust");
});

test("Rust IPC rejects unknown options, invalid IPs and unsafe interface, blob or strategy names", () => {
  for (const invalid of [
    { ttl: 2 },
    { ttl: 21 },
    { ttl: 3.1 },
    { ttl: "auto" },
    { interfaceName: "lo" },
    { interfaceName: "tun0" },
    { interfaceName: 'eth0" accept' },
    { interfaceName: "eth0\n" },
    { backend: "shell" },
    { strategy: "../../other" },
    { fakeDiscord: "__proto__" },
    { fakeGame: "../other.bin" },
    { customIps: "10.1.1.1/33" },
    { customIps: "2001::a/129" },
    { customIps: "1.2.3.4/2/3" },
    { customIps: "invalid" },
    { udpPorts: "1234;exit" },
    { extra: true },
  ])
    assert.throws(() =>
      validateRustSettings({ ...defaultRustSettings, ...invalid }),
    );
  assert.equal(
    validateRustSettings({
      ...defaultRustSettings,
      customIps: "192.0.2.0/24, 2001:db8::1",
    }).customIps,
    "192.0.2.0/24,2001:db8::1",
  );
});

test("Rust launch reads selected file, uses v2 TTL, UDP blobs, custom IPs and merged capture ranges", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-recipe-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, rustRepo));
  await fs.writeFile(
    path.join(dir, rustRepo, "general (ALT3).bat"),
    'start "%BIN%winws2.exe" --wf-tcp-out=80 --wf-udp-out=443 %YoutubeWSOptions% --new --name="IP Quic" --ipset="%LISTS%ipset-all.txt" --lua-desync=fake:blob=ACTIVE_DISCORD:ip_ttl=3 --lua-desync=fake:blob=ACTIVE_GAME:ip6_autottl=1,5-20',
  );
  const settings: RustSettings = {
    ...defaultRustSettings,
    strategy: "alt3",
    game: "both",
    ipset: "loaded",
    ttl: 8,
    fakeDiscord: "stun2.bin",
    fakeGame: "stun.bin",
    customIps: "192.0.2.0/24",
  };
  const { args } = await rustLaunch(dir, "both", settings);
  const plan = linuxZapretPlan(args, 44532, "eth0");
  assert(plan.args.includes("--ipset-ip=192.0.2.0/24"));
  for (const id of ["stun", "stun2"])
    assert(
      plan.args.includes(
        "--lua-desync=fake:blob=" +
          id +
          ":ip_autottl=1,8-20:ip6_autottl=1,8-20",
      ),
    );
  assert(plan.args.includes("--lua-init=@../lua/wssize-retry.lua"));
  assert(!plan.args.some((a) => a.startsWith("--wf-")));
  assert.match(plan.rules, /oifname != "eth0" return/);
  assert.match(plan.rules, /udp dport \{ 443,1024-65535 \}/);
  assert.throws(() => linuxZapretPlan(args, 44532, 'eth0";flush'));
  assert.throws(() =>
    linuxZapretPlan(["--wf-tcp-out=80;drop", args[1]], 44532),
  );
});
