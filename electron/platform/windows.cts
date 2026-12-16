import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);

export function systemPowerShell() {
  const root = process.env.SystemRoot;
  if (!root) throw Error("Не найден системный каталог Windows");
  return path.join(
    root,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
}

const utf8Console = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8";
export async function installWindows(bytes: Buffer, folder: string) {
  const { ProgramFiles, SystemRoot } = process.env;
  if (!ProgramFiles || !SystemRoot)
    throw Error("Не найдены системные папки Windows");
  const root = path.join(ProgramFiles, "salo.connect", "engines");
  await fs.mkdir(root, { recursive: true });
  const stage = await fs.mkdtemp(path.join(root, ".install-"));
  const archive = path.join(stage, "archive.zip");
  try {
    await fs.writeFile(archive, bytes);
    await exec(
      path.join(SystemRoot, "System32", "tar.exe"),
      ["-xf", archive, "-C", stage],
      { windowsHide: true },
    );
    const target = path.join(root, folder);
    const binary = path.join(target, "sing-box.exe");
    try {
      await fs.rename(path.join(stage, folder), target);
    } catch (error) {
      // A previous installation of the same pinned release can be reused.
      if (!(await fs.stat(binary).catch(() => null))?.isFile()) throw error;
    }
    return binary;
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

export async function installWindowsXray(bytes: Buffer, folder: string) {
  const { ProgramFiles, SystemRoot } = process.env;
  if (!ProgramFiles || !SystemRoot)
    throw Error("Не найдены системные папки Windows");
  const root = path.join(ProgramFiles, "salo.connect", "engines");
  await fs.mkdir(root, { recursive: true });
  const stage = await fs.mkdtemp(path.join(root, ".xray-"));
  try {
    const archive = path.join(stage, "archive.zip");
    const release = path.join(stage, "release");
    await fs.writeFile(archive, bytes, { flag: "wx" });
    await fs.mkdir(release);
    await exec(
      path.join(SystemRoot, "System32", "tar.exe"),
      ["-xf", archive, "-C", release],
      { windowsHide: true, timeout: 60000 },
    );
    const entries = await fs.readdir(release, { withFileTypes: true });
    const names = entries.filter((e) => e.isFile()).map((e) => e.name);
    if (
      ![
        "xray.exe",
        "wintun.dll",
        "geoip.dat",
        "geosite.dat",
        "LICENSE",
        "LICENSE-Wintun",
      ].every((name) => names.includes(name))
    )
      throw Error("Архив Xray неполон");
    let target = path.join(root, folder);
    const current = await fs.lstat(target).catch(() => null);
    if (current) {
      if (
        current.isDirectory() &&
        !current.isSymbolicLink() &&
        entries.every((e) => e.isFile())
      ) {
        let matches = true;
        for (const name of names) {
          const installed = path.join(target, name);
          if (
            !(await fs.lstat(installed).catch(() => null))?.isFile() ||
            !(await fs.readFile(installed)).equals(
              await fs.readFile(path.join(release, name)),
            )
          ) {
            matches = false;
            break;
          }
        }
        if (matches) return path.join(target, "xray.exe");
      }
      target += "-" + path.basename(stage).slice(".xray-".length);
    }
    await fs.rename(release, target);
    return path.join(target, "xray.exe");
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

export async function listWindowsProcesses() {
  const { stdout } = await exec(
    systemPowerShell(),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      utf8Console +
        "; Get-Process | ForEach-Object { if ($_.Path) { $_.Path } }",
    ],
    { windowsHide: true, timeout: 10000, maxBuffer: 2 * 1024 * 1024 },
  );
  return [
    ...new Set(
      stdout
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter((x) => /^[a-z]:\\/i.test(x)),
    ),
  ].sort();
}

export async function listWindowsApplications() {
  const script = [
    utf8Console,
    "$w = New-Object -ComObject WScript.Shell",
    "$dirs = @([Environment]::GetFolderPath('Programs'),[Environment]::GetFolderPath('CommonPrograms'))",
    "Get-ChildItem -LiteralPath $dirs -Filter '*.lnk' -File -Recurse -ErrorAction SilentlyContinue | ForEach-Object { $p=$w.CreateShortcut($_.FullName).TargetPath; if ($p -like '*.exe') { $p } }",
  ].join("; ");
  const { stdout } = await exec(
    systemPowerShell(),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: 15000, maxBuffer: 2 * 1024 * 1024 },
  );
  return [
    ...new Set(
      stdout
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter((x) => path.win32.isAbsolute(x)),
    ),
  ].sort();
}
