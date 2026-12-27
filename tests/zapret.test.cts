import test from "node:test";
import assert from "node:assert/strict";
import { OperationQueue } from "../electron/core-adapter.cjs";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { ZapretMode } from "../src/shared/api/contracts";
import { ZapretService, zapretRelease } from "../electron/zapret-service.cjs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  readZapretFilters,
  strategies,
  strategyLabel,
  defaultZapretFilters,
  type ZapretFilters,
} from "../src/shared/api/zapret";
import { testZapretEndpoints } from "../electron/zapret-check.cjs";
import {
  prepareFilterResources,
  verifiedRuntime,
  winwsArgs,
} from "../electron/platform/zapret-windows.cjs";
import {
  readZapretMode,
  xrayZapretRules,
  zapretDomains,
} from "../electron/zapret-routing.cjs";

const version = "2.0.10";
const bytes = Buffer.from("archive fixture");
const asset = {
  name: "zapret-discord-youtube-2.0.10.zip",
  browser_download_url:
    "https://github.com/Flowseal/zapret-discord-youtube/releases/download/2.0.10/zapret-discord-youtube-2.0.10.zip",
  digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
  size: bytes.length,
};
const release = {
  tag_name: version,
  draft: false,
  prerelease: false,
  assets: [asset],
};
function fixture(
  options: {
    initialVersions?: string[];
    resources?: () => Promise<boolean>;
    beforeStop?: (filters: ZapretFilters, route: ZapretMode) => void;
    beforeRoute?: (mode: ZapretMode) => void;
    onCrash?: () => void;
    test?: typeof testZapretEndpoints;
  } = {},
) {
  const starts: ZapretFilters[] = [];
  let versions = options.initialVersions ?? ["2.0.9"];
  let downloaded = bytes;
  let installs = 0,
    downloads = 0;
  let route: ZapretMode = "off";
  let exit = () => {};
  let badVersion = "";
  const queue = new OperationQueue();
  const service = new ZapretService(
    async (mode) => {
      options.beforeRoute?.(mode);
      route = mode;
    },
    (task) => queue.run(task),
    () => {},
    {
      supported: true,
      resources: options.resources ?? (async () => true),
      test: options.test ?? (async () => []),
      list: async () => versions,
      install: async (v) => {
        versions = [v, ...versions];
        installs++;
      },
      fetch: async (url) => {
        if (url === asset.browser_download_url) downloads++;
        return {
          headers: new Headers(),
          body:
            url === asset.browser_download_url
              ? downloaded
              : Buffer.from(JSON.stringify(release)),
        };
      },
      start: async (v, _mode, filters) => {
        starts.push(filters);
        if (v === badVersion) throw Error("Несовместимая версия");
        let alive = true;
        const done = new Promise<void>((resolve) => {
          exit = () => {
            alive = false;
            resolve();
          };
        });
        const stop = exit;
        return {
          done,
          stop: async () => {
            options.beforeStop?.(filters, route);
            stop();
          },
          get alive() {
            return alive;
          },
        };
      },
    },
    options.onCrash,
  );
  const configure = (
    mode: ZapretMode,
    persist: () => Promise<void>,
    filters = defaultZapretFilters,
  ) => queue.run(() => service.configure(mode, persist, filters));
  return {
    service,
    queue,
    configure,
    starts,
    count: () => [installs, downloads],
    route: () => route,
    crash: () => exit(),
    corrupt: () => {
      downloaded = Buffer.alloc(bytes.length);
    },
    reject: (v: string) => {
      badVersion = v;
    },
  };
}
const saved = async () => {};
test("stable release identity, bounded download and SHA-256 precede install; retries share one check", async () => {
  for (const invalid of [
    { ...release, draft: true },
    { ...release, tag_name: "../2.0.10" },
    {
      ...release,
      assets: [{ ...asset, browser_download_url: "https://example.test/a" }],
    },
    { ...release, assets: [{ ...asset, digest: null }] },
  ]) {
    assert.throws(() => zapretRelease(invalid));
  }
  const f = fixture();
  await Promise.all([f.service.check(), f.service.check()]);
  await f.service.check();
  assert.deepEqual(f.count(), [1, 1]);
  assert.equal(f.service.state.installed, version);
  const bad = fixture();
  bad.corrupt();
  await bad.service.check();
  assert.deepEqual(bad.count(), [0, 1]);
  assert.match(bad.service.state.updateError, /сумма/);
  assert.equal(bad.service.state.installed, "2.0.9");
});
test("failed settings commit restores previous process and routes; crash withdraws direct rules", async () => {
  const f = fixture();
  await f.configure("discord", saved);
  await assert.rejects(
    f.configure("youtube", async () => {
      throw Error("save failed");
    }),
    /save failed/,
  );
  assert.equal(f.service.state.mode, "discord");
  assert.equal(f.route(), "discord");
  f.crash();
  await setImmediate();
  assert.equal(f.route(), "off");
  assert.equal(f.service.state.running, null);
});
test("new release may fail to start while cached working version remains usable", async () => {
  const f = fixture();
  await f.service.check();
  f.reject(version);
  await f.configure("both", saved);
  assert.equal(f.service.state.running, "2.0.9");
  assert.equal(f.route(), "both");
  await f.configure("off", saved);
  assert.equal(f.route(), "off");
});
test("per-service rules preserve system DNS and original policy; voice and media are scoped", () => {
  const base = [{ ruleTag: "system-dns" }, { ruleTag: "provider-rule-0" }];
  for (const mode of ["discord", "youtube", "both"] as const) {
    const rules = xrayZapretRules(base, mode);
    assert.equal(rules[0], base[0]);
    assert.deepEqual(rules[1].inboundTag, ["tun"]);
    assert.deepEqual(
      rules[1].domain,
      zapretDomains(mode).map((d) => "domain:" + d),
    );
    assert.deepEqual(xrayZapretRules(rules, "off"), base);
    const args = winwsArgs(mode);
    assert.equal(args.includes("--filter-l7=discord,stun"), mode !== "youtube");
    assert.equal(
      zapretDomains(mode).includes("googlevideo.com"),
      mode !== "discord",
    );
    assert.equal(
      zapretDomains(mode).includes("discord.com"),
      mode !== "youtube",
    );
    assert(!zapretDomains(mode).includes("google.com"));
  }
  assert.throws(() => readZapretMode({ enabled: true }));
});

test("filter inputs are bounded and strictly typed; CLI applies only enabled profiles", () => {
  for (const patch of [
    { tcpPorts: "0" },
    { udpPorts: "1-65536" },
    { tcpPorts: "50-40" },
    { udpPorts: "1 --new" },
    { strategy: "custom" },
    { ipset: "../file" },
    { args: "--lua-init" },
    { game: true },
  ])
    assert.throws(() =>
      readZapretFilters({ ...defaultZapretFilters, ...patch }),
    );
  const filters = readZapretFilters({
    ...defaultZapretFilters,
    game: "udp",
    ipset: "loaded",
    udpPorts: "3074, 5000-5010",
    youtubeWS: "ws-disorder2",
    strategy: "alt2",
  });
  const args = winwsArgs("both", filters);
  assert(args.includes("--filter-udp=3074,5000-5010"));
  assert(args.includes("--ipset=../filters/addresses.txt"));
  assert(args.includes("--lua-desync=wssize_compensate"));
  assert(args.some((v) => v.includes("seqovl=652")));
  assert(!args.includes("--filter-tcp=1024-65535"));
  const any = winwsArgs("discord", { ...filters, ipset: "any", game: "both" });
  assert(!any.some((v) => v.startsWith("--ipset=")));
  assert(any.includes("--ipset-exclude=../filters/ipset-exclude.txt"));
  assert(!any.includes("--lua-desync=wssize_compensate"));
  assert(any.includes("--filter-tcp=1024-65535"));
  assert(
    !winwsArgs("both", { ...filters, ipset: "none" }).includes(
      "--filter-udp=3074,5000-5010",
    ),
  );
});
test("editing a running filter restarts with the new options and rolls back if saving fails", async () => {
  const f = fixture();
  await f.configure("both", saved);
  const filters: ZapretFilters = {
    ...defaultZapretFilters,
    game: "tcp",
    ipset: "any",
  };
  await assert.rejects(
    f.configure(
      "both",
      async () => {
        throw Error("disk");
      },
      filters,
    ),
    /disk/,
  );
  assert.deepEqual(f.starts, [
    defaultZapretFilters,
    filters,
    defaultZapretFilters,
  ]);
  assert.equal(f.route(), "both");
  await f.configure("both", saved, filters);
  await f.configure("both", saved, filters);
  assert.equal(f.starts.length, 4);
});
test("re-fetch same release once to supplement a 1.1.12 install", async () => {
  let complete = false;
  const f = fixture({ resources: async () => complete });
  await f.service.check();
  await f.service.check();
  complete = true;
  await f.service.check();
  assert.deepEqual(f.count(), [2, 2]);
});
test("loaded IPSet chooses actual release list over the disabled marker", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-ipset-"));
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  for (const file of [
    "ipset-exclude.txt",
    "list-exclude.txt",
    "wssize-compensate.lua",
    "wssize-retry.lua",
  ])
    await fs.writeFile(path.join(dir, file), "fixture");
  await fs.writeFile(path.join(dir, "ipset-all.txt"), "203.0.113.113/32\r\n");
  await fs.writeFile(path.join(dir, "ipset-all.txt.backup"), "2001:db8::/129");
  await assert.rejects(prepareFilterResources(dir), /список/);
  const list = "192.0.2.0/24\r\n2001:db8::/32\r\n";
  await fs.writeFile(path.join(dir, "ipset-all.txt.backup"), list);
  await prepareFilterResources(dir);
  assert.equal(
    await fs.readFile(path.join(dir, "addresses.txt"), "utf8"),
    list,
  );
});
test("HTTPS diagnostics measure only selected services and reject wrong HTTP responses or content", async () => {
  const signal = new AbortController().signal;
  const result = await testZapretEndpoints("both", signal, async (url) => {
    if (url.includes("redirector")) throw Error("offline");
    if (url.includes("gateway"))
      return {
        status: 200,
        body: Buffer.from('{"url":"wss://gateway.discord.gg"}'),
      };
    if (url.includes("cdn."))
      return { status: 200, body: Buffer.from("login") };
    return { status: 204, body: Buffer.alloc(0) };
  });
  assert.deepEqual(
    result.map((r) => r.ok),
    [true, false, true, false],
  );
  const restricted = await testZapretEndpoints(
    "discord",
    signal,
    async (url) => {
      assert(url.includes("discord"));
      return { status: 302, body: Buffer.alloc(0) };
    },
  );
  assert.deepEqual(
    restricted.map((r) => r.detail),
    ["HTTP 302", "HTTP 302"],
  );
});
test("a stopped or superseded process cannot publish a successful diagnostic", async () => {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => (finish = resolve));
  const f = fixture({
    test: async () => {
      await wait;
      return [];
    },
  });
  await assert.rejects(f.service.test(), /запустите/);
  await f.configure("discord", saved);
  const pending = f.service.test();
  await assert.rejects(f.service.test(), /операции/);
  await f.configure("youtube", saved);
  finish();
  await pending;
  assert.equal(Boolean(f.service.state.lastCheck), false);
  assert.equal(f.service.state.testing, false);
  await f.service.test();
  assert.equal(
    f.service.state.lastCheck?.mode as string | undefined,
    "youtube",
  );
});

test("batch checks selected strategies in order and restores initial process or off state", async () => {
  const f = fixture();
  await f.configure("discord", saved);
  await f.service.testStrategies(["alt3", "exp"]);
  assert.deepEqual(
    f.starts.map((v) => v.strategy),
    ["general", "alt3", "exp", "general"],
  );
  assert.equal(f.service.state.batch?.rows.length, 2);
  assert.equal(f.service.state.mode, "discord");
  await f.configure("off", saved);
  await f.service.testStrategies(["alt"]);
  assert.equal(f.service.state.mode, "off");
  assert.equal(f.route(), "off");
  await assert.rejects(f.service.testStrategies(["alt", "alt"]));
});

test("cancelling a strategy check restores the saved selection and skips untested rows", async () => {
  let entered!: () => void;
  const started = new Promise<void>(resolve => entered = resolve);
  const f = fixture({test: async (_mode, signal) => {
    entered();
    await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(Error("cancelled")), {once:true}));
    return [];
  }});
  await f.configure("youtube",saved);
  const pending = f.service.testStrategies(["exp","alt3"]);
  await started;
  f.service.cancelBatch();
  await pending;
  assert.deepEqual(f.starts.map(v=>v.strategy),["general","exp","general"]);
  assert.equal(f.service.state.batch?.active,false);
  assert.equal(f.service.state.mode,"youtube");
});

test("release recipes retain their distinct actions and scope selected services", async () => {
  const { releaseArgs } = await import("../electron/platform/zapret-windows.cjs");
  const source = [
    'start "zapret" /min "%BIN%winws2.exe" --wf-tcp-out=443 --wf-udp-out=443 %YoutubeWSOptions% ^',
    '--lua-init=@"%LUA%blobs.lua" ^',
    '--template=h --hostlist-exclude="%LISTS%list-exclude.txt" --new ^',
    '%YoutubeWSProfile% --name="Domain TLS" --filter-tcp=443 --hostlist="%LISTS%list-general.txt" --import=h --lua-desync=send:repeats=1 --new ^',
    '--name="Discord Voice" --filter-udp=50000-50100 --lua-desync=fake:blob=ACTIVE_DISCORD',
  ].join('\r\n');
  const args = releaseArgs(source, "youtube", {...defaultZapretFilters,strategy:"alt3"});
  assert(args.includes("--lua-desync=send:repeats=1"));
  assert(args.includes("--import=h"));
  assert(args.includes("--hostlist-domains="+zapretDomains("youtube").join(",")));
  assert(!args.includes("--name=Discord Voice"));
  assert(!args.some(arg=>arg.includes("%")));
});

test("winws reports spawn failure, early stderr and timeout separately", async () => {
  const { spawn } = await import("node:child_process");
  const { monitorWinws } = await import("../electron/platform/zapret-windows.cjs");
  const child = (script: string) => spawn(process.execPath, ["-e", script]);
  await assert.rejects(monitorWinws(spawn(path.join(os.tmpdir(), "missing-salo-winws.exe"))), /ENOENT/);
  await assert.rejects(monitorWinws(child("console.error('driver refused: token=test-secret');process.exitCode=7")), e =>
    e instanceof Error && e.message.includes("код 7") && e.message.includes("driver refused") && !e.message.includes("test-secret"));
  const silent = child("setInterval(()=>{},1000)");
  await assert.rejects(monitorWinws(silent, 150), /не сообщил о начале захвата/);
  assert.ok(silent.signalCode || silent.exitCode !== null);
  const started = await monitorWinws(child("process.stdout.write('windivert initialized. ');setTimeout(()=>console.log('capture is started.'),20);setInterval(()=>{},1000)"));
  assert.equal(started.alive, true);
  await started.stop();
  assert.equal(started.alive, false);
});

test("repair restores missing and damaged runtime files and preserves matching files", async () => {
  const { repairRuntime } = await import("../electron/platform/zapret-windows.cjs");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-runtime-"));
  try {
    const staged = path.join(dir, "stage"), current = path.join(dir, "installed");
    for (const root of [staged, current])
      for (const sub of ["bin", "lua", "filters"]) await fs.mkdir(path.join(root, sub), {recursive:true});
    for (const file of ["bin/winws2.exe", "bin/WinDivert.dll", "lua/blobs.lua"])
      await fs.writeFile(path.join(staged, file), "correct");
    await fs.writeFile(path.join(current, "bin/winws2.exe"), "invalid");
    await fs.writeFile(path.join(current, "lua/blobs.lua"), "correct");
    await repairRuntime(staged, current);
    for (const file of ["bin/winws2.exe", "bin/WinDivert.dll", "lua/blobs.lua"])
      assert.equal(await fs.readFile(path.join(current, file), "utf8"), "correct");
    assert.equal(await fs.readFile(path.join(staged, "lua/blobs.lua"), "utf8"), "correct");
  } finally { await fs.rm(dir, {recursive:true, force:true}); }
});

test("every launch requires the full runtime inventory, including strategy files", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-verify-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const rows: string[][] = [];
  const files = {
    bin: [
      "winws2.exe",
      "WinDivert.dll",
      "WinDivert64.sys",
      "cygwin1.dll",
      "sample.bin",
    ],
    lua: ["blobs.lua", "zapret-lib.lua", "zapret-antidpi.lua"],
    filters: [
      "addresses.txt",
      "ipset-exclude.txt",
      "list-exclude.txt",
      "wssize-compensate.lua",
      "wssize-retry.lua",
      "quic-upgrade.lua",
      ...strategies.map((id) => strategyLabel(id).replace(/^G/, "g") + ".bat"),
    ],
  };
  for (const [group, names] of Object.entries(files)) {
    await fs.mkdir(path.join(dir, group));
    for (const name of names.sort()) {
      await fs.writeFile(path.join(dir, group, name), name);
      rows.push([
        group + "/" + name,
        createHash("sha256").update(name).digest("hex"),
      ]);
    }
  }
  const manifest = path.join(dir, "runtime-sha256.json");
  assert.equal(await verifiedRuntime(dir), false);
  await fs.writeFile(manifest, JSON.stringify(rows.slice(1)));
  assert.equal(await verifiedRuntime(dir), false);
  await fs.writeFile(manifest, JSON.stringify(rows));
  assert.equal(await verifiedRuntime(dir), true);
  await fs.writeFile(path.join(dir, "filters", "general.bat"), "corrupt");
  assert.equal(await verifiedRuntime(dir), false);
  await fs.writeFile(path.join(dir, "filters", "general.bat"), "general.bat");
  await fs.rm(path.join(dir, "bin", "winws2.exe"));
  await fs.writeFile(
    manifest,
    JSON.stringify(rows.filter(([name]) => name !== "bin/winws2.exe")),
  );
  assert.equal(await verifiedRuntime(dir), false);
});

test("installation waits for the session queue and respects shutdown while queued", async () => {
  const f = fixture();
  let release!: () => void;
  const lock = f.queue.run(
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  const update = f.service.check();
  await setImmediate();
  assert.deepEqual(f.count(), [0, 1]);
  f.service.cancelUpdate();
  release();
  await Promise.all([update, lock]);
  assert.deepEqual(f.count(), [0, 1]);
  await f.service.check();
  assert.deepEqual(f.count(), [1, 2]);
});

test("batch removes direct routes before each stop and never loses a running trial", async () => {
  let refuse = true;
  const stopped: ZapretMode[] = [];
  const f = fixture({
    beforeStop(filters, route) {
      stopped.push(route);
      if (refuse && filters.strategy === "alt") throw Error("cannot stop");
    },
  });
  await f.configure("discord", saved);
  await assert.rejects(
    f.queue.run(() => f.service.testStrategies(["alt"])),
    /cannot stop/,
  );
  assert(stopped.every((mode) => mode === "off"));
  assert.deepEqual(
    f.starts.map((v) => v.strategy),
    ["general", "alt"],
  );
  assert.equal(f.route(), "off");
  assert.equal(f.service.state.batch?.active, false);
  refuse = false;
  await f.configure("off", saved);
  assert.equal(f.service.state.running, null);
});

test("failure to clear routes cannot skip cleanup of a rejected process", async () => {
  const f = fixture({
    beforeRoute() {
      throw Error("API unavailable");
    },
  });
  await assert.rejects(f.configure("both", saved), /API unavailable/);
  assert.equal(f.service.state.running, null);
  assert.equal(f.service.state.mode, "off");
});

test("winws exit is observed even if a descendant inherits its pipes", async () => {
  const { spawn } = await import("node:child_process");
  const { monitorWinws } =
    await import("../electron/platform/zapret-windows.cjs");
  const child = spawn(process.execPath, [
    "-e",
    `
    console.log("windivert initialized. capture is started.");
    require("node:child_process").spawn(process.execPath,
      ["-e", "setTimeout(() => {}, 4000)"],
      { windowsHide: true, stdio: ["ignore", process.stdout, process.stderr] }).unref();
    process.exitCode = 7;
  `,
  ]);
  const runtime = await monitorWinws(child);
  const { setTimeout: sleep } = await import("node:timers/promises");
  await Promise.race([
    runtime.done,
    sleep(2000, undefined, { ref: false }).then(() =>
      assert.fail("inherited pipes"),
    ),
  ]);
  assert.match(runtime.exitDetail, /код 7/);
});

test("truncated stderr and quoted credentials are redacted before diagnostics", async () => {
  const { spawn } = await import("node:child_process");
  const { monitorWinws } =
    await import("../electron/platform/zapret-windows.cjs");
  for (const script of [
    'console.error("token=" + "sensitive".repeat(900))',
    'console.error(JSON.stringify({password:"sensitive"}))',
  ]) {
    await assert.rejects(
      monitorWinws(spawn(process.execPath, ["-e", script])),
      (e) =>
        e instanceof Error &&
        !e.message.includes("sensitive") &&
        e.message.includes("скрыто"),
    );
  }
});

test("unexpected exit releases a blocking probe before withdrawing direct routes", async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  let crashes = 0;
  const f = fixture({
    onCrash() {
      crashes++;
      release();
    },
  });
  await f.configure("youtube", saved);
  await f.configure("discord", saved);
  assert.equal(crashes, 0);
  const probe = f.queue.run(() => wait);
  f.crash();
  await setImmediate();
  assert.equal(crashes, 1);
  await probe;
  await f.queue.run(saved);
  assert.equal(f.route(), "off");
  assert.equal(f.service.state.running, null);
});

test("cancel while reading installed versions does not start a strategy", async () => {
  const f = fixture();
  const pending = f.service.testStrategies(["alt", "exp"]);
  f.service.cancelBatch();
  await pending;
  assert.equal(f.starts.length, 0);
  assert.equal(f.service.state.batch?.active, false);
});

test("failed route restoration stops the unconfirmed helper and reports rollback", async () => {
  let refused = false;
  const f = fixture({
    beforeRoute(mode) {
      if (refused && mode === "discord") throw Error("route refused");
    },
  });
  await f.configure("discord", saved);
  refused = true;
  await assert.rejects(
    f.configure("youtube", async () => {
      throw Error("save failed");
    }),
    /save failed.*route refused/,
  );
  assert.equal(f.route(), "off");
  assert.equal(f.service.state.running, null);
});

test("startup checks never install an unselected release and manual updates work after notification", async () => {
  const clean = fixture({ initialVersions: [] });
  await clean.service.check("auto");
  assert.deepEqual(clean.count(), [0, 0]);
  assert.equal(clean.service.state.available, version);
  assert.equal(clean.service.state.installed, null);
  await clean.service.check();
  assert.deepEqual(clean.count(), [1, 1]);
  assert.equal(clean.service.state.running, null);
  const manual = fixture();
  await manual.service.check("notify");
  assert.deepEqual(manual.count(), [0, 0]);
  assert.equal(manual.service.state.available, version);
  await manual.service.check();
  assert.deepEqual(manual.count(), [1, 1]);
  const auto = fixture();
  await auto.configure("youtube", saved);
  await auto.service.check("auto");
  assert.deepEqual(auto.count(), [1, 1]);
  assert.equal(auto.service.state.installed, version);
  assert.equal(auto.service.state.running, "2.0.9");
  assert.equal(auto.route(), "youtube");
  await auto.configure("off", saved);
  await auto.configure("discord", saved);
  assert.equal(auto.service.state.running, version);
});
