import os from "node:os";
import type { releaseAsset } from "../engine-installer.cjs";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
export async function installLinux(
  bytes: Buffer,
  asset: ReturnType<typeof releaseAsset>,
) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "salo-engine-"));
  const archive = path.join(tmp, "archive");
  const dest = "/opt/salo-connect/" + asset.folder;
  try {
    await fs.writeFile(archive, bytes, { mode: 0o600 });
    // Verify the root-owned copy before extracting or granting capabilities.
    const script = `set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
install -d -m 755 "$4"
stage=$(mktemp -d "$4/.install-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cp -- "$1" "$stage/archive"
cd "$stage"
printf '%s  archive\\n' "$2" | sha256sum --check --status
tar --no-same-owner -xzf archive
chmod 755 "$3/sing-box"
setcap cap_net_admin,cap_net_raw+ep "$3/sing-box"
for file in "$3"/*; do
  mv -fT -- "$file" "$4/$(basename "$file")"
done`;
    try {
      await exec(
        "/usr/bin/pkexec",
        [
          "/bin/sh",
          "-c",
          script,
          "install-sing-box",
          archive,
          asset.hash,
          asset.folder,
          dest,
        ],
        { timeout: 180000 },
      );
    } catch {
      throw Error(
        "Установка не завершена. Подтвердите запрос polkit и проверьте наличие pkexec и setcap или выберите ядро вручную",
      );
    }
    return path.join(dest, "sing-box");
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

export async function installLinuxXray(
  bytes: Buffer,
  asset: { folder: string; hash: string },
) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "salo-xray-install-"));
  const archive = path.join(tmp, "archive.zip");
  try {
    await fs.writeFile(archive, bytes, { mode: 0o600, flag: "wx" });
    const script = `set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 022
root=/opt/salo-connect
install -d -m 755 "$root"
stage=$(mktemp -d "$root/.xray-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cp -- "$1" "$stage/archive.zip"
cd "$stage"
printf '%s  archive.zip\\n' "$2" | sha256sum --check --status
mkdir release
unzip -q archive.zip -d release
for file in xray geoip.dat geosite.dat LICENSE; do
  test -s "release/$file"
done
chmod 755 release/xray
setcap cap_net_admin,cap_net_raw+ep release/xray
candidate="$root/$3"
if [ -d "$candidate" ] && [ ! -L "$candidate" ] &&
  diff -qr -- release "$candidate" >/dev/null &&
  [ "$(getcap "$candidate/xray")" = "$candidate/xray cap_net_admin,cap_net_raw=ep" ]; then
  printf '%s\\n' "$candidate"
else
  if [ -e "$candidate" ] || [ -L "$candidate" ]; then
    candidate="$candidate-\${stage##*-}"
  fi
  mv -T -- release "$candidate"
  printf '%s\\n' "$candidate"
fi`;
    const { stdout } = await exec(
      "/usr/bin/pkexec",
      [
        "/bin/sh",
        "-c",
        script,
        "install-xray",
        archive,
        asset.hash,
        asset.folder,
      ],
      { timeout: 180000 },
    );
    const dest = stdout.trim();
    const prefix = "/opt/salo-connect/" + asset.folder;
    if (
      dest !== prefix &&
      !(
        dest.startsWith(prefix + "-") &&
        /^[a-zA-Z0-9]{8}$/.test(dest.slice(prefix.length + 1))
      )
    )
      throw Error("Неизвестный каталог установки");
    return path.join(dest, "xray");
  } catch {
    throw Error(
      "Установка Xray не завершена. Подтвердите запрос polkit и проверьте наличие unzip и setcap или выберите файл вручную",
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

export async function listLinuxProcesses() {
  const pids = (await fs.readdir("/proc")).filter((pid) => /^\d+$/.test(pid));
  const paths = new Set<string>();
  for (let i = 0; i < pids.length; i += 32) {
    const group = await Promise.all(
      pids
        .slice(i, i + 32)
        .map((pid) => fs.readlink("/proc/" + pid + "/exe").catch(() => "")),
    );
    for (const file of group)
      if (file.startsWith("/") && !file.endsWith(" (deleted)")) paths.add(file);
  }
  return [...paths].sort();
}

// Read desktop metadata only. Never invoke a launcher or its Exec command.
export async function listLinuxApplications() {
  const roots = [
    process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local/share"),
    ...(process.env.XDG_DATA_DIRS ?? "/usr/local/share:/usr/share").split(":"),
  ];
  const found = new Set<string>();
  for (const root of new Set(roots.filter((p) => path.isAbsolute(p)))) {
    const dir = path.join(root, "applications");
    for (const entry of await fs
      .readdir(dir, { withFileTypes: true })
      .catch(() => [])) {
      if (!entry.isFile() || !entry.name.endsWith(".desktop")) continue;
      const file = path.join(dir, entry.name);
      const stat = await fs.stat(file).catch(() => null);
      if (!stat || stat.size > 131072) continue;
      const text = await fs.readFile(file, "utf8").catch(() => "");
      const section =
        text.split(/^\[Desktop Entry\]\s*$/m)[1]?.split(/^\[/m)[0] ?? "";
      const token = /^Exec=(?:"([^"]+)"|([^\s]+))/m.exec(section);
      const cmd = token?.[1] ?? token?.[2];
      if (
        !cmd ||
        ["env", "sh", "bash", "flatpak", "snap"].includes(path.basename(cmd))
      )
        continue;
      const dirs = (process.env.PATH ?? "/usr/bin:/bin")
        .split(":")
        .filter((p) => path.isAbsolute(p));
      const candidates = path.isAbsolute(cmd)
        ? [cmd]
        : dirs.map((d) => path.join(d, cmd));
      for (const candidate of candidates) {
        if ((await fs.stat(candidate).catch(() => null))?.isFile()) {
          const resolved = await fs.realpath(candidate).catch(() => null);
          if (resolved) found.add(resolved);
          break;
        }
      }
    }
  }
  return [...found].sort();
}
