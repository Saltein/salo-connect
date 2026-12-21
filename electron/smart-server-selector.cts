import {
  modes,
  qualityDefaults,
  folderPalette,
  maxFolders,
  type QualitySettings,
  type QualitySample,
  type QualityHistory,
  type Weights,
} from "../src/shared/api/quality";

function invalid(): never {
  throw Error("Некорректные настройки проверки серверов");
}
function integer(v: unknown, min: number, max: number) {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max
    ? v
    : invalid();
}
export function resource(value: unknown, protocol?: string) {
  if (typeof value !== "string" || value.length > 2048) return invalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return invalid();
  }
  if (
    !(protocol
      ? url.protocol === protocol
      : ["https:", "http:"].includes(url.protocol)) ||
    url.username ||
    url.password ||
    url.hash
  )
    return invalid();
  return url.href;
}
export function readQuality(
  q: QualitySettings,
  catalog: Set<string>,
  existingGroups: string[] = [],
): QualitySettings {
  const ids = (v: unknown) => {
    if (
      !Array.isArray(v) ||
      v.length > catalog.size ||
      v.some((id) => !catalog.has(id))
    )
      return invalid();
    return [...new Set<string>(v)];
  };
  if (
    !q ||
    (q.delayMethod !== undefined && !["tcp", "real"].includes(q.delayMethod)) ||
    !modes.includes(q.mode) ||
    typeof q.background !== "boolean" ||
    !Array.isArray(q.groups) ||
    (q.groups.length > maxFolders &&
      (q.groups.length > 100 ||
        q.groups.some((g) => !existingGroups.includes(g?.name)))) ||
    !Array.isArray(q.services) ||
    q.services.length > 6
  )
    return invalid();
  const names = new Set<string>();
  const groups = q.groups.map((g) => {
    if (
      !g ||
      typeof g.name !== "string" ||
      !g.name.trim() ||
      g.name.length > 80 ||
      (g.color !== undefined && !Object.hasOwn(folderPalette, g.color)) ||
      names.has(g.name)
    )
      return invalid();
    names.add(g.name);
    return {
      name: g.name,
      ...(g.color ? { color: g.color } : {}),
      ids: ids(g.ids),
    };
  });
  if (q.group !== "" && !names.has(q.group)) return invalid();
  const weights = { ...qualityDefaults.weights };
  for (const key of Object.keys(weights) as (keyof Weights)[])
    weights[key] = integer(q.weights?.[key], 0, 100);
  if (!Object.values(weights).some(Boolean)) return invalid();
  return {
    delayMethod: q.delayMethod ?? qualityDefaults.delayMethod,
    mode: q.mode,
    background: q.background,
    groups,
    group: q.group,
    favorites: ids(q.favorites),
    intervalMinutes: integer(q.intervalMinutes, 5, 1440),
    cooldownMinutes: integer(q.cooldownMinutes, 1, 1440),
    hysteresisPercent: integer(q.hysteresisPercent, 1, 90),
    weights,
    httpsUrl: resource(q.httpsUrl, "https:"),
    httpUrl: resource(q.httpUrl, "http:"),
    downloadUrl: q.downloadUrl === "" ? "" : resource(q.downloadUrl, "https:"),
    services: q.services.map((v) => resource(v)),
  };
}
const preset = (
  latency: number,
  jitter: number,
  failures: number,
  services: number,
  throughput: number,
): Weights => ({
  latency,
  jitter,
  failures,
  services,
  throughput,
  connect: 0,
  http: 0,
  warm: 0,
});
const presets = {
  Fastest: preset(10, 0, 1, 0, 0),
  Stable: preset(1, 4, 10, 1, 0),
  Gaming: preset(6, 8, 5, 0, 0),
  Streaming: preset(1, 1, 3, 7, 5),
  Mobile: preset(2, 3, 8, 2, 0),
  Failover: preset(1, 1, 10, 1, 0),
};
const delayPenalty = (ms: number | null, baseline: number) =>
  ms === null ? 1 : ms / (ms + baseline);
export function qualityScore(
  rows: QualitySample[],
  q: QualitySettings,
  now: number,
) {
  const fresh = rows.filter(
    (r) => now - r.at <= Math.max(q.intervalMinutes * 2, 15) * 60000,
  );
  const last = fresh.at(-1);
  if (!last || last.ms === null || q.mode === "Off") return Infinity;
  const weights = q.mode === "Custom" ? q.weights : presets[q.mode];
  const attempts = fresh.reduce((n, r) => n + r.attempts, 0);
  const failures = fresh.reduce((n, r) => n + r.failed, 0);
  const speed = fresh.filter((r) => r.mbps !== null).at(-1)?.mbps;
  // Each penalty lies in [0,1]. Missing weighted evidence cannot improve a rank.
  const penalties: Weights = {
    latency: delayPenalty(last.ms, 200),
    connect: delayPenalty(last.connectMs, 100),
    http: delayPenalty(last.httpMs, 200),
    warm: delayPenalty(last.warmMs, 150),
    jitter: delayPenalty(last.jitterMs, 40),
    failures: attempts ? failures / attempts : 1,
    services: last.services.length
      ? last.services.filter((s) => s.ms === null).length / last.services.length
      : 0,
    throughput: speed == null ? 1 : 10 / (10 + speed),
  };
  return (
    (Object.keys(weights) as (keyof Weights)[]).reduce(
      (sum, key) => sum + weights[key] * penalties[key],
      0,
    ) / Object.values(weights).reduce((a, b) => a + b, 0)
  );
}
export class SmartServerSelector {
  private lastChange = -Infinity;
  changed(now = Date.now()) {
    this.lastChange = now;
  }
  async apply(
    ids: string[],
    current: string,
    history: QualityHistory,
    q: QualitySettings,
    switchTo: (id: string) => Promise<void>,
    now = Date.now(),
  ) {
    const candidate = this.choose(ids, current, history, q, now);
    if (!candidate) return;
    await switchTo(candidate);
    this.changed(now);
  }
  choose(
    ids: string[],
    current: string,
    history: QualityHistory,
    q: QualitySettings,
    now = Date.now(),
  ) {
    if (q.mode === "Off" || now - this.lastChange < q.cooldownMinutes * 60000)
      return;
    const pool = q.group
      ? ids.filter((id) =>
          q.groups.find((g) => g.name === q.group)?.ids.includes(id),
        )
      : ids;
    if (history[current]?.at(-1)?.unavailable) return;
    const ranked = pool
      .map((id) => ({ id, score: qualityScore(history[id] ?? [], q, now) }))
      .sort((a, b) => a.score - b.score);
    const best = ranked[0],
      previous = ranked.find((r) => r.id === current);
    if (!best || !Number.isFinite(best.score) || best.id === current) return;
    if (
      previous &&
      Number.isFinite(previous.score) &&
      (q.mode === "Failover" ||
        best.score >= previous.score * (1 - q.hysteresisPercent / 100))
    )
      return;
    return best.id;
  }
}
