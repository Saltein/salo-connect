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
  defaultZapretFilters,
  type ZapretFilters,
} from "../src/shared/api/zapret";
import { testZapretEndpoints } from "../electron/zapret-check.cjs";
import {
  prepareFilterResources,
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
    resources?: () => Promise<boolean>;
    test?: typeof testZapretEndpoints;
  } = {},
) {
  const starts: ZapretFilters[] = [];
  let versions = ["2.0.9"];
  let downloaded = bytes;
  let installs = 0,
    downloads = 0;
  let route: ZapretMode = "off";
  let exit = () => {};
  let badVersion = "";
  const queue = new OperationQueue();
  const service = new ZapretService(
    async (mode) => {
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
          stop: async () => stop(),
          get alive() {
            return alive;
          },
        };
      },
    },
  );
  const configure = (
    mode: ZapretMode,
    persist: () => Promise<void>,
    filters = defaultZapretFilters,
  ) => queue.run(() => service.configure(mode, persist, filters));
  return {
    service,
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
