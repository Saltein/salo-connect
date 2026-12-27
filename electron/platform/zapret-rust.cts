import { validateRustSettings } from "../zapret-routing.cjs";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ZapretMode } from "../../src/shared/api/contracts";
import {
  compareVersions,
  monitorWinws,
  uplinkFilter,
  versionPattern,
  recipeFile,
  releaseArgs,
} from "./zapret-windows.cjs";
import { startLinuxZapret } from "./zapret-linux.cjs";

import {
  allowedInterface,
  rustBlobs,
  type ZapretFilters,
  type RustSettings,
} from "../../src/shared/api/zapret";

const exec = promisify(execFile);
const linux = process.platform === "linux";
export const rustSupported =
  process.arch === "x64" && (linux || process.platform === "win32");
const cli = linux ? "zapret-rust" : "zapret-rust.exe";

// sha256sum of LC_ALL=C sha256sum manifests, with paths relative to the CLI cache.
export const rustRepo = "zapret-discord-youtube-linux";
const linuxDigest =
  "cade8a8f48702f21b0517cabd8d1408ed5dc3d5a466486dd746532d2465cc737";
const windowsDigest =
  "9084ed9c53b83dcc24a541ac828ec5a063ae646844e6d805e447103c35099b84";
const packDigest =
  "4a9806faff780b6787c64fd350d2f3004afbb57ad76b2b6a969d6924ac24fd1f";
const rootLinux = "/opt/salo-connect/zapret-rust";
function root() {
  if (!rustSupported || (!linux && !process.env.ProgramFiles))
    throw Error("Zapret-Rust доступен на Windows и Linux x64");
  return linux
    ? rootLinux
    : path.join(process.env.ProgramFiles!, "salo.connect", "zapret-rust");
}
function directory(version: string) {
  if (!versionPattern.test(version)) throw Error("Неверная версия Zapret-Rust");
  return path.join(root(), version);
}
export async function rustVersions() {
  const entries = await fs
    .readdir(root(), { withFileTypes: true })
    .catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return [];
      throw e;
    });
  return entries
    .filter((e) => e.isDirectory() && versionPattern.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => compareVersions(b, a));
}

const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
async function verifyComponent(dir: string, sub: string, digest: string) {
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return false;
    const manifest = createHash("sha256");
    async function visit(relative: string) {
      const file = path.join(dir, relative);
      const stat = await fs.lstat(file);
      if (
        stat.isDirectory() &&
        [
          rustRepo,
          "bin2",
          ...["bin", "lists", "lua"].map((d) => rustRepo + "/" + d),
        ].includes(relative)
      ) {
        for (const name of (await fs.readdir(file)).sort())
          await visit(relative + "/" + name);
      } else {
        if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw Error();
        manifest.update(hash(await fs.readFile(file)) + "  " + relative + "\n");
      }
    }
    await visit(sub);
    return manifest.digest("hex") === digest;
  } catch {
    return false;
  }
}
async function inspectRuntime(dir: string, platform: NodeJS.Platform) {
  const [core, pack] = await Promise.all([
    verifyComponent(
      dir,
      "bin2",
      platform === "linux" ? linuxDigest : windowsDigest,
    ),
    verifyComponent(dir, rustRepo, packDigest),
  ]);
  if (core && platform === "linux") {
    try {
      await fs.access(path.join(dir, "bin2", "nfqws2"), fs.constants.X_OK);
    } catch {
      return { core: false, pack };
    }
  }
  return { core, pack };
}
export async function verifyRustKit(dir: string, platform = process.platform) {
  const { core, pack } = await inspectRuntime(dir, platform);
  return core && pack;
}
function interfaces() {
  return linux
    ? Object.keys(os.networkInterfaces()).filter(allowedInterface).sort()
    : [];
}
export async function inspectRust(version?: string) {
  const dir = version && directory(version);
  const runtime = dir
    ? await inspectRuntime(dir, process.platform)
    : { core: false, pack: false };
  let valid = false;
  if (dir) {
    try {
      const file = path.join(dir, cli);
      if (linux) await fs.access(file, fs.constants.X_OK);
      valid =
        (await fs.lstat(file)).isFile() &&
        hash(await fs.readFile(file)) ===
          (await fs.readFile(path.join(dir, "sha256"), "utf8")).trim();
    } catch {
      /* Missing CLI or checksum. */
    }
  }
  return { ...runtime, cli: valid, interfaces: interfaces() };
}
export async function rustResources(version: string) {
  const status = await inspectRust(version);
  return status.cli && status.core && status.pack;
}

// Publish just the verified v2 runtime and data. Never execute a downloaded BAT.
export const installRustLinux = `set -eu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
umask 022
install -d -m 755 "$4"
stage=$(mktemp -d "$4/.install-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cd "$stage"
r=zapret-discord-youtube-linux
mkdir -p kit/bin2 kit/$r/bin kit/$r/lists kit/$r/lua
install -m 755 -- "$1" kit/zapret-rust
printf '%s  kit/zapret-rust\\n' "$2" | sha256sum -c --status
printf '%s' "$2" >kit/sha256
timeout 90 kit/zapret-rust --cache-dir "$stage/cache" --generation v2 --download-zapret v1.0.8 || exit 21
timeout 90 kit/zapret-rust --cache-dir "$stage/cache" --generation v2 --download-strategies 2.0.0 || exit 22
install -m 755 cache/bin2/nfqws2 kit/bin2/
install -m 644 cache/$r/bin/*.bin kit/$r/bin/
install -m 644 cache/$r/general*.bat kit/$r/
install -m 644 cache/$r/lists/*.txt cache/$r/lists/ipset-all.txt.backup kit/$r/lists/
install -m 644 cache/$r/lua/*.lua kit/$r/lua/
cd kit
test "$(sha256sum bin2/* | sha256sum | cut -d' ' -f1)" = "${linuxDigest}" || exit 23
test "$(sha256sum $r/bin/*.bin $r/general*.bat $r/lists/* $r/lua/*.lua | sha256sum | cut -d' ' -f1)" = "${packDigest}" || exit 24
status=$(timeout 10 ./zapret-rust --cache-dir "$stage/kit" --generation v2 --status)
echo "$status" | grep -Fxq nfqws_installed=true || exit 23
echo "$status" | grep -Fxq strategies_installed=true || exit 24
cd ..
target="$4/$3"
if [ -e "$target" ]; then mv -T -- "$target" "$stage/old"; fi
if ! mv -T kit "$target"; then
  if [ -d "$stage/old" ]; then mv -T "$stage/old" "$target" || trap - EXIT; fi
  exit 1
fi`;

async function installWindows(stage: string, target: string, digest: string) {
  const kit = path.join(stage, "kit");
  const cache = path.join(stage, "cache");
  const repo = path.join(cache, rustRepo);
  await fs.mkdir(kit);
  await fs.rename(path.join(stage, cli), path.join(kit, cli));
  await fs.writeFile(path.join(kit, "sha256"), digest);
  for (const action of [
    ["--download-zapret", "v1.0.8"],
    ["--download-strategies", "2.0.0"],
  ]) {
    await exec(
      path.join(kit, cli),
      ["--cache-dir", cache, "--generation", "v2", ...action],
      {
        cwd: stage,
        windowsHide: true,
        timeout: 90000,
      },
    ).catch(() => {
      throw Error(
        action[0] === "--download-zapret"
          ? "Не удалось скачать ядро Zapret"
          : "Не удалось скачать стратегии Zapret",
      );
    });
  }
  await fs.mkdir(path.join(kit, "bin2"));
  for (const name of [
    "winws2.exe",
    "WinDivert.dll",
    "WinDivert64.sys",
    "cygwin1.dll",
  ])
    await fs.copyFile(
      path.join(cache, "bin2", name),
      path.join(kit, "bin2", name),
    );
  for (const [sub, pattern] of [
    ["", /^general[() a-zA-Z0-9]*\.bat$/],
    ["bin", /^[\w.-]+\.bin$/],
    ["lists", /^[\w-]+\.txt(?:\.backup)?$/],
    ["lua", /^[\w-]+\.lua$/],
  ] as const) {
    const dest = path.join(kit, rustRepo, sub);
    await fs.mkdir(dest);
    for (const name of await fs.readdir(path.join(repo, sub))) {
      if (pattern.test(name))
        await fs.copyFile(path.join(repo, sub, name), path.join(dest, name));
    }
  }
  if (!(await verifyRustKit(kit)))
    throw Error("Проверка комплекта Zapret-Rust не пройдена");
  const { stdout } = await exec(
    path.join(kit, cli),
    ["--cache-dir", kit, "--generation", "v2", "--status"],
    { windowsHide: true, timeout: 10000 },
  );
  if (
    !/^nfqws_installed=true$/m.test(stdout) ||
    !/^strategies_installed=true$/m.test(stdout)
  )
    throw Error("Zapret-Rust не обнаружил ядро или стратегии");
  const old = stage + "-backup";
  await fs.rename(target, old).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
  });
  try {
    await fs.rename(kit, target);
  } catch (e) {
    await fs.rename(old, target);
    throw e;
  }
  await fs.rm(old, { force: true, recursive: true });
}

export async function installRust(version: string, bytes: Buffer) {
  const target = directory(version);
  if (!linux) await fs.mkdir(root(), { recursive: true });
  const stage = await fs.mkdtemp(
    path.join(linux ? os.tmpdir() : root(), ".salo-rust-"),
  );
  try {
    const file = path.join(stage, cli);
    await fs.writeFile(file, bytes, { flag: "wx", mode: 0o600 });
    const digest = hash(bytes);
    if (linux) {
      await exec(
        "/usr/bin/pkexec",
        [
          "/bin/sh",
          "-c",
          installRustLinux,
          "install-zapret",
          file,
          digest,
          version,
          root(),
        ],
        { timeout: 240000 },
      );
    } else await installWindows(stage, target, digest);
  } catch (e) {
    const code = (e as { code?: number }).code;
    if (linux && (code === 21 || code === 22))
      throw Error(
        code === 21
          ? "Не удалось скачать ядро Zapret"
          : "Не удалось скачать стратегии Zapret",
      );
    if (linux && (code === 23 || code === 24))
      throw Error(
        code === 23
          ? "Ядро Zapret не прошло проверку"
          : "Стратегии Zapret не прошли проверку",
      );
    if (!linux && e instanceof Error && !("code" in e)) throw e;
    if (linux && (code === 126 || code === 127))
      throw Error("Установка Zapret-Rust не подтверждена в polkit");
    throw Error(
      "Установка Zapret-Rust не завершена. Проверьте доступ к GitHub и права на установку",
    );
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

export async function rustLaunch(
  dir: string,
  mode: Exclude<ZapretMode, "off">,
  filters: ZapretFilters | RustSettings,
) {
  const settings = validateRustSettings(filters);
  const repo = path.join(dir, rustRepo);
  const source = await fs.readFile(
    path.join(repo, recipeFile(settings.strategy)),
    "utf8",
  );
  const args = releaseArgs(source, mode, settings).map((arg) => {
    if (arg === "--ipset=../filters/addresses.txt" && settings.customIps)
      return "--ipset-ip=" + settings.customIps;
    const token = arg
      .replace("../filters/addresses.txt", "../lists/ipset-all.txt.backup")
      .replace("../filters/", arg.endsWith(".lua") ? "../lua/" : "../lists/")
      .replace("blob=ACTIVE_DISCORD", "blob=" + rustBlobs[settings.fakeDiscord])
      .replace("blob=ACTIVE_GAME", "blob=" + rustBlobs[settings.fakeGame]);
    if (settings.ttl === null || !token.startsWith("--lua-desync="))
      return token;
    const parts = token
      .split(":")
      .filter((part) => !/^ip6?_(?:auto)?ttl=/.test(part));
    return [
      ...parts,
      "ip_autottl=1," + settings.ttl + "-20",
      "ip6_autottl=1," + settings.ttl + "-20",
    ].join(":");
  });
  return {
    cwd: path.join(repo, "bin"),
    args,
    backend: settings.backend,
    interfaceName: settings.interfaceName,
  };
}

export async function startRust(
  version: string,
  mode: Exclude<ZapretMode, "off">,
  filters: ZapretFilters | RustSettings,
) {
  if (!(await rustResources(version)))
    throw Error("Восстановите ядро и стратегии Zapret-Rust в настройках");
  const { cwd, args, interfaceName, backend } = await rustLaunch(
    directory(version),
    mode,
    filters,
  );
  if (linux) {
    if (interfaceName !== "any" && !interfaces().includes(interfaceName))
      throw Error("Сетевой интерфейс Zapret-Rust недоступен");
    return startLinuxZapret(cwd, args, interfaceName, backend);
  }
  const file = path.join(directory(version), "bin2", "winws2.exe");
  args.push(await uplinkFilter());
  await exec(file, ["--dry-run", ...args], {
    cwd,
    windowsHide: true,
    timeout: 10000,
  }).catch(() => {
    throw Error("winws2 отклонил параметры Zapret-Rust");
  });
  return monitorWinws(
    spawn(file, args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
}
