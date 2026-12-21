import { Socket, type LookupFunction } from "node:net";
import { once } from "node:events";
import type { StoredProfile } from "./types";
import { nativePolicy } from "./xray-native.cjs";
import { emptySample } from "./quality-probe.cjs";

function hasTcpEndpoint(profile: StoredProfile) {
  if (profile.groupNodes || profile.awg || !profile.port || !profile.server)
    return false;
  if (
    ![
      "vmess",
      "vless",
      "trojan",
      "shadowsocks",
      "socks",
      "http",
      "anytls",
    ].includes(profile.type)
  )
    return false;
  if (profile.nativeXray) {
    const policy = nativePolicy(profile.nativeXray);
    const [exit] = policy.parsed;
    if (policy.hasPolicy || policy.parsed.length !== 1 || !exit.server)
      return false;
    const peers = exit.settings.servers ?? exit.settings.vnext;
    if (Array.isArray(peers) && peers.length !== 1) return false;
    const transport = exit.streamSettings;
    const tls = transport?.tlsSettings as { alpn?: string[] } | undefined;
    return (
      transport?.network !== "hysteria" &&
      !(transport?.network === "xhttp" && tls?.alpn?.includes("h3"))
    );
  }
  return (
    profile.outbound.transport?.type !== "quic" &&
    profile.outbound.network !== "udp"
  );
}

export async function tcpPing(
  profile: StoredProfile,
  cancel: AbortSignal,
  timeoutMs = 8000,
  lookup?: LookupFunction,
) {
  cancel.throwIfAborted();
  const sample = emptySample(profile.id, null);
  if (!hasTcpEndpoint(profile)) {
    sample.unavailable = true;
    sample.error =
      "TCP ping неприменим к этому профилю. Используйте Real delay.";
    return sample;
  }
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(timeoutMs)]);
  const socket = new Socket();
  sample.attempts = 1;
  // Node emits the first attempt after system DNS, including for IP literals.
  // Keep subsequent IPv4/IPv6 fallback attempts inside the measurement.
  let start: number | undefined;
  socket.once("connectionAttempt", () => {
    start = performance.now();
  });
  try {
    const connected = once(socket, "connect", { signal });
    socket.connect({
      host: profile.server.replace(/^\[|\]$/g, ""),
      port: profile.port,
      autoSelectFamily: true,
      lookup,
    });
    await connected;
    if (start === undefined) throw Error("Нет времени начала соединения");
    sample.ms = Math.round(performance.now() - start);
  } catch {
    cancel.throwIfAborted();
    sample.failed = 1;
    sample.error = signal.aborted
      ? "Таймаут TCP ping"
      : "Не удалось установить TCP-соединение";
  } finally {
    socket.destroy();
  }
  sample.at = Date.now();
  return sample;
}
