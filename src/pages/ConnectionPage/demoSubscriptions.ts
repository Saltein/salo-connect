import type { Snapshot } from "@/shared/api/contracts";

// Set to false to hide the development preview.
export const showDemoButton = import.meta.env.MODE === "desktop-dev";

export function withDemoSubscriptions(data: Snapshot, ids: string[]): Snapshot {
  if (!ids.length) return data;
  return {
    ...data,
    subscriptions: [
      ...data.subscriptions,
      ...ids.map((id, i) => ({
        id,
        url: `https://demo-${i + 1}.example.invalid`,
        info: {},
        warnings: [],
        lastUpdate: null,
      })),
    ],
    profiles: [
      ...data.profiles,
      ...ids.flatMap((sourceId) =>
        ["Хельсинки", "Варшава", "Амстердам"].map((city, i) => ({
          id: sourceId + ":" + i,
          sourceId,
          name: city,
          type: ["vless", "trojan", "vmess"][i],
          server: `192.0.2.${i + 1}`,
          port: 443,
        })),
      ),
    ],
  };
}
