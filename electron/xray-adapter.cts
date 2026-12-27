import { probeQuality } from "./quality-probe.cjs";
import { spawn, execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { freePort } from "./net.cjs";
import { probeXray } from "./xray-probe.cjs";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import type { CoreAdapter, CoreSession } from "./core-adapter.cjs";
import { compileXray, runtimeRouting, qualityUser } from "./xray-config.cjs";
import type { LinuxReconnect } from "./platform/linux-reconnect.cjs";
import { XrayControl, type Call } from "./xray-control.cjs";
import { incompatible } from "./xray-native.cjs";
import { NetworkError } from "./errors";
import type { ConfigOptions } from "./types";

const exec = promisify(execFile);
function environment(binary: string) {
  // Avoid merging an inherited confdir or adopting an external TUN fd.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^xray[._]/i.test(key)),
  );
  return {
    ...env,
    XRAY_LOCATION_ASSET: path.dirname(binary),
    ...(process.platform === "linux"
      ? { PATH: "/usr/sbin:/usr/bin:/sbin:/bin" }
      : {}),
  };
}
const commands = [
  "statssys",
  "statsquery",
  "lso",
  "lsrules",
  "bi",
  "bo",
  "adrules",
  "ado",
  "rmo",
];
function diagnostic(output: string) {
  const category =
    /failed to check code ([A-Z0-9_@.!-]{1,150}) from (geoip|geosite)\.dat/i.exec(
      output,
    );
  if (category)
    return (
      "GeoIP/GeoSite: категория " +
      category[1] +
      " недоступна в " +
      category[2] +
      ".dat"
    );
  if (/geosite|geoip|\.dat\b/i.test(output))
    return "проверьте наличие файла GeoIP/GeoSite и категории в нём";
  if (/wintun/i.test(output))
    return "требуются подходящая wintun.dll и права на создание интерфейса";
  if (/resolvectl|systemd-resolved/i.test(output))
    return "для системного DNS требуется работающий systemd-resolved с resolvectl";
  if (
    /permission denied|access is denied|operation not permitted/i.test(output)
  )
    return "недостаточно прав для интерфейса, маршрута или сокета API";
  if (/\/dev\/net\/tun/i.test(output))
    return "устройство /dev/net/tun недоступно";
  if (/address already in use/i.test(output)) return "сетевой адрес уже занят";
  if (/unknown|not registered|unsupported|removed/i.test(output))
    return "сборка не принимает указанный протокол или параметр";
  if (/reality|shortid|publickey/i.test(output))
    return "некорректные параметры REALITY";
  if (/uuid|user id/i.test(output))
    return "некорректный идентификатор пользователя";
  return "проверьте параметры профиля и возможности сборки";
}
async function run(
  binary: string,
  args: string[],
  signal?: AbortSignal,
  cwd?: string,
  input?: object,
) {
  signal?.throwIfAborted();
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = execFile(
        binary,
        args,
        {
          cwd,
          signal,
          windowsHide: true,
          timeout: 10000,
          killSignal: "SIGKILL",
          maxBuffer: 8_000_000,
          env: environment(binary),
        },
        (err, out, stderr) => {
          if (err)
            reject(
              new NetworkError(
                "config",
                "Xray (" +
                  args.slice(0, args[0] === "api" ? 2 : 1).join(" ") +
                  "): " +
                  diagnostic(out + "\n" + stderr),
              ),
            );
          else resolve(out);
        },
      );
      child.stdin?.on("error", () => {});
      child.stdin?.end(input ? JSON.stringify(input) : undefined);
    });
  } catch (e) {
    signal?.throwIfAborted();
    throw e;
  }
}
export class XrayAdapter implements CoreAdapter {
  constructor(
    private log: (message: string) => void,
    private reconnect?: LinuxReconnect,
    private monitorEnabled = () => false,
  ) {}
  async inspect(binary: string, signal?: AbortSignal) {
    const version = (await run(binary, ["version"], signal)).split(/\r?\n/)[0];
    if (!/^Xray 26\.11\.9\s/.test(version))
      incompatible("требуется проверенная версия 26.11.9");
    const help = await run(binary, ["help", "api"], signal);
    for (const cmd of commands)
      if (!new RegExp("^\\s*" + cmd + "\\s+", "m").test(help))
        incompatible("в сборке отсутствует команда api " + cmd);
    const supported = ["win32", "linux"].includes(process.platform);
    if (!supported)
      incompatible("клиент поддерживает Xray TUN только на Windows и Linux");
    await run(
      binary,
      ["run", "-test", "-format", "json", "-c", "stdin:"],
      signal,
      undefined,
      {
        inbounds: [
          {
            protocol: "tun",
            port: 0,
            tag: "tun",
            settings: { name: "salo-probe" },
          },
        ],
        outbounds: [{ protocol: "blackhole", tag: "block" }],
        routing: { rules: [{ process: ["self/"], outboundTag: "block" }] },
        api: {
          tag: "control",
          services: ["StatsService", "HandlerService", "RoutingService"],
        },
        stats: {},
      },
    );
    return {
      version: "Xray 26.11.9",
      tags: [],
      tun: supported,
      processRouting: supported,
      apiCommands: commands,
      clashApi: false,
      amneziaWG: false,
    };
  }
  async preflight(binary: string, signal: AbortSignal) {
    if (process.platform === "win32") {
      if (
        !(
          await fs
            .stat(path.join(path.dirname(binary), "wintun.dll"))
            .catch(() => null)
        )?.isFile()
      )
        incompatible(
          "поместите wintun.dll соответствующей архитектуры рядом с xray.exe",
        );
    } else if (process.platform === "linux") {
      try {
        await fs.access("/dev/net/tun", fs.constants.R_OK | fs.constants.W_OK);
      } catch {
        incompatible("устройство /dev/net/tun недоступно для чтения и записи");
      }
      try {
        await exec("resolvectl", ["status"], {
          signal,
          timeout: 3000,
          maxBuffer: 1024 * 1024,
        });
      } catch {
        signal.throwIfAborted();
        incompatible(
          "для системного DNS требуется работающий systemd-resolved с resolvectl",
        );
      }
    }
  }
  private async prepare(
    binary: string,
    options: ConfigOptions,
    tun: boolean,
    signal: AbortSignal,
  ) {
    await this.inspect(binary, signal);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-xr-"));
    try {
      let socket = path.join(dir, "api.sock");
      if (process.platform === "win32") {
        // Xray recognizes a leading slash as an AF_UNIX address. All CLI
        // children run on the same drive, in the ACL-protected session dir.
        if (!/^[a-z]:\\/i.test(socket))
          incompatible(
            "для локального API требуется каталог TEMP на локальном диске",
          );
        const sys = path.join(
          process.env.SystemRoot ?? "C:\\Windows",
          "System32",
        );
        const { stdout } = await exec(
          path.join(sys, "whoami.exe"),
          ["/user", "/fo", "csv", "/nh"],
          { signal, windowsHide: true },
        );
        const sid = stdout.match(/\bS-1-[\d-]+\b/i)?.[0];
        if (!sid) incompatible("не удалось определить SID для защиты API");
        await exec(
          path.join(sys, "icacls.exe"),
          [dir, "/inheritance:r", "/grant:r", "*" + sid + ":(OI)(CI)F"],
          { signal, windowsHide: true },
        );
        socket = socket.slice(2).replaceAll("\\", "/");
      }
      if (Buffer.byteLength(socket) > 103 || socket.includes(","))
        incompatible(
          "путь TEMP слишком длинный или содержит запятую для сокета API",
        );
      const address = "unix://" + socket;
      const probe = {
        qualityPort: await freePort(),
        ids: options.profiles.map((p) => p.id),
        port: await freePort(),
        secret: randomBytes(32).toString("hex"),
      };
      const link = tun ? this.reconnect?.nextTun() : undefined;
      const file = path.join(dir, "config.json");
      const validate = async () => {
        const config = compileXray(
          options,
          socket + (process.platform === "linux" ? ",0600" : ""),
          tun,
          process.platform,
          link,
          probe,
          tun && this.monitorEnabled(),
        );
        await fs.writeFile(
          file,
          JSON.stringify({ ...config, routing: runtimeRouting(config) }),
          { mode: 0o600 },
        );
        await run(binary, ["run", "-test", "-c", file], signal, dir);
        return config;
      };
      const config = await validate().catch(async (error) => {
        signal.throwIfAborted();
        if (!tun || probe.ids.length < 2) throw error;
        probe.ids = [options.selectedId];
        return validate();
      });
      return { dir, address, file, config, link, probe };
    } catch (e) {
      await fs.rm(dir, { recursive: true, force: true });
      throw e;
    }
  }
  async check(
    binary: string,
    options: ConfigOptions,
    signal = new AbortController().signal,
  ) {
    const { dir } = await this.prepare(binary, options, true, signal);
    await fs.rm(dir, { recursive: true, force: true });
  }
  async launch(
    binary: string,
    options: ConfigOptions,
    tun: boolean,
    signal: AbortSignal,
  ): Promise<CoreSession> {
    const { dir, address, file, config, link, probe } = await this.prepare(
      binary,
      options,
      tun,
      signal,
    );
    let exited = false,
      started = false,
      detail = "",
      tail = "";
    const child = spawn(binary, ["run", "-c", file], {
      cwd: dir,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: environment(binary),
    });
    const done = new Promise<void>((resolve) => {
      function finish() {
        exited = true;
        child.stdout.destroy();
        child.stderr.destroy();
        resolve();
      }
      child.once("exit", finish);
      child.on("error", () => {
        if (!child.pid) finish();
      });
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk: Buffer) => {
        const line = chunk.toString();
        if (!started) {
          tail = (tail + line).slice(-4096);
          started = tail.includes("Xray 26.11.9 started");
        }
        if (
          !/\[error\]|failed to|permission denied|fatal|unable to|cannot /i.test(
            line,
          )
        )
          return;
        const safe = diagnostic(line);
        if (safe !== detail) this.log("Xray: " + safe);
        detail = safe;
      });
    const stop = async () => {
      if (!exited) {
        child.kill();
        await Promise.race([done, sleep(5000, undefined, { ref: false })]);
        if (!exited) {
          child.kill("SIGKILL");
          await done;
        }
      }
      await fs.rm(dir, { recursive: true, force: true });
    };
    const call: Call = (cmd, args = [], input, cancel) =>
      run(
        binary,
        ["api", cmd, "-s", address, "-t", "2", ...args],
        cancel,
        dir,
        input,
      );
    const control = new XrayControl(config, call);
    const names = new Map(
      options.profiles.map((p) => ["node-" + p.id, p.name]),
    );
    try {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        if (exited)
          throw new NetworkError(
            "startup",
            "Xray завершился: " + (detail || "ошибка запуска"),
          );
        if (!started) {
          await sleep(50, undefined, { signal });
          continue;
        }
        try {
          await call("statssys", [], undefined, signal);
        } catch {
          signal.throwIfAborted();
          await sleep(100, undefined, { signal });
          continue;
        }
        if (exited) continue;
        const ids = options.profiles
          .filter((p) =>
            config.routing.rules.some((r) => r.ruleTag === "quality-" + p.id),
          )
          .map((p) => p.id);
        if (
          !tun &&
          options.profiles.length > 1 &&
          ids.length !== options.profiles.length
        ) {
          incompatible("Для части профилей требуется отдельный запуск");
        }
        if (
          control.switchIds.length &&
          (await control.selected(signal)) !== options.selectedId
        )
          incompatible("Xray не подтвердил начальный сервер");
        return {
          done,
          stop,
          engine: "xray",
          selector: control.switchIds.length
            ? {
                get ids() {
                  return control.switchIds;
                },
                current: (cancel) => control.selected(cancel),
                select: (id, cancel) => control.select(id, cancel),
                async verify(id, cancel) {
                  if (id !== null && !control.switchIds.includes(id))
                    throw new NetworkError("config", "Неизвестный выход Xray");
                  const result = await probeXray(
                    probe,
                    id ?? "",
                    cancel,
                    id === null
                      ? undefined
                      : { port: probe.qualityPort, user: qualityUser(id) },
                  );
                  cancel.throwIfAborted();
                  if (result.ms === null)
                    throw new NetworkError(
                      "config",
                      "Нет HTTPS-ответа через выбранный сервер Xray",
                    );
                },
              }
            : undefined,
          quality: {
            ids,
            run(id, q, speed, signal, delayOnly) {
              if (!ids.includes(id)) throw Error("Выход отсутствует в сессии");
              return probeQuality(
                {
                  port: probe.qualityPort,
                  user: qualityUser(id),
                  secret: probe.secret,
                },
                id,
                q,
                speed,
                signal,
                undefined,
                delayOnly,
              );
            },
          },
          monitor: {
            kind: "xray",
            read: (signal) => control.sample(signal, names),
          },
          setZapretMode: (mode, cancel) => control.setZapretMode(mode, cancel),
          xrayStatus: () => control.status(),
          xrayBalance: (p, t) => control.balance(p, t),
          applyPolicy: (opts, cancel) =>
            control.apply(
              compileXray(
                opts,
                config.api.listen,
                tun,
                process.platform,
                link,
                probe,
                config.policy.system.statsOutboundUplink,
              ),
              cancel,
            ),
          measure: (id, cancel) => probeXray(probe, id, cancel),
        };
      }
      throw new NetworkError(
        "startup",
        "Локальный API Xray не готов: " +
          (detail || "проверьте доступ к AF_UNIX"),
      );
    } catch (e) {
      await stop();
      throw e;
    }
  }
}
