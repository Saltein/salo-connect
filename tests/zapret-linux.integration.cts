import { execFileSync, spawn } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  linuxZapretPlan,
  linuxZapretRunner,
  monitorLinuxZapret,
} from "../electron/platform/zapret-linux.cjs";
import { defaultRustSettings, strategies } from "../src/shared/api/zapret";
import {
  verifyRustKit,
  rustLaunch,
} from "../electron/platform/zapret-rust.cjs";

// Only run inside a fresh network namespace, with a verified release kit.
test(
  "nfqws2 captures uplink packets, excludes TUN and cleans up on EOF or crash",
  {
    timeout: 120000,
  },
  async () => {
    const parent = process.env.SALO_PARENT_NETNS ?? "";
    const kit = process.env.SALO_ZAPRET_KIT ?? "";
    assert.match(parent, /^net:\[\d+\]$/);
    assert.notEqual(await fs.readlink("/proc/self/ns/net"), parent);
    const run = (cmd: string, ...args: string[]) =>
      execFileSync(cmd, args, { encoding: "utf8" }).trim();
    assert.deepEqual(
      JSON.parse(run("ip", "-j", "link")).map(
        (l: { ifname: string }) => l.ifname,
      ),
      ["lo"],
    );
    assert(path.isAbsolute(kit) && (await verifyRustKit(kit)));
    for (const [iface, addr] of [
      ["uplink", "192.0.2.1/24"],
      ["salotest", "192.0.3.1/24"],
    ]) {
      run("ip", "link", "add", iface, "type", "dummy");
      run("ip", "addr", "add", addr, "dev", iface);
      run("ip", "link", "set", iface, "up");
    }
    for (const strategy of strategies)
      for (const mode of ["youtube", "discord", "both"] as const) {
        const { cwd, args } = await rustLaunch(kit, mode, {
          ...defaultRustSettings,
          strategy,
          ttl: 6,
          ipset: "loaded",
          game: "both",
          youtubeWS: "ws-fake",
        });
        const plan = linuxZapretPlan(args, 43126, "uplink");
        for (const check of ["--dry-run", "--intercept=0"])
          execFileSync(
            path.join(kit, "bin2", "nfqws2"),
            [check, ...plan.args],
            { cwd, timeout: 5000, stdio: "pipe" },
          );
      }
    for (const backend of ["nftables", "iptables"] as const)
      for (const mode of ["youtube", "discord", "both"] as const) {
        const { cwd, args } = await rustLaunch(kit, mode, defaultRustSettings);
        const plan = linuxZapretPlan(
          args,
          43126,
          mode === "both" ? "uplink" : "any",
          backend,
        );
        const child = spawn(
          "/bin/bash",
          [
            "-c",
            linuxZapretRunner,
            "salo-test",
            cwd,
            plan.table,
            plan.rules.replaceAll("queue num", "counter queue num"),
            plan.backend,
            ...plan.args,
          ],
          { stdio: ["pipe", "pipe", "ignore"] },
        );
        const runtime = await monitorLinuxZapret(child);
        try {
          assert(runtime.alive);
          for (const ip of ["192.0.2.2", "192.0.3.2"]) {
            for (const port of [443, 50009, 9999])
              run("/bin/bash", "-c", `echo hello >/dev/udp/${ip}/${port}`);
          }
          if (backend === "iptables") {
            const stats = run(
              "iptables",
              "-t",
              "mangle",
              "-nvxL",
              plan.table + "_out",
            );
            const packets = stats
              .split("\n")
              .filter((l) => l.includes("NFQUEUE") && l.includes("udp"))
              .reduce(
                (total, l) => total + Number(l.trim().split(/\s+/)[0]),
                0,
              );
            assert.equal(packets, mode === "youtube" ? 1 : 2);
          } else {
            const stats = run("nft", "list", "table", "inet", plan.table);
            const packets = stats.match(
              /udp dport .*counter packets (\d+)/,
            )?.[1];
            assert.equal(packets, mode === "youtube" ? "1" : "2");
          }
          if (mode === "discord") {
            const pid = run("pgrep", "-P", String(child.pid), "-x", "nfqws2");
            assert.match(pid, /^[1-9]\d+$/);
            process.kill(Number(pid), "SIGKILL");
            await runtime.done;
          }
        } finally {
          await runtime.stop();
        }
        assert(!runtime.alive);
        assert(!run("nft", "list", "tables").includes(plan.table));
        for (const tool of ["iptables", "ip6tables"])
          assert(!run(tool, "-t", "mangle", "-S").includes(plan.table));
      }
  },
);
