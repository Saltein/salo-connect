import { systemPowerShell } from "./windows.cjs";
import { readFile, readlink } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { counter, type LiveConnection } from "../monitor-sources.cjs";
import type { Traffic } from "../../src/shared/api/monitor";
const exec = promisify(execFile);
const netstat = () =>
  path.win32.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "netstat.exe",
  );

export function interfaceCounters(text: string) {
  const values = new Map<string, Traffic>();
  for (const line of text.split("\n")) {
    const m = /^\s*([^:]+):\s*(\d[\d\s]*)$/.exec(line);
    if (!m || m[1].trim() === "lo") continue;
    const cols = m[2].trim().split(/\s+/);
    if (cols.length === 16)
      values.set(m[1].trim(), {
        download: counter(cols[0]),
        upload: counter(cols[8]),
      });
  }
  return values;
}
export async function systemCounters(signal: AbortSignal) {
  if (process.platform === "linux")
    return interfaceCounters(
      await readFile("/proc/net/dev", { encoding: "utf8", signal }),
    );
  const counts = new Map<string, Traffic>();
  if (process.platform === "win32") {
    const { stdout } = await exec(netstat(), ["-e"], {
      signal,
      windowsHide: true,
      timeout: 3000,
    });
    // The first numeric row is received and sent bytes, including localized output.
    const m = /^\s*\S[^\d\r\n]*?\s+(\d+)\s+(\d+)\s*$/m.exec(stdout);
    if (m)
      counts.set("system", { download: counter(m[1]), upload: counter(m[2]) });
  }
  return counts;
}
function endpoint(value: string) {
  return value
    .replace(/^\[(.+)\]:(\d+)$/, "$1:$2")
    .replace(/%[^:]+(?=:\d+$)/, "");
}
export function attachOwners(
  rows: LiveConnection[],
  output: string,
  windows: boolean,
) {
  const owners = new Map<string, { pid: number; name: string } | null>();
  for (const line of output.trim().split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    const proto = fields[0]?.toLowerCase();
    if (proto !== "tcp" && proto !== "udp") continue;
    const pidMatch = windows ? null : /\("([^"]+)",pid=(\d+)/.exec(line);
    const pid = counter(windows ? fields.at(-1) : pidMatch?.[2]);
    if (!pid || (!windows && line.indexOf("pid=") !== line.lastIndexOf("pid=")))
      continue;
    const local = fields[windows ? 1 : 4],
      peer = fields[windows ? 2 : 5];
    if (!local || !peer) continue;
    const key = [proto, endpoint(local), endpoint(peer)].join("|");
    if (owners.has(key) && owners.get(key)?.pid !== pid) owners.set(key, null);
    else owners.set(key, { pid, name: pidMatch?.[1] ?? "" });
  }
  for (const row of rows) {
    const owner = owners.get(
      [
        row.protocol,
        row.source + ":" + row.sourcePort,
        row.ip + ":" + row.port,
      ].join("|"),
    );
    if (owner) {
      row.pid = owner.pid;
      row.process ||= owner.name;
    }
  }
}
export async function socketOwners(signal: AbortSignal) {
  const windows = process.platform === "win32";
  const { stdout } = await exec(
    windows ? netstat() : "/usr/bin/ss",
    windows ? ["-ano"] : ["-Hntup"],
    {
      windowsHide: true,
      signal,
      timeout: 2500,
      maxBuffer: 8_000_000,
    },
  );
  return stdout;
}

export async function resolveOwnerPaths(
  rows: LiveConnection[],
  signal: AbortSignal,
) {
  const ids = new Set<number>();
  for (const r of rows) {
    if (r.pid && !r.path) ids.add(r.pid);
    if (ids.size === 128) break;
  }
  if (!ids.size) return;
  const paths = new Map<number, string>();
  if (process.platform === "win32") {
    // IDs come from the numeric PID column of netstat. No connection text enters the command.
    const script =
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process -Id " +
      [...ids].join(",") +
      " -ErrorAction SilentlyContinue | Select-Object Id,Path | ConvertTo-Json -Compress";
    const { stdout } = await exec(
      systemPowerShell(),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { signal, windowsHide: true, timeout: 2500, maxBuffer: 500000 },
    );
    const parsed: unknown = JSON.parse(stdout);
    for (const item of Array.isArray(parsed) ? parsed : [parsed])
      if (item && ids.has(item.Id) && typeof item.Path === "string")
        paths.set(item.Id, item.Path);
  } else {
    await Promise.all(
      [...ids].map(async (id) => {
        signal.throwIfAborted();
        const p = await readlink("/proc/" + id + "/exe").catch(() => "");
        if (p) paths.set(id, p);
      }),
    );
  }
  for (const row of rows) {
    const p = row.pid && paths.get(row.pid);
    if (p && !row.path) {
      row.path = p;
      row.process = path.basename(p);
    }
  }
}
