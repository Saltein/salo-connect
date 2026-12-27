import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { createInterface } from "node:readline";
import { NetworkError } from "../errors";
import {
  allowedInterface,
  type RustSettings,
} from "../../src/shared/api/zapret";

// nftables rejects overlapping intervals (e.g. game ports and Discord voice).
function portSet(filter: string) {
  const ranges = filter
    .split(",")
    .map((value) => {
      if (!/^[1-9]\d{0,4}(?:-[1-9]\d{0,4})?$/.test(value))
        throw Error("Неверные порты Zapret");
      const [start, end = start] = value.split("-").map(Number);
      if (start > end || end > 65535) throw Error("Неверные порты Zapret");
      return { start, end };
    })
    .sort((a, b) => a.start - b.start);
  const merged: typeof ranges = [];
  for (const range of ranges) {
    const prev = merged.at(-1);
    if (prev && range.start <= prev.end + 1)
      prev.end = Math.max(prev.end, range.end);
    else merged.push(range);
  }
  return merged
    .map(({ start, end }) =>
      start === end ? String(start) : start + "-" + end,
    )
    .join(",");
}

export function linuxZapretPlan(
  args: string[],
  queue: number,
  interfaceName = "any",
  backend: RustSettings["backend"] = "nftables",
) {
  if (!allowedInterface(interfaceName))
    throw Error("Неверный интерфейс Zapret");
  if (!Number.isInteger(queue) || queue < 1024 || queue > 65535)
    throw Error("Неверный номер очереди Zapret");
  const [tcp, udp, ...profiles] = args;
  if (!tcp?.startsWith("--wf-tcp-out=") || !udp?.startsWith("--wf-udp-out="))
    throw Error("Нет фильтров захвата Zapret");
  const mark = "0x40000000";
  const table = "salo_zapret_" + queue;
  const capture = "queue num " + queue + " bypass";
  const legacy: string[] = [];
  for (const [suffix, flag] of [
    ["out", "-o"],
    ["in", "-i"],
  ]) {
    const chain = table + "_" + suffix;
    legacy.push("-N " + chain);
    for (const skip of ["lo", "tun+", "salo+"])
      legacy.push(`-A ${chain} ${flag} ${skip} -j RETURN`);
    if (interfaceName !== "any")
      legacy.push(`-A ${chain} ! ${flag} ${interfaceName} -j RETURN`);
    legacy.push(`-A ${chain} -m mark --mark ${mark}/${mark} -j RETURN`);
  }
  const rules = [
    `create table inet ${table}`,
    `add chain inet ${table} post { type filter hook postrouting priority srcnat + 1; }`,
    `add chain inet ${table} pre { type filter hook prerouting priority filter; }`,
    `add chain inet ${table} rawout { type filter hook output priority -401; }`,
    `add rule inet ${table} rawout meta mark & ${mark} != 0 notrack`,
    `add rule inet ${table} post meta mark & ${mark} != 0 return`,
    `add rule inet ${table} post iif != 0 return`,
    ...["post oifname", "pre iifname"].flatMap((direction) =>
      ["lo", "salo*", "tun*"].map(
        (iface) => `add rule inet ${table} ${direction} "${iface}" return`,
      ),
    ),
  ];
  if (interfaceName !== "any") {
    rules.push(
      `add rule inet ${table} post oifname != "${interfaceName}" return`,
      `add rule inet ${table} pre iifname != "${interfaceName}" return`,
    );
  }
  for (const [proto, filter] of [
    ["tcp", tcp],
    ["udp", udp],
  ]) {
    const ports = portSet(filter.slice(filter.indexOf("=") + 1));
    for (const range of ports.split(",")) {
      for (const [chain, port, dir] of [
        ["out", "dport", "original"],
        ["in", "sport", "reply"],
      ]) {
        legacy.push(
          `-A ${table}_${chain} -p ${proto} --${port} ${range.replace("-", ":")} -m connbytes --connbytes 1:15 --connbytes-dir ${dir} --connbytes-mode packets -j NFQUEUE --queue-num ${queue} --queue-bypass`,
        );
      }
    }
    rules.push(
      `add rule inet ${table} post ${proto} dport { ${ports} } ct original packets 1-15 ${capture}`,
      `add rule inet ${table} pre ${proto} sport { ${ports} } ct reply packets 1-15 ${capture}`,
    );
  }
  legacy.push("-A OUTPUT -j " + table + "_out", "-A INPUT -j " + table + "_in");
  return {
    table,
    backend,
    rules: (backend === "iptables" ? legacy : rules).join("\n"),
    args: [
      "--qnum=" + queue,
      "--fwmark=" + mark,
      ...profiles.filter((arg) => !arg.startsWith("--wf-")),
    ],
  };
}

// A single authorized helper owns the table and child. Closing stdin also
// releases them if Electron exits unexpectedly. Only literal protocol replies
// reach Main, never daemon output or a shell command from the renderer.
export const linuxZapretRunner = `set -eu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
umask 077
cd "$1"
table=$2
rules=$3
backend=$4
shift 4
undo=()
marker=$(mktemp)
installed=0
pid=
cleanup() {
  trap - EXIT INT TERM HUP
  if [ "$installed" = 1 ]; then nft delete table inet "$table" || echo cleanup-failed; fi
  for ((i=\${#undo[@]}-1;i>=0;i--)); do
    read -ra cmd <<<"\${undo[i]}"
    "\${cmd[@]}" || echo cleanup-failed
  done
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  rm -f -- "$marker"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
../../bin2/nfqws2 --dry-run "$@" </dev/null >/dev/null 2>&1
if [ "$backend" = nftables ]; then nft -c -f - <<<"$rules"; fi
../../bin2/nfqws2 "$@" </dev/null > >(grep -m1 -Fx "setting copy_packet mode" >"$marker"; cat >/dev/null) 2>&1 &
pid=$!
for ((i=0;i<100;i++)); do
  kill -0 "$pid" || exit 1
  if [ -s "$marker" ]; then break; fi
  sleep .05
done
[ -s "$marker" ]
sleep .1
kill -0 "$pid"
if [ "$backend" = nftables ]; then
  nft -f - <<<"$rules"
  installed=1
else
  for tool in iptables ip6tables; do
    while read -r op rest; do
      read -ra params <<<"$rest"
      "$tool" -w 3 -t mangle "$op" "\${params[@]}"
      if [ "$op" = -N ]; then reverse=-X; else reverse=-D; fi
      undo+=("$tool -w 3 -t mangle $reverse $rest")
    done <<<"$rules"
  done
fi
echo ready
while kill -0 "$pid" 2>/dev/null; do
  if IFS= read -r -t 0.25 command; then exit 0; else result=$?; fi
  if [ "$result" -le 128 ]; then exit 0; fi
done
exit 1`;

export function startLinuxZapret(
  cwd: string,
  args: string[],
  interfaceName: string,
  backend: RustSettings["backend"],
) {
  const plan = linuxZapretPlan(
    args,
    randomInt(20000, 65000),
    interfaceName,
    backend,
  );
  const child = spawn(
    "/usr/bin/pkexec",
    [
      "/bin/bash",
      "-c",
      linuxZapretRunner,
      "salo-zapret",
      cwd,
      plan.table,
      plan.rules,
      plan.backend,
      ...plan.args,
    ],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  return monitorLinuxZapret(child);
}

export async function monitorLinuxZapret(child: ReturnType<typeof spawn>) {
  const failure =
    "Не удалось запустить Zapret. Проверьте polkit, выбранный фаервол и поддержку NFQUEUE";
  let alive = false;
  let cleanupFailed = false;
  const output = createInterface({ input: child.stdout! });
  child.stdin!.on("error", () => {});
  child.once("error", () => {});
  const done = new Promise<void>((resolve) => {
    child.once("close", () => {
      alive = false;
      output.close();
      resolve();
    });
  });
  const ready = new Promise<void>((resolve, reject) => {
    output.on("line", (line) => {
      if (line === "cleanup-failed") cleanupFailed = true;
      if (line === "ready") {
        alive = true;
        resolve();
      }
    });
    void done.then(() => {
      if (child.exitCode === 126 || child.exitCode === 127)
        reject(
          new NetworkError(
            "cancelled",
            "Запуск Zapret не подтверждён в polkit",
          ),
        );
      else reject(Error(failure));
    });
  });
  await ready;
  return {
    done,
    get alive() {
      return alive;
    },
    get exitDetail() {
      return cleanupFailed
        ? "Не удалось удалить правила Zapret"
        : "Процесс nfqws2 завершился";
    },
    async stop() {
      child.stdin!.end();
      await done;
      if (cleanupFailed) throw Error(this.exitDetail);
    },
  };
}
