import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import childProcess from "node:child_process";
import { once } from "node:events";
import { LinuxReconnect } from "../electron/platform/linux-reconnect.cjs";
import { SingBoxAdapter } from "../electron/sing-box-adapter.cjs";
import { parseUri } from "../electron/subscription.cjs";

// Node consumes "version", "check" and "run" as script filenames. The fixture
// exercises the real adapter's CLI boundary without a privileged TUN process.
test("adapter validates configuration, waits for authenticated API and cleans up", async (t) => {
  const previous = process.cwd();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-adapter-"));
  process.chdir(dir);
  t.after(async () => {
    process.chdir(previous);
    await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.writeFile(
    "version",
    'console.log("sing-box version 1.14.8\\nTags: with_clash_api")',
  );
  await fs.writeFile(
    "check",
    `
    const fs = require("node:fs");
    const config = JSON.parse(fs.readFileSync(process.argv[3]));
    if (!config.experimental.clash_api.secret || config.inbounds[0]?.type !== "tun")
      process.exit(1);
    fs.writeFileSync("checked", process.argv[3]);
  `,
  );
  await fs.writeFile(
    "run",
    `
    const fs = require("node:fs");
    if (fs.readFileSync("checked", "utf8") !== process.argv[3]) process.exit(2);
    const api = JSON.parse(fs.readFileSync(process.argv[3])).experimental.clash_api;
    const [host,port] = api.external_controller.split(":");
    process.stderr.write("permission denied; password=SYNTHETIC_RAW_SECRET\\n");
    require("node:http").createServer((req,res) => {
      if (req.url !== "/version" || req.headers.authorization !== "Bearer " + api.secret) {
        res.writeHead(403); res.end(); return;
      }
      res.end(JSON.stringify({version:"fixture"}));
    }).listen(Number(port),host);
    const timer = setInterval(() => {
      if (!fs.existsSync("crash")) return;
      clearInterval(timer);
      require("node:child_process").spawn(process.execPath,
        ["-e", "setTimeout(() => {}, 4000)"],
        { windowsHide: true, stdio: ["ignore", process.stdout, process.stderr] }).unref();
      process.exit(1);
    }, 30);
  `,
  );
  const logs: string[] = [];
  const adapter = new SingBoxAdapter(dir, (line) => logs.push(line));
  const p = parseUri("trojan://synthetic@vpn.example:443");
  const opts = { profiles: [p], selectedId: p.id };
  const signal = new AbortController().signal;
  const session = await adapter.launch(process.execPath, opts, true, signal);
  try {
    assert(await fs.stat(await fs.readFile("checked", "utf8")));
    assert.deepEqual(logs, ["Ядру не хватает прав для сетевой операции"]);
    await fs.writeFile("crash", "");
    await Promise.race([
      session.done,
      sleep(2000, undefined, { ref: false }).then(() =>
        assert.fail("core exit was held by inherited pipes"),
      ),
    ]);
  } finally {
    await session.stop();
  }
  await session.done;
  assert(!(await fs.readdir(dir)).some((name) => name.startsWith("session-")));
  await fs.writeFile("check", "process.exit(1)");
  await assert.rejects(adapter.launch(process.execPath, opts, true, signal), {
    code: "config",
  });
  assert(!(await fs.readdir(dir)).some((name) => name.startsWith("session-")));
});

test(
  "Linux guard can retry a refused firewall release",
  { skip: process.platform !== "linux" },
  async (t) => {
    const spawn = childProcess.spawn;
    t.mock.method(
      childProcess,
      "spawn",
      (_bin: string, args: string[], options: object) => {
        const shellArgs = args.slice(args.indexOf("-c"));
        // Exercise the helper's real command protocol without changing the host firewall.
        shellArgs[1] =
          'nft() { if [ "$1" = -f ]; then cat >/dev/null; elif [ -z "${retried:-}" ]; then retried=1; return 1; fi; }\n' +
          shellArgs[1].replaceAll("/usr/sbin/nft", "nft");
        return spawn("/bin/sh", shellArgs, options);
      },
    );
    const release = await new LinuxReconnect().protect(
      new AbortController().signal,
    );
    await assert.rejects(release(), { code: "rollback" });
    await release();
  },
);

test(
  "cancelling while polkit is pending closes the helper before installation",
  { skip: process.platform !== "linux" },
  async (t) => {
    const spawn = childProcess.spawn;
    let closed!: Promise<unknown>;
    t.mock.method(childProcess, "spawn", () => {
      const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
        stdio: ["pipe", "pipe", "ignore"],
      });
      closed = once(child, "close");
      return child;
    });
    const control = new AbortController();
    const pending = new LinuxReconnect().protect(control.signal);
    control.abort();
    await assert.rejects(pending, { name: "AbortError" });
    await closed;
  },
);
