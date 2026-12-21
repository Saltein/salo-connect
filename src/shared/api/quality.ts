export const modes = [
  "Off",
  "Fastest",
  "Stable",
  "Gaming",
  "Streaming",
  "Mobile",
  "Failover",
  "Custom",
] as const;
export type SmartMode = (typeof modes)[number];
export interface Weights {
  latency: number;
  connect: number;
  http: number;
  warm: number;
  jitter: number;
  failures: number;
  services: number;
  throughput: number;
}
export const folderPalette = {
  mint: "#b7dfcc",
  blue: "#bdd9ee",
  lilac: "#d7caec",
  rose: "#edc6ce",
  peach: "#efd2b9",
  sand: "#e5dcad",
} as const;
export type FolderColor = keyof typeof folderPalette;
export const maxFolders = 10;
export interface QualitySettings {
  delayMethod: "tcp" | "real";
  mode: SmartMode;
  group: string;
  groups: { name: string; color?: FolderColor; ids: string[] }[];
  favorites: string[];
  background: boolean;
  intervalMinutes: number;
  cooldownMinutes: number;
  hysteresisPercent: number;
  httpsUrl: string;
  httpUrl: string;
  services: string[];
  downloadUrl: string;
  weights: Weights;
}
export const qualityDefaults: QualitySettings = {
  delayMethod: "real",
  mode: "Off",
  group: "",
  groups: [],
  favorites: [],
  background: false,
  intervalMinutes: 15,
  cooldownMinutes: 10,
  hysteresisPercent: 15,
  httpsUrl: "https://www.gstatic.com/generate_204",
  httpUrl: "http://www.gstatic.com/generate_204",
  services: [],
  downloadUrl: "",
  weights: {
    connect: 0,
    http: 0,
    warm: 0,
    latency: 4,
    jitter: 2,
    failures: 4,
    services: 2,
    throughput: 0,
  },
};
export interface QualitySample {
  unavailable?: boolean;
  id: string;
  at: number;
  ms: number | null;
  error: string | null;
  connectMs: number | null;
  httpMs: number | null;
  warmMs: number | null;
  jitterMs: number | null;
  attempts: number;
  failed: number;
  services: { index: number; ms: number | null }[];
  mbps: number | null;
}
export type QualityHistory = Record<string, QualitySample[]>;

export function folderMembers(
  scope: string,
  q: QualitySettings,
): Set<string> | undefined {
  if (!scope) return undefined;
  return new Set(
    scope === "favorites"
      ? q.favorites
      : (q.groups.find((g) => "user:" + g.name === scope)?.ids ?? []),
  );
}
