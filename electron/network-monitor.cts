import type {
  MonitorPage,
  MonitorQuery,
  MonitorSettings,
  MonitorSummary,
  Traffic,
} from "../src/shared/api/monitor";
import {
  add,
  dayKey,
  difference,
  directions,
  MonitorBatch,
  MonitorStore,
  settings,
} from "./monitor-store.cjs";
import {
  emptyTraffic,
  validId,
  type CoreSample,
  type LiveConnection,
  type MonitorSource,
} from "./monitor-sources.cjs";
import {
  attachOwners,
  resolveOwnerPaths,
  socketOwners,
  systemCounters,
} from "./platform/monitor.cjs";

const pageSize = 64;
function rates(delta: Traffic, elapsed: number) {
  const result = emptyTraffic();
  for (const k of directions)
    if (elapsed > 0 && delta[k] !== null)
      result[k] = (delta[k] * 1000) / elapsed;
  return result;
}
const pair = () => ({ core: emptyTraffic(), system: emptyTraffic() });
const noSnapshot = () =>
  ({ total: emptyTraffic(), rows: null }) satisfies CoreSample;
export class NetworkMonitor {
  private prefs: MonitorSettings;
  private cancel?: AbortController;
  private timer?: NodeJS.Timeout;
  private previous?: CoreSample;
  private source?: MonitorSource;
  private previousOS?: Map<string, Traffic>;
  private previousTime = 0;
  private previousWall = 0;
  private rows = new Map<string, LiveConnection>();
  private filtered?: { key: string; rows: LiveConnection[] };
  private icons = new Map<string, Promise<string>>();
  private visibleAt = 0;
  private ownersAt = 0;
  private today = "";
  private historyBaseline = false;
  private issue = "";
  private chart: MonitorSummary["chart"] = [];
  private rate = pair();
  private session = pair();
  constructor(
    private store: MonitorStore,
    private current: () => MonitorSource | undefined,
    private notify: () => void,
    private icon: (file: string) => Promise<string>,
    private system = systemCounters,
  ) {
    this.prefs = store.load();
    this.expire();
    this.start();
  }
  get enabled() {
    return this.prefs.enabled;
  }
  private expire() {
    const now = Date.now(),
      today = dayKey(now);
    if (this.today !== today) {
      this.store.prune(this.prefs.retention, now);
      this.today = today;
    }
  }
  private start() {
    if (!this.prefs.enabled) return;
    this.cancel = new AbortController();
    void this.poll(this.cancel.signal);
  }
  stop() {
    this.cancel?.abort();
    this.cancel = undefined;
    clearTimeout(this.timer);
    this.previous = undefined;
    this.source = undefined;
    this.previousOS = undefined;
    this.filtered = undefined;
    this.rows.clear();
    this.historyBaseline = false;
    this.icons.clear();
    this.previousTime = this.previousWall = this.ownersAt = 0;
    this.chart = [];
    this.issue = "";
    this.session = pair();
    this.rate = pair();
  }
  configure(input: MonitorSettings) {
    const next = settings(input);
    this.store.configure(next, Date.now());
    const changed = this.prefs.enabled !== next.enabled;
    if (this.prefs.history !== next.history) this.historyBaseline = false;
    this.prefs = next;
    if (changed) {
      this.stop();
      this.start();
    }
    this.notify();
  }
  clear() {
    this.store.clear();
    this.stop();
    this.start();
    this.notify();
  }
  async close(id: string) {
    const source = this.current();
    if (
      !validId(id) ||
      !this.cancel ||
      !source?.close ||
      source !== this.source ||
      !this.rows.has(id)
    )
      throw Error("Соединение больше недоступно");
    await source.close(id, this.cancel.signal);
  }
  private async poll(signal: AbortSignal) {
    const source = this.current();
    try {
      const [coreResult, osResult] = await Promise.allSettled([
        source?.read(signal) ?? Promise.resolve(noSnapshot()),
        this.system(signal),
      ]);
      if (signal.aborted) return;
      const sample =
        coreResult.status === "fulfilled" && source === this.current()
          ? coreResult.value
          : noSnapshot();
      const os = osResult.status === "fulfilled" ? osResult.value : undefined;
      const now = Date.now();
      if (
        sample.rows?.length &&
        now - this.visibleAt < this.interval() + 8000 &&
        now - this.ownersAt > 15000
      ) {
        this.ownersAt = now;
        const output = await socketOwners(signal).catch(() => "");
        if (signal.aborted) return;
        attachOwners(sample.rows, output, process.platform === "win32");
        await resolveOwnerPaths(sample.rows, signal).catch(() => {});
        if (signal.aborted) return;
      }
      if (source !== this.current()) return;
      this.issue = [
        coreResult.status === "rejected" &&
          "Ядро не ответило на запрос статистики.",
        !os?.size && "Системные счётчики недоступны.",
      ]
        .filter(Boolean)
        .join(" ");
      this.consume(sample, source, os, now);
    } catch {
      this.issue = "Не удалось обновить локальную статистику.";
    } finally {
      if (!signal.aborted) {
        this.notify();
        this.timer = setTimeout(() => void this.poll(signal), this.interval());
        this.timer.unref();
      }
    }
  }
  private interval() {
    return Math.min(30000, Math.max(4000, this.rows.size * 2));
  }
  private consume(
    sample: CoreSample,
    source: MonitorSource | undefined,
    os: Map<string, Traffic> | undefined,
    now: number,
  ) {
    const tick = performance.now(),
      elapsed = tick - this.previousTime;
    const batch = new MonitorBatch();
    const previous = source === this.source ? this.previous : undefined;
    // A replacement core starts its counters at zero. Enabling or clearing the
    // monitor on an already running core instead establishes a new baseline.
    const newSession = !!this.previous && !!source && this.source !== source;
    const coreDelta = newSession
      ? sample.total
      : difference(sample.total, previous?.total);
    const systemDelta = emptyTraffic();
    if (os && this.previousOS)
      for (const [id, value] of os)
        add(systemDelta, difference(value, this.previousOS.get(id)));
    batch.put("core", "", coreDelta);
    batch.put("system", "", systemDelta);
    const history: LiveConnection[] = [];
    const rows = new Map<string, LiveConnection>();
    for (const r of sample.rows ?? []) {
      const old = previous?.rows ? this.rows.get(r.id) : undefined;
      if (old) {
        r.pid ??= old.pid;
        r.process ||= old.process;
        r.path ||= old.path;
      }
      let bytes = difference(r, old);
      if (
        !old &&
        (previous?.rows || newSession) &&
        r.start !== null &&
        r.start >= this.previousWall
      )
        bytes = r;
      if (r.process) batch.put("app", r.process, bytes);
      if (r.server) batch.put("server", r.server, bytes);
      if (r.route) batch.put("route", r.route, bytes);
      if (
        this.prefs.history &&
        (!old || !this.historyBaseline) &&
        history.length < 5000
      )
        history.push(r);
      rows.set(r.id, r);
    }
    for (const [tag, out] of sample.outbounds ?? []) {
      const last = previous?.outbounds?.get(tag);
      const bytes =
        (previous?.outbounds || newSession) && !last
          ? out.bytes
          : difference(out.bytes, last?.bytes);
      if (out.server) batch.put("server", out.server, bytes);
      batch.put("route", out.route, bytes);
    }
    this.expire();
    this.store.write(now, batch, history);
    this.rate = {
      core: rates(coreDelta, elapsed),
      system: rates(systemDelta, elapsed),
    };
    this.session.core = sample.total;
    add(this.session.system, systemDelta);
    this.historyBaseline = this.prefs.history;
    this.rows = rows;
    this.filtered = undefined;
    this.source = source;
    this.previous = sample;
    this.previousOS = os;
    this.previousWall = now;
    this.previousTime = tick;
    this.chart.push({ time: now, ...this.rate });
    if (this.chart.length > 60) this.chart.shift();
  }
  summary(days: number): MonitorSummary {
    if (![1, 7, 30].includes(days)) throw Error("Некорректный период");
    this.expire();
    this.visibleAt = Date.now();
    const live = this.current();
    const same = live === this.source;
    return {
      settings: { ...this.prefs },
      engine: this.prefs.enabled ? (live?.kind ?? null) : null,
      issue: this.issue,
      session: {
        ...this.session,
        core: same ? this.session.core : emptyTraffic(),
      },
      rate: { ...this.rate, core: same ? this.rate.core : emptyTraffic() },
      chart: this.chart,
      ...this.store.report(days, Date.now()),
    };
  }
  async page(q: MonitorQuery): Promise<MonitorPage> {
    if (
      !q ||
      typeof q !== "object" ||
      !Number.isSafeInteger(q.offset) ||
      q.offset < 0 ||
      ![q.app, q.domain, q.server, q.route].every(
        (v) => typeof v === "string" && v.length <= 256,
      )
    )
      throw Error("Некорректный фильтр соединений");
    const unavailable = { count: null, rows: [], offset: 0, icons: {} };
    const source = this.source,
      signal = this.cancel?.signal;
    if (!signal || source !== this.current() || !this.previous?.rows)
      return unavailable;
    const filters = [q.app, q.domain, q.server, q.route].map((v) =>
      v.toLowerCase(),
    );
    const key = JSON.stringify(filters);
    if (this.filtered?.key !== key) {
      const [app, domain, server, route] = filters;
      this.filtered = {
        key,
        rows: [...this.rows.values()].filter(
          (r) =>
            (!app || r.process.toLowerCase().includes(app)) &&
            (!domain || r.domain.toLowerCase().includes(domain)) &&
            (!server || r.server.toLowerCase().includes(server)) &&
            (!route ||
              (r.route + " " + r.outbound + " " + r.rule)
                .toLowerCase()
                .includes(route)),
        ),
      };
      // Go's concurrent connection map has no stable traversal order.
      this.filtered.rows.sort(
        (a, b) => (b.start ?? 0) - (a.start ?? 0) || a.id.localeCompare(b.id),
      );
    }
    const count = this.filtered.rows.length;
    const offset = Math.min(q.offset, Math.max(0, count - 1));
    const visible = this.filtered.rows.slice(offset, offset + pageSize);
    const icons: Record<string, string> = {};
    await Promise.all(
      visible.map(async (r) => {
        if (
          !r.path ||
          (process.platform === "win32" && !/^[a-z]:\\[^:]+$/i.test(r.path))
        )
          return;
        let icon = this.icons.get(r.path);
        if (!icon) {
          if (this.icons.size >= 256)
            this.icons.delete(this.icons.keys().next().value!);
          icon = this.icon(r.path).catch(() => "");
          this.icons.set(r.path, icon);
        }
        const url = await icon;
        if (url) icons[r.id] = url;
      }),
    );
    if (signal.aborted || source !== this.current()) return unavailable;
    return {
      count,
      offset,
      icons,
      rows: visible.map(
        ({ path: _path, source: _source, sourcePort: _port, ...r }) => r,
      ),
    };
  }
}
