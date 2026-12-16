import { spawn } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { createInterface } from "node:readline";
import { NetworkError } from "../errors";

const script = `set -eu
echo authorized
IFS= read -r command && [ "$command" = install ] || exit 0
/usr/sbin/nft -f - <<RULES
create table inet $1
add chain inet $1 output { type filter hook output priority security; policy drop; }
add rule inet $1 output oifname "lo" accept
add rule inet $1 output oifname "$2*" accept
add rule inet $1 output meta mark $3 accept
add rule inet $1 output ip6 hoplimit 255 icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert } icmpv6 code 0 accept
RULES
echo ready
while IFS= read -r command && [ "$command" = release ]; do
  if /usr/sbin/nft delete table inet "$1"; then
    echo released
    exit 0
  fi
  echo retained
done`;

export class LinuxReconnect {
  private suffix = randomBytes(4).toString("hex");
  private table = "salo_reconnect_" + this.suffix;
  private prefix = "salo" + this.suffix;
  private mark = randomInt(0x10000, 0x7fffffff);
  private generation = 0;

  nextTun() {
    this.generation = (this.generation + 1) % 36 ** 3;
    return {
      interfaceName: this.prefix + this.generation.toString(36),
      mark: this.mark,
    };
  }

  async protect(signal: AbortSignal): Promise<() => Promise<void>> {
    signal.throwIfAborted();
    const args = [
      "-c",
      script,
      "salo-reconnect",
      this.table,
      this.prefix,
      String(this.mark),
    ];
    const root = process.getuid?.() === 0;
    const child = spawn(
      root ? "/bin/sh" : "/usr/bin/pkexec",
      root ? args : ["/bin/sh", ...args],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
    const output = createInterface({ input: child.stdout });
    const replies = output[Symbol.asyncIterator]();
    child.stdin.on("error", () => {});
    const finished = new Promise<void>((resolve) => {
      child.once("error", () => {});
      child.once("close", () => {
        output.close();
        resolve();
      });
    });
    // The helper keeps its lease across the stop/start gap. An EOF after an
    // unexpected Main exit leaves the table installed (fail closed).
    const cancelAuthorization = () => {
      child.stdin.end();
      child.kill();
      output.close();
    };
    signal.addEventListener("abort", cancelAuthorization, { once: true });
    try {
      let authorized = await replies.next();
      while (!authorized.done && authorized.value !== "authorized")
        authorized = await replies.next();
      signal.throwIfAborted();
      if (authorized.value !== "authorized")
        throw new NetworkError(
          "config",
          "Защита переподключения недоступна. Проверьте polkit и nftables",
        );
    } finally {
      signal.removeEventListener("abort", cancelAuthorization);
    }
    // Once install has been sent, even a cancelled caller must receive the
    // lease. The queued stop owns teardown after the atomic nft transaction.
    child.stdin.write("install\n");
    if ((await replies.next()).value !== "ready") {
      child.stdin.end();
      await finished;
      throw new NetworkError("config", "Не удалось установить защиту nftables");
    }
    return async () => {
      child.stdin.write("release\n");
      if ((await replies.next()).value !== "released")
        throw new NetworkError(
          "rollback",
          "Не удалось снять защиту nftables. Таблица " + this.table,
        );
      child.stdin.end();
      await finished;
    };
  }
}
