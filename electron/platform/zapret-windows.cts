import { createHash } from "node:crypto";
import { isIP } from "node:net";
import {
  strategies,
  strategyLabel,
  defaultZapretFilters,
  type ZapretFilters,
} from "../../src/shared/api/zapret";
import path from "node:path";
import fs from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { scrub } from "../diagnostics-service.cjs";
import { isDeepStrictEqual, promisify } from "node:util";
import { systemPowerShell } from "./windows.cjs";
import { includesDiscord, zapretDomains } from "../zapret-routing.cjs";
import type { ZapretMode } from "../../src/shared/api/contracts";

export const zapretSupported =
  process.platform === "win32" && process.arch === "x64";
export const versionPattern = /^\d{1,5}(?:\.\d{1,5}){2,3}$/;
function root() {
  if (!zapretSupported || !process.env.ProgramFiles)
    throw Error("Сборка Flowseal доступна на Windows x64");
  return path.join(process.env.ProgramFiles, "salo.connect", "zapret");
}
export function compareVersions(a: string, b: string) {
  const x = a.split(".").map(Number),
    y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}
export async function installedVersions() {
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

// Materialize only runtime resources as regular files under our protected staging directory.
const extract = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($env:SALO_ZAPRET_ARCHIVE)
try {
  $total = 0
  foreach ($entry in $zip.Entries) {
    if (-not $entry.FullName.StartsWith($env:SALO_ZAPRET_PREFIX, [StringComparison]::Ordinal)) { continue }
    $name = $entry.FullName.Substring($env:SALO_ZAPRET_PREFIX.Length)
    if ($name -cmatch '^general( \([A-Z0-9 ]+\))?\.bat$') {
      $name = 'filters/' + $name
    } elseif ($name -cmatch '^lua/(wssize-compensate|wssize-retry|quic-upgrade)\.lua$' -or $name -cmatch '^lists/(ipset-all\.txt(\.backup)?|ipset-exclude\.txt|list-exclude\.txt)$') {
      $name = 'filters/' + [IO.Path]::GetFileName($name)
    } elseif ($name -cnotmatch '^(bin/(winws2\.exe|WinDivert\.dll|WinDivert64\.sys|cygwin1\.dll|[a-zA-Z0-9_-]+\.bin)|lua/(blobs|zapret-lib|zapret-antidpi)\.lua)$') { continue }
    $total += $entry.Length
    if ($total -gt 67108864) { throw 'size' }
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, [IO.Path]::Combine($env:SALO_ZAPRET_STAGE,$name), $false)
  }
} finally { $zip.Dispose() }
`;
const filterFiles = [
  "addresses.txt",
  "ipset-exclude.txt",
  "list-exclude.txt",
  "wssize-compensate.lua",
  "wssize-retry.lua",
];
export const recipeFile = (id: ZapretFilters["strategy"]) =>
  strategyLabel(id).replace("General", "general") + ".bat";
const allFiles = [
  ...filterFiles,
  "quic-upgrade.lua",
  ...strategies.map(recipeFile),
];
const runtimeFiles = [
  "bin/winws2.exe",
  "bin/WinDivert.dll",
  "bin/WinDivert64.sys",
  "bin/cygwin1.dll",
  "lua/blobs.lua",
  "lua/zapret-lib.lua",
  "lua/zapret-antidpi.lua",
];

async function usableFile(file: string) {
  try {
    const stat = await fs.lstat(file);
    return (
      stat.isFile() &&
      (stat.size > 0 || /(?:list|ipset)-exclude\.txt$/.test(file))
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

const inventoryFile = "runtime-sha256.json";

async function fileDigest(file: string) {
  return createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex");
}

const requiredFiles = [
  ...runtimeFiles,
  ...allFiles.map((name) => "filters/" + name),
];

async function inventory(dir: string) {
  const entries: [string, string][] = [];
  for (const group of ["bin", "lua", "filters"]) {
    const folder = path.join(dir, group);
    if (!(await fs.lstat(folder)).isDirectory()) return null;
    for (const name of (await fs.readdir(folder)).sort()) {
      const file = path.join(folder, name);
      if (!(await usableFile(file))) return null;
      entries.push([group + "/" + name, await fileDigest(file)]);
    }
  }
  const names = new Set(entries.map(([name]) => name));
  return requiredFiles.every((name) => names.has(name)) ? entries : null;
}

export async function verifiedRuntime(dir: string) {
  try {
    const manifest = path.join(dir, inventoryFile);
    if (!(await fs.lstat(dir)).isDirectory() || !(await usableFile(manifest)))
      return false;
    const entries: unknown = JSON.parse(await fs.readFile(manifest, "utf8"));
    // Enumerate the actual tree. Never resolve paths supplied by the manifest.
    return (
      Array.isArray(entries) && isDeepStrictEqual(entries, await inventory(dir))
    );
  } catch (e) {
    if (
      e instanceof SyntaxError ||
      (e as NodeJS.ErrnoException).code === "ENOENT"
    )
      return false;
    throw e;
  }
}

export async function hasFilterResources(version: string) {
  return (
    versionPattern.test(version) && verifiedRuntime(path.join(root(), version))
  );
}

// Publish complete files from the verified ZIP. Healthy, possibly open files stay in place.
export async function repairRuntime(staged: string, installed: string) {
  for (const dir of ["bin", "lua", "filters"]) {
    const target = path.join(installed, dir);
    await fs.mkdir(target, { recursive: true });
    if (!(await fs.lstat(target)).isDirectory())
      throw Error("Некорректный каталог Zapret");
    for (const name of await fs.readdir(path.join(staged, dir))) {
      const file = path.join(target, name);
      const source = path.join(staged, dir, name);
      if (
        !(await usableFile(file)) ||
        (await fileDigest(file)) !== (await fileDigest(source))
      )
        await fs.rename(source, file);
    }
  }
}

// The 2.0.0 ZIP ships in "none" mode. Its actual address list is the backup.
export async function prepareFilterResources(dir: string) {
  for (const candidate of ["ipset-all.txt", "ipset-all.txt.backup"]) {
    const file = path.join(dir, candidate);
    const contents = await fs
      .readFile(file, "utf8")
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
    const lines = contents
      .split(/\r?\n/)
      .map((line) => line.split("#")[0].trim())
      .filter(Boolean);
    if (!lines.length || lines.includes("203.0.113.113/32")) continue;
    if (
      !lines.every((line) => {
        const [address, bits, extra] = line.split("/");
        const family = isIP(address);
        return (
          family &&
          extra === undefined &&
          (bits === undefined ||
            (/^\d{1,3}$/.test(bits) &&
              Number(bits) <= (family === 4 ? 32 : 128)))
        );
      })
    )
      throw Error("Повреждён список адресов Flowseal");
    await fs.rename(file, path.join(dir, "addresses.txt"));
    break;
  }
  for (const file of filterFiles) {
    const stat = await fs.lstat(path.join(dir, file));
    if (!stat.isFile() || (!stat.size && !file.endsWith("-exclude.txt")))
      throw Error("Неполный комплект фильтров");
  }
}
export async function installZip(version: string, bytes: Buffer) {
  if (!versionPattern.test(version)) throw Error("Некорректная версия Zapret");
  await fs.mkdir(root(), { recursive: true });
  const stage = await fs.mkdtemp(path.join(root(), ".install-"));
  const runtime = path.join(stage, "runtime");
  try {
    await fs.mkdir(path.join(runtime, "bin"), { recursive: true });
    await fs.mkdir(path.join(runtime, "lua"));
    const filters = path.join(runtime, "filters");
    await fs.mkdir(filters);
    const archive = path.join(stage, "release.zip");
    await fs.writeFile(archive, bytes, { flag: "wx" });
    await promisify(execFile)(
      systemPowerShell(),
      ["-NoProfile", "-NonInteractive", "-Command", extract],
      {
        env: {
          ...process.env,
          SALO_ZAPRET_ARCHIVE: archive,
          SALO_ZAPRET_STAGE: runtime,
          SALO_ZAPRET_PREFIX: "zapret-discord-youtube-" + version + "/",
        },
        timeout: 30000,
        windowsHide: true,
      },
    );
    await prepareFilterResources(filters);
    const entries = await inventory(runtime);
    if (!entries) throw Error("Неполный комплект файлов Zapret");
    await fs.writeFile(
      path.join(runtime, inventoryFile),
      JSON.stringify(entries),
    );
    const installed = path.join(root(), version);
    if ((await installedVersions()).includes(version)) {
      await repairRuntime(runtime, installed);
      if (!isDeepStrictEqual(entries, await inventory(installed)))
        throw Error("Состав каталога Zapret отличается от релиза");
      await fs.rename(
        path.join(runtime, inventoryFile),
        path.join(installed, inventoryFile),
      );
    } else await fs.rename(runtime, installed);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw Error(
      "Не удалось установить Zapret" + (reason ? ": " + scrub(reason) : ""),
    );
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}
type Enabled = Exclude<ZapretMode, "off">;
export function winwsArgs(
  mode: Enabled,
  settings: ZapretFilters = defaultZapretFilters,
) {
  const voice = includesDiscord(mode);
  const hosts = "--hostlist-domains=" + zapretDomains(mode).join(",");
  const ipProfiles = settings.ipset !== "none";
  const gameTCP =
    ipProfiles && (settings.game === "tcp" || settings.game === "both");
  const gameUDP =
    ipProfiles && (settings.game === "udp" || settings.game === "both");
  const tcp = voice
    ? "80,443,2053,2083,2087,2096,8443"
    : ipProfiles
      ? "80,443,8443"
      : "80,443";
  const udp = voice ? "443,19294-19344,50000-50100" : "443";
  const args = [
    "--wf-tcp-out=" + tcp + (gameTCP ? "," + settings.tcpPorts : ""),
    "--wf-udp-out=" + udp + (gameUDP ? "," + settings.udpPorts : ""),
    "--lua-init=@../lua/blobs.lua",
    "--lua-init=@../lua/zapret-lib.lua",
    "--lua-init=@../lua/zapret-antidpi.lua",
  ];
  const profiles: string[][] = [];
  if (mode !== "discord" && settings.youtubeWS !== "disabled") {
    args.push(
      "--wf-tcp-empty=1",
      "--ipcache-hostname=1",
      "--lua-init=@../filters/wssize-compensate.lua",
      "--lua-init=@../filters/wssize-retry.lua",
    );
    const actions = {
      "ws-fake": [
        "--lua-desync=fake:blob=gz:tcp_seq=-10000:tcp_ack=-66000:ip_id=zero:repeats=5",
        "--lua-desync=multidisorder:pos=1,midsld:ip_id=zero",
      ],
      "ws-disorder": ["--lua-desync=multidisorder:pos=1,midsld-1:ip_id=zero"],
      "ws-disorder2": [
        "--lua-desync=multidisorder:pos=1,sld+2,midsld+2,endhost-3:ip_id=zero",
      ],
    };
    if (settings.youtubeWS === "ws-fake") args.push("--blob=gz:0x00000000");
    profiles.push([
      "--filter-tcp=443",
      "--hostlist-domains=googlevideo.com",
      "--payload=all",
      "--in-range=-s1",
      "--lua-desync=wssize_first_retry",
      "--lua-desync=wssize_compensate",
      "--in-range=x",
      "--lua-desync=wssize:wsize=1:scale=1",
      "--payload=tls_client_hello",
      ...actions[settings.youtubeWS],
    ]);
  }
  const split = "--lua-desync=multisplit:";
  const mediaTLS =
    split +
    (settings.strategy === "alt2"
      ? "pos=2:seqovl=652:seqovl_pattern=tls_google"
      : "pos=1:seqovl=681:seqovl_pattern=tls_google");
  const generalTLS =
    settings.strategy === "alt2"
      ? mediaTLS
      : split + "pos=1:seqovl=568:seqovl_pattern=tls_4pda";
  const quic = [
    "--payload=quic_initial",
    "--lua-desync=fake:blob=quic_google:repeats=6",
  ];
  profiles.push(["--filter-udp=443", hosts, ...quic]);
  if (voice)
    profiles.push(
      [
        "--filter-udp=19294-19344,50000-50100",
        "--filter-l7=discord,stun",
        "--payload=discord_ip_discovery,stun",
        "--lua-desync=fake:blob=ACTIVE_DISCORD:repeats=6",
      ],
      [
        "--filter-tcp=2053,2083,2087,2096,8443",
        "--hostlist-domains=discord.media",
        "--payload=tls_client_hello",
        mediaTLS,
      ],
    );
  if (mode !== "discord")
    profiles.push([
      "--filter-tcp=443",
      "--hostlist-domains=" + zapretDomains("youtube").join(","),
      "--payload=tls_client_hello",
      mediaTLS + ":ip_id=zero",
    ]);
  profiles.push([
    "--filter-tcp=80,443",
    hosts,
    "--payload=tls_client_hello,http_req",
    generalTLS,
  ]);
  if (ipProfiles) {
    const ips = ["--ipset-exclude=../filters/ipset-exclude.txt"];
    if (settings.ipset === "loaded")
      ips.push("--ipset=../filters/addresses.txt");
    const ipHosts = [...ips, "--hostlist-exclude=../filters/list-exclude.txt"];
    profiles.push(
      ["--filter-udp=443", ...ipHosts, ...quic],
      [
        "--filter-tcp=80,443,8443",
        ...ipHosts,
        "--payload=tls_client_hello,http_req",
        generalTLS,
      ],
    );
    if (gameTCP)
      profiles.push([
        "--filter-tcp=" + settings.tcpPorts,
        ...ips,
        "--out-range=-n3",
        "--payload=all",
        generalTLS + ":payload=all",
      ]);
    if (gameUDP)
      profiles.push([
        "--filter-udp=" + settings.udpPorts,
        ...ips,
        "--out-range=-n2",
        "--payload=all",
        "--lua-desync=fake:blob=ACTIVE_GAME:repeats=12:payload=all",
      ]);
  }
  for (const [index, profile] of profiles.entries()) {
    if (index) args.push("--new");
    args.push(...profile);
  }
  return args;
}
// Read the release command as data. Never execute the batch file or its service commands.
export function releaseArgs(
  source: string,
  mode: Enabled,
  settings: ZapretFilters,
) {
  const marker = '"%BIN%winws2.exe" ';
  const pos = source.indexOf(marker);
  if (pos < 0 || source.length > 65536)
    throw Error("Неизвестный формат стратегии Zapret");
  const parts =
    source
      .slice(pos + marker.length)
      .replace(/\^\s*\r?\n/g, " ")
      .match(/(?:[^\s"]+|"[^"]*")+/g)
      ?.map((v) => v.replaceAll('"', "")) ?? [];
  const base = winwsArgs(mode, settings);
  const wsStart = base.indexOf("--filter-tcp=443");
  const hasWS = settings.youtubeWS !== "disabled" && mode !== "discord";
  const wsEnd = hasWS ? base.indexOf("--new", wsStart) : -1;
  const args: string[] = [];
  const groups: string[][] = [[]];
  for (const part of parts) {
    if (part === "--new") groups.push([]);
    else groups[groups.length - 1].push(part);
  }
  for (const group of groups) {
    const name = group.find((v) => v.startsWith("--name="))?.slice(7);
    if (group.includes("%YoutubeWSProfile%") && hasWS)
      args.push(...base.slice(wsStart, wsEnd), "--new");
    if (
      (name?.startsWith("Discord") && mode === "youtube") ||
      ((name === "Youtube" || name === "Googlevideo") && mode === "discord")
    )
      continue;
    if (
      (name?.startsWith("IP ") || name?.startsWith("GameFilter")) &&
      settings.ipset === "none"
    )
      continue;
    if (
      name?.startsWith("GameFilter") &&
      settings.game !== "both" &&
      settings.game !== name.slice(11).toLowerCase()
    )
      continue;
    for (let token of group) {
      if (token === "%YoutubeWSProfile%") continue;
      if (token === "%YoutubeWSOptions%") {
        if (hasWS)
          args.push(...base.slice(base.indexOf("--wf-tcp-empty=1"), wsStart));
        continue;
      }
      if (token.startsWith("--wf-tcp-out=")) {
        args.push(base[0]);
        continue;
      }
      if (token.startsWith("--wf-udp-out=")) {
        args.push(base[1]);
        continue;
      }
      if (token.includes("-user.txt")) continue;
      if (token === "--hostlist=%LISTS%list-google.txt")
        token = "--hostlist-domains=" + zapretDomains("youtube").join(",");
      if (token === "--hostlist=%LISTS%list-general.txt")
        token = "--hostlist-domains=" + zapretDomains(mode).join(",");
      if (token === "--ipset=%LISTS%ipset-all.txt") {
        if (settings.ipset !== "loaded") continue;
        token = "--ipset=../filters/addresses.txt";
      }
      token = token
        .replace("%LISTS%", "../filters/")
        .replace("%LUA%quic-upgrade.lua", "../filters/quic-upgrade.lua")
        .replace("%LUA%", "../lua/")
        .replace("%GameFilterTCP%", settings.tcpPorts)
        .replace("%GameFilterUDP%", settings.udpPorts);
      if (
        !/^--(?:lua-init|lua-desync|blob|template|import|name|ipset-exclude|hostlist-exclude|hostlist-exclude-domains|hostlist-domains|ipset|filter-udp|filter-tcp|filter-l7|payload|out-range|ipcache-hostname|ipcache-lifetime)=/.test(
          token,
        ) ||
        token.includes("%")
      )
        throw Error("Неподдерживаемый параметр стратегии Zapret");
      args.push(token);
    }
    args.push("--new");
  }
  args.pop();
  return args;
}
// Limit interception to uplinks so WinDivert does not modify packets before TUN routing.
export async function uplinkFilter() {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$physical = @(Get-NetAdapter -Physical | Select-Object -ExpandProperty ifIndex)",
    "$gateways = @(Get-NetRoute -PolicyStore ActiveStore | Where-Object { $_.DestinationPrefix -in '0.0.0.0/0','::/0' -and $_.NextHop -notin '0.0.0.0','::','172.28.99.2','fdfe:dcba:9876::2' } | Select-Object -ExpandProperty InterfaceIndex)",
    "@($physical + $gateways) | Sort-Object -Unique",
  ].join("; ");
  const { stdout } = await promisify(execFile)(
    systemPowerShell(),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      windowsHide: true,
      timeout: 10000,
    },
  ).catch(() => {
    throw Error("Не удалось определить внешние интерфейсы Windows");
  });
  const ids = stdout.trim().split(/\s+/);
  if (ids.length > 128 || ids.some((id) => !/^[1-9]\d{0,8}$/.test(id)))
    throw Error("Не найдены внешние сетевые интерфейсы для Zapret");
  return (
    "--wf-raw-filter=(" + ids.map((id) => "ifIdx == " + id).join(" or ") + ")"
  );
}

export async function startWinws(
  version: string,
  mode: Enabled,
  filters: ZapretFilters,
) {
  if (!versionPattern.test(version)) throw Error("Некорректная версия Zapret");
  if (!(await hasFilterResources(version)))
    throw Error(
      "Файлы Zapret не прошли проверку. Нажмите «Проверить обновления»",
    );
  const dir = path.join(root(), version);
  const cwd = path.join(dir, "bin");
  const recipe = await fs.readFile(
    path.join(dir, "filters", recipeFile(filters.strategy)),
    "utf8",
  );
  const child = spawn(
    path.join(cwd, "winws2.exe"),
    [...releaseArgs(recipe, mode, filters), await uplinkFilter()],
    {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return monitorWinws(child);
}

export async function monitorWinws(
  child: ReturnType<typeof spawn>,
  timeoutMs = 15000,
) {
  let ended = false;
  let exitReason = "";
  let stderr = "";
  const done = new Promise<void>((resolve) => {
    child.once("error", (e: NodeJS.ErrnoException) => {
      if (!child.pid)
        exitReason =
          "Windows не запустила winws2.exe (" +
          (e.code ?? "код неизвестен") +
          ")";
    });
    // Give stderr time to drain, but inherited pipes must not delay route cleanup.
    let drain: NodeJS.Timeout | undefined;
    child.once("exit", () => {
      drain = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 250);
    });
    child.once("close", (code, signal) => {
      clearTimeout(drain);
      ended = true;
      exitReason ||=
        "winws2.exe завершился (" +
        (signal ? "сигнал " + signal : "код " + (code ?? "неизвестен")) +
        ")";
      resolve();
    });
  });
  function detail() {
    const safe = scrub(
      stderr
        .replace(
          /(?:password|passwd|token|key|secret|authorization)["']?\s*[:=]\s*[^\r\n]+/gi,
          "[скрыто]",
        )
        .replace(/[\x00-\x08\x0b-\x1f]+/g, " ")
        .trim(),
    );
    return safe ? " · " + safe : "";
  }
  async function stop() {
    if (
      !ended &&
      child.exitCode === null &&
      child.signalCode === null &&
      !child.kill()
    )
      throw Error("Не удалось остановить winws2.exe");
    await done;
  }
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    // Keep the prefix so truncation cannot remove a secret's key or URL scheme.
    if (stderr.length < 4096) stderr += chunk.slice(0, 4096 - stderr.length);
  });
  const marker = "windivert initialized. capture is started.";
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            Error(
              "За " +
                timeoutMs / 1000 +
                " с winws2.exe не сообщил о начале захвата" +
                detail(),
            ),
          ),
        timeoutMs,
      );
      for (const stream of [child.stdout, child.stderr]) {
        let tail = "";
        stream?.setEncoding("utf8").on("data", (chunk: string) => {
          const message = tail + chunk;
          if (message.includes(marker)) {
            clearTimeout(timer);
            resolve();
          }
          tail = message.slice(-marker.length);
        });
      }
      void done.then(() => {
        clearTimeout(timer);
        reject(Error(exitReason + detail()));
      });
    });
    return {
      done,
      stop,
      get exitDetail() {
        return exitReason + detail();
      },
      get alive() {
        return !ended && child.exitCode === null && child.signalCode === null;
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
