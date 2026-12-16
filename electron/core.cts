import { errorMessage } from "./errors";
import type { ConfigOptions, StoredProfile } from "./types";
import type { Snapshot, Ping } from "../src/shared/api/contracts";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { buildConfig } from "./config.cjs";
import { freePort, api, delay } from "./net.cjs";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function scrub(x: unknown) {
  return String(x)
    .replace(/(?:https?|vless|vmess|trojan|ss|hy2):\/\/[^\s]+/gi, "[URL]")
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      "[UUID]",
    )
    .slice(0, 1200);
}
function run(bin: string, args: string[], timeout = 10000) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(Error("Таймаут ядра"));
    }, timeout);
    for (const s of [child.stdout, child.stderr])
      s.on("data", (d) => {
        out = (out + d).slice(-6000);
      });
    child.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      code === 0
        ? resolve(out)
        : reject(Error(scrub(out) || `Код ядра: ${code}`));
    });
  });
}
async function version(bin: string) {
  const v = await run(bin, ["version"]);
  if (!/sing-box version 1\.(13|14)\./i.test(v))
    throw Error("Нужен официальный sing-box 1.13.x или 1.14.x");
  return v.split(/\r?\n/)[0];
}
class Core {
  current: Awaited<ReturnType<Core["launch"]>> | null;
  pending: ReturnType<Core["launch"]> | null;
  probe: { cancel: () => Promise<void> } | null;
  phase: Snapshot["state"]["phase"];
  epoch: number;

  constructor(
    private dir: string,
    private onState: (state: Snapshot["state"]) => void = () => {},
    private onLog: (line: string) => void = () => {},
  ) {
    this.current = null;
    this.phase = "idle";
    this.epoch = 0;
    this.probe = null;
    this.pending = null;
  }
  state(phase: Snapshot["state"]["phase"], extra = {}) {
    this.phase = phase;
    this.onState({ phase, ...extra });
  }
  async launch(bin: string, params: ConfigOptions, tun: boolean) {
    await version(bin);
    const port = await freePort(),
      controller = `127.0.0.1:${port}`,
      secret = randomBytes(32).toString("hex");
    const dir = await fs.mkdtemp(path.join(this.dir, "session-"));
    const file = path.join(dir, "config.json");
    let child: ReturnType<typeof spawn> | undefined;
    let exit: string | null = null;
    let stderr = "";
    try {
      await fs.writeFile(
        file,
        JSON.stringify(
          buildConfig({ ...params, controller, secret, tun, corePath: bin }),
          null,
          2,
        ),
        { mode: 0o600 },
      );
      await run(bin, ["check", "-c", file]);
      const running = spawn(bin, ["run", "-c", file], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child = running;
      const done = new Promise<void>((resolve) => {
        running.once("error", (e) => {
          exit = errorMessage(e);
          resolve();
        });
        running.once("close", (code, signal) => {
          exit = `${code ?? signal ?? "exit"}`;
          resolve();
        });
      });
      for (const s of [running.stdout, running.stderr])
        s.on("data", (d) => {
          stderr = (stderr + scrub(d)).slice(-1600);
          if (tun) this.onLog(scrub(d));
        });
      const handle = {
        child: running,
        done,
        controller,
        secret,
        dir,
        stop: async () => {
          if (exit === null) {
            running.kill();
            await Promise.race([done, sleep(1800)]);
            if (exit === null) {
              running.kill("SIGKILL");
              await Promise.race([done, sleep(1800)]);
            }
          }
          if (exit === null) throw Error("Не удалось остановить VPN-ядро");
          await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        },
      };
      for (let i = 0; i < 40; i++) {
        if (exit !== null) throw Error(`Ядро завершилось: ${stderr || exit}`);
        try {
          await api(controller, secret, "/version", 300);
          await sleep(350);
          if (exit !== null) throw Error("Ядро завершилось");
          return handle;
        } catch {
          await sleep(200);
        }
      }
      throw Error(
        `Ядро не готово. ${stderr || "Проверьте права TUN и занятые интерфейсы"}`,
      );
    } catch (e) {
      if (child && exit === null) {
        child.kill();
        await sleep(300);
        if (exit === null) child.kill("SIGKILL");
      }
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
  }
  async start(bin: string, params: ConfigOptions) {
    if (
      this.current ||
      this.pending ||
      (this.phase !== "idle" && this.phase !== "error")
    )
      throw Error("Дождитесь окончания операции");
    if (this.probe) throw Error("Дождитесь проверки серверов");
    const epoch = ++this.epoch;
    this.state("connecting");
    try {
      this.pending = this.launch(bin, params, true);
      const h = await this.pending;
      this.pending = null;
      if (epoch !== this.epoch) {
        await h.stop();
        return;
      }
      this.current = h;
      h.done.then(async () => {
        await h.stop();
        if (this.current === h) {
          this.current = null;
          this.state("error", { message: "VPN-ядро остановилось" });
        }
      });
      this.state("connected", {
        selectedId: params.selectedId,
        startedAt: Date.now(),
      });
    } catch (e) {
      this.pending = null;
      if (epoch === this.epoch)
        this.state("error", { message: scrub(errorMessage(e)) });
      throw e;
    }
  }
  async stop() {
    ++this.epoch;
    let h = this.current;
    this.current = null;
    this.state("disconnecting");
    try {
      if (this.pending) {
        const p = this.pending;
        h = await p.catch(() => null);
      }
      if (h) await h.stop();
      this.state("idle");
    } catch (e) {
      this.current = h;
      this.state(h ? "connected" : "error", {
        message: errorMessage(e),
        startedAt: Date.now(),
      });
      throw e;
    }
  }
  async ping(
    bin: string,
    profiles: StoredProfile[],
    onResult: (r: Ping) => void,
  ) {
    if (this.probe) throw Error("Проверка уже запущена");
    if (["connecting", "disconnecting"].includes(this.phase) || this.current)
      throw Error("Для независимой проверки сначала отключите VPN");
    let cancelled = false,
      h: Awaited<ReturnType<Core["launch"]>> | null = null,
      finish!: () => void;
    const finished = new Promise<void>((r) => (finish = r));
    const results: Ping[] = [];
    const report = (r: Ping) => {
      if (!cancelled) {
        results.push(r);
        onResult(r);
      }
    };
    this.probe = {
      cancel: async () => {
        cancelled = true;
        if (h) await h.stop().catch(() => {});
        await finished;
      },
    };
    const batch = async (group: StoredProfile[]): Promise<void> => {
      if (cancelled) return;
      try {
        h = await this.launch(
          bin,
          { profiles: group, selectedId: group[0].id },
          false,
        );
      } catch (e) {
        if (cancelled) return;
        if (group.length > 1) {
          for (const p of group) await batch([p]);
        } else
          report({ id: group[0].id, ms: null, error: scrub(errorMessage(e)) });
        return;
      }
      const handle = h;
      try {
        let idx = 0;
        await Promise.all(
          Array.from({ length: Math.min(4, group.length) }, async () => {
            while (!cancelled && idx < group.length) {
              const p = group[idx++];
              report(await delay(handle.controller, handle.secret, p.id));
            }
          }),
        );
      } finally {
        await h.stop();
        h = null;
      }
    };
    const stopRemaining = async () => {
      if (h) await h.stop();
    };
    try {
      for (let i = 0; i < profiles.length && !cancelled; i += 12)
        await batch(profiles.slice(i, i + 12));
      return results;
    } finally {
      try {
        await stopRemaining();
      } finally {
        this.probe = null;
        finish();
      }
    }
  }

  async shutdown() {
    if (this.probe) await this.probe.cancel();
    await this.stop();
  }
}
export { Core, version, run, scrub };
