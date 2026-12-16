import { DatabaseSync } from "node:sqlite";
import type {
  MonitorSettings,
  MonitorSummary,
  Traffic,
  TrafficGroup,
} from "../src/shared/api/monitor";
import { emptyTraffic, type LiveConnection } from "./monitor-sources.cjs";
export const directions = ["download", "upload"] as const;
export const defaults: MonitorSettings = {
  enabled: false,
  history: false,
  retention: 30,
};
export function settings(input: unknown): MonitorSettings {
  if (!input || typeof input !== "object")
    throw Error("Некорректные настройки монитора");
  const s = input as MonitorSettings;
  if (
    typeof s.enabled !== "boolean" ||
    typeof s.history !== "boolean" ||
    ![1, 7, 30, 90].includes(s.retention) ||
    Object.keys(s).length !== 3
  )
    throw Error("Некорректные настройки монитора");
  return { enabled: s.enabled, history: s.history, retention: s.retention };
}
export function add(target: Traffic, delta: Traffic) {
  for (const k of directions)
    if (delta[k] !== null) target[k] = (target[k] ?? 0) + delta[k];
  return target;
}
export function difference(now: Traffic, was?: Traffic): Traffic {
  const delta = emptyTraffic();
  for (const k of directions) {
    const a = now[k],
      b = was?.[k];
    if (a !== null && b != null && a >= b) delta[k] = a - b;
  }
  return delta;
}
export function dayKey(time: number, daysAgo = 0) {
  const d = new Date(time);
  d.setDate(d.getDate() - daysAgo);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
type Bucket = "core" | "system" | TrafficGroup;
export class MonitorBatch {
  values = new Map<Bucket, Map<string, Traffic>>();
  put(bucket: Bucket, key: string, bytes: Traffic) {
    if (bytes.download === null && bytes.upload === null) return;
    let group = this.values.get(bucket);
    if (!group) this.values.set(bucket, (group = new Map()));
    const old = group.get(key);
    group.set(key, add(old ?? emptyTraffic(), bytes));
  }
}
export class MonitorStore {
  readonly db: DatabaseSync;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS prefs (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS traffic (day TEXT, category TEXT, name TEXT, download INTEGER, upload INTEGER, PRIMARY KEY(day,category,name)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS history (id TEXT PRIMARY KEY, time INTEGER, day TEXT, domain TEXT, ip TEXT, process TEXT);
      CREATE INDEX IF NOT EXISTS recent ON history(time);`);
  }
  load() {
    const p = this.db.prepare("SELECT value FROM prefs WHERE id=1").get();
    return p ? settings(JSON.parse(String(p.value))) : { ...defaults };
  }
  transaction(fn: () => void) {
    this.db.exec("BEGIN");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  configure(s: MonitorSettings, time: number) {
    this.transaction(() => {
      this.db
        .prepare("INSERT OR REPLACE INTO prefs VALUES (1,?)")
        .run(JSON.stringify(s));
      if (!s.history) this.db.exec("DELETE FROM history");
      this.prune(s.retention, time);
    });
  }
  prune(retention: number, time: number) {
    const cutoff = dayKey(time, retention - 1);
    this.db.prepare("DELETE FROM traffic WHERE day < ?").run(cutoff);
    this.db.prepare("DELETE FROM history WHERE day < ?").run(cutoff);
  }
  clear() {
    this.transaction(() =>
      this.db.exec("DELETE FROM traffic; DELETE FROM history"),
    );
  }
  write(time: number, batch: MonitorBatch, history: LiveConnection[]) {
    const day = dayKey(time);
    const insert = this.db
      .prepare(`INSERT INTO traffic VALUES (?,?,?,?,?) ON CONFLICT(day,category,name) DO UPDATE SET
      download=CASE WHEN excluded.download IS NULL THEN download ELSE coalesce(download,0)+excluded.download END,
      upload=CASE WHEN excluded.upload IS NULL THEN upload ELSE coalesce(upload,0)+excluded.upload END
      WHERE excluded.download > 0 OR excluded.upload > 0
         OR (download IS NULL AND excluded.download IS NOT NULL)
         OR (upload IS NULL AND excluded.upload IS NOT NULL)`);
    this.transaction(() => {
      for (const [category, entries] of batch.values)
        for (const [name, t] of entries)
          insert.run(day, category, name, t.download, t.upload);
      if (history.length) {
        const save = this.db.prepare(
          "INSERT OR IGNORE INTO history VALUES (?,?,?,?,?,?)",
        );
        for (const r of history)
          save.run(r.id, time, day, r.domain, r.ip, r.process);
        this.db.exec(
          "DELETE FROM history WHERE rowid IN (SELECT rowid FROM history ORDER BY time DESC,rowid DESC LIMIT -1 OFFSET 5000)",
        );
      }
    });
  }
  report(
    days: number,
    now: number,
  ): Pick<MonitorSummary, "periods" | "groups" | "history"> {
    const periods = [1, 7, 30].map((days) => {
      const rows = this.db
        .prepare(
          "SELECT category,sum(download) download,sum(upload) upload FROM traffic WHERE category IN ('core','system') AND day BETWEEN ? AND ? GROUP BY category",
        )
        .all(dayKey(now, days - 1), dayKey(now));
      const total = (key: string) => {
        const r = rows.find((v) => v.category === key);
        return r
          ? {
              download: r.download as number | null,
              upload: r.upload as number | null,
            }
          : emptyTraffic();
      };
      return { days, core: total("core"), system: total("system") };
    });
    const groups = (["app", "server", "route"] as const).flatMap((category) =>
      this.db
        .prepare(
          `SELECT name,sum(download) download,sum(upload) upload FROM traffic
        WHERE category=? AND day BETWEEN ? AND ? GROUP BY name ORDER BY coalesce(sum(download),0)+coalesce(sum(upload),0) DESC LIMIT 50`,
        )
        .all(category, dayKey(now, days - 1), dayKey(now))
        .map((r) => ({
          category,
          name: String(r.name),
          traffic: {
            download: r.download as number | null,
            upload: r.upload as number | null,
          },
        })),
    );
    const history = this.db
      .prepare(
        "SELECT time,domain,ip,process FROM history ORDER BY time DESC,rowid DESC LIMIT 100",
      )
      .all() as unknown as MonitorSummary["history"];
    return { periods, groups, history };
  }
}
