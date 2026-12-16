import { createHash } from "node:crypto";
import { isIP } from "node:net";
import type { StoredProfile } from "./types";

function invalid(field: string): never {
  throw Error("Некорректное поле AmneziaWG: " + field);
}
function integer(value: string, field: string, max: number) {
  if (!/^\d+$/.test(value) || Number(value) > max) invalid(field);
  return Number(value);
}
function key(value: string | undefined, field: string) {
  if (!value || !/^[A-Za-z0-9+/]{43}=$/.test(value)) invalid(field);
  return value;
}
function networks(value: string | undefined, field: string) {
  if (!value) invalid(field);
  return value.split(",").map((entry) => {
    const [ip, bits, extra] = entry.trim().split("/");
    const family = isIP(ip);
    if (!family || extra !== undefined) invalid(field);
    const max = family === 4 ? 32 : 128;
    return ip + "/" + (bits === undefined ? max : integer(bits, field, max));
  });
}
export function parseAwg(text: string, name: string): StoredProfile {
  if (text.length > 131072) throw Error("Файл AmneziaWG слишком большой");
  const iface = new Map<string, string>(),
    peer = new Map<string, string>();
  const seen = new Set<string>();
  let section: Map<string, string> | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split("#", 1)[0].trim();
    if (!line) continue;
    if (line === "[Interface]" || line === "[Peer]") {
      if (seen.has(line))
        throw Error("Поддерживается один интерфейс и один Peer");
      seen.add(line);
      section = line === "[Peer]" ? peer : iface;
      continue;
    }
    const match = /^(\w+)\s*=\s*(.*)$/.exec(line);
    if (!section || !match)
      throw Error("Ожидается конфигурация AmneziaWG .conf");
    const [, field, value] = match;
    const allowed =
      section === iface
        ? /^(Address|PrivateKey|DNS|MTU|ListenPort|Jc|Jmin|Jmax|S[1-4]|H[1-4]|I[1-5])$/
        : /^(PublicKey|PresharedKey|AllowedIPs|Endpoint|PersistentKeepalive)$/;
    if (!allowed.test(field) || section.has(field)) invalid(field);
    section.set(field, value.trim());
  }
  const endpoint = /^(?:\[([a-fA-F0-9:]+)\]|([a-zA-Z0-9.-]+)):(\d+)$/.exec(
    peer.get("Endpoint") ?? "",
  );
  if (!endpoint) invalid("Endpoint");
  const server = endpoint[1] || endpoint[2],
    port = integer(endpoint[3], "Endpoint", 65535);
  if (!port || (endpoint[1] && isIP(server) !== 6)) invalid("Endpoint");
  const allowed = networks(peer.get("AllowedIPs"), "AllowedIPs");
  const publicKey = key(peer.get("PublicKey"), "PublicKey");
  const outbound: StoredProfile["outbound"] = {
    type: "wireguard",
    system: false,
    address: networks(iface.get("Address"), "Address"),
    private_key: key(iface.get("PrivateKey"), "PrivateKey"),
    peers: [
      {
        address: server,
        port,
        public_key: publicKey,
        allowed_ips: allowed,
        pre_shared_key: peer.has("PresharedKey")
          ? key(peer.get("PresharedKey"), "PresharedKey")
          : undefined,
        persistent_keepalive_interval: peer.has("PersistentKeepalive")
          ? integer(
              peer.get("PersistentKeepalive")!,
              "PersistentKeepalive",
              65535,
            )
          : undefined,
      },
    ],
  };
  for (const [field, value] of iface) {
    if (/^(Jc|Jmin|Jmax|S[1-4]|MTU|ListenPort)$/.test(field))
      outbound[field === "ListenPort" ? "listen_port" : field.toLowerCase()] =
        integer(value, field, 65535);
    if (/^H[1-4]$/.test(field)) {
      const range = value.split("-").map((n) => integer(n, field, 4294967295));
      if (range.length > 2 || range[0] > range[1]) invalid(field);
      outbound[field.toLowerCase()] = range.length === 1 ? range[0] : value;
    }
    if (/^I[1-5]$/.test(field) && value) outbound[field.toLowerCase()] = value;
  }
  const dns = iface
    .get("DNS")
    ?.split(",")
    .map((n) => n.trim());
  if (dns?.some((ip) => !isIP(ip))) invalid("DNS");
  const id =
    "awg-" +
    createHash("sha256")
      .update(outbound.private_key as string)
      .update(publicKey)
      .update(server)
      .update(String(port))
      .digest("hex")
      .slice(0, 24);
  return {
    id,
    name,
    type: "AmneziaWG",
    server,
    port,
    outbound,
    awg: { dns, allowed },
  };
}
