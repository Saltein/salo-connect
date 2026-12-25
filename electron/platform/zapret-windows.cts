import { isIP } from "node:net";
import {
  defaultZapretFilters,
  type ZapretFilters,
} from "../../src/shared/api/zapret";
import path from "node:path";
import fs from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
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
    if ($name -cmatch '^lua/(wssize-compensate|wssize-retry)\.lua$' -or $name -cmatch '^lists/(ipset-all\.txt(\.backup)?|ipset-exclude\.txt|list-exclude\.txt)$') {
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
export async function hasFilterResources(version: string) {
  if (!versionPattern.test(version)) return false;
  const dir = path.join(root(), version, "filters");
  return (
    await Promise.all(
      filterFiles.map((file) =>
        fs
          .lstat(path.join(dir, file))
          .then((s) => s.isFile())
          .catch(() => false),
      ),
    )
  ).every(Boolean);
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
    for (const name of [
      "bin/winws2.exe",
      "bin/WinDivert.dll",
      "bin/WinDivert64.sys",
      "bin/cygwin1.dll",
      "lua/blobs.lua",
      "lua/zapret-lib.lua",
      "lua/zapret-antidpi.lua",
    ]) {
      const stat = await fs.stat(path.join(runtime, name));
      if (!stat.isFile() || !stat.size) throw Error();
    }
    await prepareFilterResources(filters);
    const installed = path.join(root(), version);
    if ((await installedVersions()).includes(version)) {
      // An existing 1.1.12 install may be running. Publish only its new resources.
      const target = path.join(installed, "filters");
      const existing = await fs
        .lstat(target)
        .catch((e: NodeJS.ErrnoException) => {
          if (e.code !== "ENOENT") throw e;
          return null;
        });
      if (!existing) await fs.rename(filters, target);
      else {
        if (!existing.isDirectory()) throw Error();
        for (const file of filterFiles) {
          await fs
            .link(path.join(filters, file), path.join(target, file))
            .catch((e: NodeJS.ErrnoException) => {
              if (e.code !== "EEXIST") throw e;
            });
        }
        if (!(await hasFilterResources(version))) throw Error();
      }
    } else await fs.rename(runtime, installed);
  } catch {
    throw Error(
      "Не удалось установить Zapret. Проверьте права на Program Files и совместимость архива Flowseal",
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
// Limit interception to uplinks so WinDivert does not modify packets before TUN routing.
async function uplinkFilter() {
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
  if (
    (filters.ipset !== "none" ||
      (mode !== "discord" && filters.youtubeWS !== "disabled")) &&
    !(await hasFilterResources(version))
  )
    throw Error(
      "Нужны файлы фильтров. Нажмите «Проверить обновления» для загрузки",
    );
  const cwd = path.join(root(), version, "bin");
  const child = spawn(
    path.join(cwd, "winws2.exe"),
    [...winwsArgs(mode, filters), await uplinkFilter()],
    {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let ended = false;
  const done = new Promise<void>((resolve) => {
    child.once("error", () => {
      if (!child.pid) {
        ended = true;
        resolve();
      }
    });
    child.once("exit", () => {
      ended = true;
      resolve();
    });
  });
  async function stop() {
    if (!ended && !child.kill()) throw Error("Не удалось остановить winws2");
    await done;
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () =>
        reject(
          Error(
            "WinDivert не подтвердил запуск. Проверьте права и другие запущенные экземпляры Zapret",
          ),
        );
      const timer = setTimeout(fail, 15000);
      for (const stream of [child.stdout, child.stderr]) {
        let tail = "";
        const read = (chunk: Buffer) => {
          const message = tail + chunk.toString("utf8");
          if (message.includes("windivert initialized. capture is started.")) {
            clearTimeout(timer);
            resolve();
          }
          tail = message.slice(-80);
        };
        stream.on("data", read);
      }
      void done.then(() => {
        clearTimeout(timer);
        fail();
      });
    });
    return {
      done,
      stop,
      get alive() {
        return !ended;
      },
    };
  } catch (e) {
    await stop();
    throw e;
  }
}
