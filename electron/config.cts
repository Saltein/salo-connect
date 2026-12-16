import type { ConfigOptions } from "./types";
import { isIP } from "node:net";
function buildConfig({
  profiles,
  selectedId,
  mode = "all",
  apps = [],
  controller,
  secret,
  tun = true,
  corePath,
  platform = process.platform,
}: ConfigOptions & {
  controller: string;
  secret: string;
  tun?: boolean;
  corePath?: string;
  platform?: string;
}) {
  const chosen = profiles.find((p) => p.id === selectedId);
  if (!chosen) throw Error("Выберите сервер");
  if (tun && mode !== "all" && !apps.length)
    throw Error("Добавьте хотя бы одно приложение");
  const nodes = (tun ? [chosen] : profiles).map((p) => ({
    ...p.outbound,
    tag: `node-${p.id}`,
    domain_resolver: isIP(p.server) ? undefined : "bootstrap",
  }));
  const target = `node-${chosen.id}`;
  const rules: {
    action: string;
    protocol?: string;
    process_path?: string[];
    process_name?: string[];
    outbound?: string;
    ip_is_private?: boolean;
  }[] = [];
  if (tun) {
    rules.push({ action: "sniff" }, { protocol: "dns", action: "hijack-dns" });
    if (corePath)
      rules.push({
        process_path: [corePath],
        action: "route",
        outbound: "direct",
      });
    rules.push({ ip_is_private: true, action: "route", outbound: "direct" });
    if (mode !== "all") {
      const paths = apps.filter((a) => a.kind === "path").map((a) => a.value),
        names = apps.filter((a) => a.kind === "name").map((a) => a.value);
      for (const [field, values] of [
        ["process_path", paths],
        ["process_name", names],
      ] as const)
        if (values.length)
          rules.push({
            [field]: values,
            action: "route",
            outbound: mode === "include" ? target : "direct",
          });
    }
  }
  const final = tun && mode === "include" ? "direct" : target;
  // Shared OS DNS requests cannot reliably be attributed to their original app.
  const dnsRemote = mode === "include" && tun ? "direct" : target;
  return {
    log: { level: "warn", timestamp: true },
    dns: {
      servers: [
        { type: "udp", tag: "bootstrap", server: "1.1.1.1" },
        {
          type: "https",
          tag: "remote",
          server: "1.1.1.1",
          tls: { enabled: true, server_name: "cloudflare-dns.com" },
          detour: dnsRemote === "direct" ? undefined : dnsRemote,
        },
      ],
      final: "remote",
      strategy: "prefer_ipv4",
    },
    inbounds: tun
      ? [
          {
            type: "tun",
            tag: "tun-in",
            address: ["172.28.99.1/30", "fdfe:dcba:9876::1/126"],
            mtu: 1400,
            auto_route: true,
            strict_route: true,
            stack: "system",
            ...(platform === "linux" ? { auto_redirect: false } : {}),
          },
        ]
      : [],
    outbounds: [...nodes, { type: "direct", tag: "direct" }],
    route: {
      auto_detect_interface: true,
      default_domain_resolver: "bootstrap",
      rules,
      final,
    },
    experimental: { clash_api: { external_controller: controller, secret } },
  };
}
export { buildConfig };
