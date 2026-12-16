import type { Snapshot } from "../src/shared/api/contracts";

// Provider-reported quota, not live interface counters.
export function subscriptionTraffic(headers: Headers): Snapshot["info"] {
  const info: Record<string, number> = {};
  for (const item of (headers.get("subscription-userinfo") || "").split(";")) {
    const [key, value] = item.trim().split("=");
    if (
      ["upload", "download", "total", "expire"].includes(key) &&
      /^\d+$/.test(value || "")
    )
      info[key] = Number(value);
  }
  return info;
}
