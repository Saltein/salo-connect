import { clashMode } from "./zapret-routing.cjs";
import { probeQuality } from "./quality-probe.cjs";
import { clashMonitor, serverLabel } from "./monitor-sources.cjs";
import type { ConfigOptions } from "./types";
import type {
  CoreAdapter,
  CoreCapabilities,
  CoreSession,
} from "./core-adapter.cjs";
import { NetworkError } from "./errors";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import {
  ConfigCompiler,
  classifySettingsChange,
  selectedOutbound,
} from "./config.cjs";
import { freePort, api, delay } from "./net.cjs";
import { clashSelector } from "./clash-selector.cjs";
import { LinuxReconnect } from "./platform/linux-reconnect.cjs";
async function run(binary: string, args: string[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  const child = spawn(binary, args, {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let failed = false;
  const kill = () => {
    failed = true;
    child.kill("SIGKILL");
    child.stdout.destroy();
    child.stderr.destroy();
  };
  const timer = setTimeout(kill, 10000);
  signal?.addEventListener("abort", kill, { once: true });
  child.stdout.on("data", (chunk) => {
    output = (output + chunk).slice(-16000);
  });
  child.stderr.resume();
  child.on("error", () => {
    failed = true;
  });
  try {
    const code = await new Promise<number | null>((resolve) =>
      child.once("close", resolve),
    );
    signal?.throwIfAborted();
    if (failed || code !== 0)
      throw new NetworkError(
        "startup",
        "Команда ядра не выполнена: " + args[0],
      );
    return output;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", kill);
  }
}
export function parseCapabilities(output: string): CoreCapabilities {
  const firstLine = output.split(/\r?\n/)[0].trim();
  const version =
    /^sing-box version 1\.(?:13|14)\.\d+(?:-[\w.]+)?(?:\+[\w.]+)?$/i.exec(
      firstLine,
    )?.[0];
  if (!version)
    throw new NetworkError(
      "incompatible",
      "Требуется sing-box 1.13.x или 1.14.x",
    );
  const tags =
    /^Tags:\s*(.*)$/im
      .exec(output)?.[1]
      .trim()
      .split(/[,\s]+/)
      .filter(Boolean) ?? [];
  return {
    version,
    tags,
    clashApi: tags.includes("with_clash_api"),
    amneziaWG: version.includes("-lx."),
  };
}

function coreDiagnostic(chunk: Buffer) {
  const message = chunk.toString();
  if (
    /permission denied|access is denied|operation not permitted/i.test(message)
  )
    return "Ядру не хватает прав для сетевой операции";
  if (
    /address already in use|only one usage of each socket address/i.test(
      message,
    )
  )
    return "Ядро не смогло занять сетевой адрес";
  if (/lookup|exchange failed|\bdns\b/i.test(message))
    return "Ядро сообщило об ошибке DNS";
  if (/wintun|\btun\b/i.test(message)) return "Ядро сообщило об ошибке TUN";
  return "Ядро сообщило о сетевой ошибке или предупреждении";
}
export class SingBoxAdapter implements CoreAdapter {
  readonly classifyChange = classifySettingsChange;
  get guardReplacement() {
    return this.reconnect?.protect.bind(this.reconnect);
  }
  constructor(
    private dir: string,
    private onLog: (line: string) => void,
    private probeUrl?: string,
    private reconnect = process.platform === "linux"
      ? new LinuxReconnect()
      : undefined,
  ) {}
  async inspect(binary: string, signal?: AbortSignal) {
    return parseCapabilities(await run(binary, ["version"], signal));
  }
  private async prepare(
    bin: string,
    params: ConfigOptions,
    tun: boolean,
    signal: AbortSignal,
  ) {
    const engine = await this.inspect(bin, signal);
    signal.throwIfAborted();
    if (engine.tags.length && !engine.clashApi)
      throw new NetworkError(
        "incompatible",
        "Сборка ядра не поддерживает Clash API",
      );
    if (
      (tun && !params.routing
        ? params.profiles.filter((p) => p.id === params.selectedId)
        : params.profiles
      ).some((p) => p.awg) &&
      !engine.amneziaWG
    )
      throw new NetworkError(
        "incompatible",
        "Для AmneziaWG установите sing-box-lx в настройках ядра",
      );
    const port = await freePort(),
      controller = `127.0.0.1:${port}`,
      secret = randomBytes(32).toString("hex");
    const dir = await fs.mkdtemp(path.join(this.dir, "session-"));
    const file = path.join(dir, "config.json");
    try {
      const config = ConfigCompiler.compile({
        ...params,
        controller,
        secret,
        tun,
        corePath: bin,
        zapretAvailable: tun && ["linux", "win32"].includes(process.platform) && process.arch === "x64",
        linuxReconnect: tun ? this.reconnect?.nextTun() : undefined,
      });
      for (const resource of config.route.rule_set ?? []) {
        const stat = await fs.stat(resource.path).catch(() => null);
        if (!stat?.isFile() || !stat.size)
          throw new NetworkError(
            "config",
            "Файл набора правил недоступен. Повторите импорт SRS",
          );
      }
      const tags = new Set(
        [...config.outbounds, ...config.endpoints].map((o) => o.tag),
      );
      const ids = params.profiles
        .map((p) => p.id)
        .filter((id) => tags.has("node-" + id));
      const qualityPort = await freePort();
      const password = randomBytes(32).toString("hex");
      const users = ids.map((_, i) => ({ username: "probe" + i, password }));
      const inbound = {
        type: "http",
        tag: "quality-in",
        listen: "127.0.0.1",
        listen_port: qualityPort,
        users,
      };
      config.route.rules.unshift(
        ...ids.map((id, i) => ({
          inbound: ["quality-in"],
          auth_user: [users[i].username],
          action: "route",
          outbound: "node-" + id,
        })),
        { inbound: ["quality-in"], action: "reject" },
      );
      const runtime = { ...config, inbounds: [...config.inbounds, inbound] };
      const quality: NonNullable<CoreSession["quality"]> = {
        ids,
        run(id, q, speed, signal, delayOnly) {
          const user = users[ids.indexOf(id)]?.username;
          if (!user) throw Error("Выход отсутствует в сессии");
          return probeQuality(
            { port: qualityPort, user, secret: password },
            id,
            q,
            speed,
            signal,
            undefined,
            delayOnly,
          );
        },
      };
      await fs.writeFile(file, JSON.stringify(runtime, null, 2), {
        mode: 0o600,
      });
      try {
        await run(bin, ["check", "-c", file], signal);
      } catch {
        signal.throwIfAborted();
        throw new NetworkError(
          "config",
          "Ядро не подтвердило конфигурацию. Проверьте профиль и поддержку его протокола",
        );
      }
      signal.throwIfAborted();
      const selector = config.outbounds.find(
        (outbound) => outbound.tag === selectedOutbound,
      );
      const switchIds =
        selector && "outbounds" in selector && Array.isArray(selector.outbounds)
          ? selector.outbounds.map((tag) => tag.slice("node-".length))
          : [];
      return { dir, file, controller, secret, switchIds, quality };
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true });
      throw error;
    }
  }
  async check(
    bin: string,
    params: ConfigOptions,
    signal = new AbortController().signal,
  ) {
    const { dir } = await this.prepareWithCandidates(bin, params, true, signal);
    await fs.rm(dir, { recursive: true, force: true });
  }
  private async prepareWithCandidates(
    bin: string,
    params: ConfigOptions,
    tun: boolean,
    signal: AbortSignal,
  ) {
    let effectiveOptions = params;
    const prepared = await this.prepare(bin, params, tun, signal).catch(
      async (error: unknown) => {
        if (
          !tun ||
          (params.switchCandidates?.length ?? 0) < 2 ||
          !(error instanceof NetworkError) ||
          error.code !== "config"
        )
          throw error;
        // An unused, unsupported outbound must not prevent a working server
        // (and all explicitly required routing outbounds) from connecting.
        effectiveOptions = { ...params, switchCandidates: [params.selectedId] };
        const reduced = await this.prepare(bin, effectiveOptions, tun, signal);
        this.onLog(
          "Состав Selector ограничен: ядро отклонило конфигурацию со всеми кандидатами",
        );
        return reduced;
      },
    );
    return { ...prepared, effectiveOptions };
  }
  async launch(
    bin: string,
    params: ConfigOptions,
    tun: boolean,
    signal: AbortSignal,
  ) {
    const {
      dir,
      file,
      controller,
      secret,
      switchIds,
      quality,
      effectiveOptions,
    } = await this.prepareWithCandidates(bin, params, tun, signal);
    let stopChild: (() => Promise<void>) | undefined;
    let exit: string | null = null;
    let diagnostic = "";
    try {
      signal.throwIfAborted();
      const running = spawn(bin, ["run", "-c", file], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const done = new Promise<void>((resolve) => {
        const finish = (status: string) => {
          exit = status;
          running.stdout.destroy();
          running.stderr.destroy();
          resolve();
        };
        running.on("error", () => {
          diagnostic = "Не удалось выполнить операцию с процессом ядра";
          if (running.pid === undefined) finish("spawn");
        });
        // A descendant can inherit the pipes even after the core itself exits.
        running.once("exit", (code, signal) =>
          finish(`${code ?? signal ?? "exit"}`),
        );
      });
      for (const s of [running.stdout, running.stderr])
        s.on("data", (chunk: Buffer) => {
          const next = coreDiagnostic(chunk);
          if (tun && next !== diagnostic) this.onLog(next);
          diagnostic = next;
        });
      const terminate = async () => {
        if (exit === null) {
          running.kill();
          // Linux sing-box has a ten-second shutdown watchdog. Give its TUN
          // and system resolver cleanup time to finish before sending SIGKILL.
          const gracefulMs =
            tun && process.platform === "linux" ? 10_500 : 1_800;
          await Promise.race([
            done,
            sleep(gracefulMs, undefined, { ref: false }),
          ]);
          if (exit === null) {
            running.kill("SIGKILL");
            await Promise.race([done, sleep(1800, undefined, { ref: false })]);
          }
        }
        if (exit === null) throw Error("Не удалось остановить VPN-ядро");
      };
      stopChild = terminate;
      const servers = new Map(
        params.profiles.map((p) => [
          "node-" + p.id,
          serverLabel(p.name, p.server, p.port),
        ]),
      );
      const handle: CoreSession = {
        engine: "sing-box",
        quality,
        monitor: clashMonitor(controller, secret, servers),
        effectiveOptions,
        async setZapretMode(mode, signal) {
          const value = clashMode(mode);
          await api(controller, secret, "/configs", 3000, signal, { method: "PATCH", body: { mode: value } });
          const response = await api(controller, secret, "/configs", 3000, signal);
          if (!response || typeof response !== "object" || !("mode" in response) || response.mode !== value)
            throw Error("sing-box не подтвердил режим Zapret");
        },
        measure: (id: string, cancel: AbortSignal) =>
          delay(controller, secret, id, cancel),
        done,
        stop: async () => {
          await terminate();
          await fs.rm(dir, { recursive: true, force: true });
        },
      };
      for (let i = 0; i < 40; i++) {
        signal.throwIfAborted();
        if (exit !== null)
          throw Error(`Ядро завершилось. ${diagnostic || exit}`);
        try {
          const response: unknown = await api(
            controller,
            secret,
            "/version",
            300,
            signal,
          );
          if (
            !response ||
            typeof response !== "object" ||
            !("version" in response) ||
            typeof response.version !== "string" ||
            !response.version.trim()
          )
            throw Error("Нет версии API ядра");
          await sleep(350, undefined, { signal });
          if (exit !== null) throw Error("Ядро завершилось");
          signal.throwIfAborted();
        } catch {
          signal.throwIfAborted();
          await sleep(200, undefined, { signal });
          continue;
        }
        if (switchIds.length)
          handle.selector = await clashSelector(
            controller,
            secret,
            this.probeUrl,
          )(switchIds, params.selectedId, signal);
        return handle;
      }
      throw Error(
        `Ядро не готово. ${diagnostic || "Проверьте права TUN и занятые интерфейсы"}`,
      );
    } catch (e) {
      await stopChild?.();
      await fs.rm(dir, { recursive: true, force: true });
      throw e;
    }
  }
}
