import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  defaults,
  MonitorBatch,
  MonitorStore,
  difference,
  settings,
} from "../electron/monitor-store.cjs";
import {
  clashSample,
  type MonitorSource,
} from "../electron/monitor-sources.cjs";
import {
  attachOwners,
  interfaceCounters,
} from "../electron/platform/monitor.cjs";
import { NetworkMonitor } from "../electron/network-monitor.cjs";
const id = "77777777-abcd-abcd-abcd-000000000001";
const row = {
  id,
  upload: 100,
  download: 40,
  start: "2026-12-10T09:00:00Z",
  chains: ["node-a", "selected"],
  rule: "final",
  metadata: {
    network: "tcp",
    host: "example.test",
    destinationIP: "192.0.2.1",
    destinationPort: "443",
    sourceIP: "192.0.2.10",
    sourcePort: "51000",
    processPath: "/opt/browser (owner)",
  },
};
const sample = () =>
  clashSample(
    { downloadTotal: 555, uploadTotal: 900, connections: [row] },
    new Map([["node-a", "A"]]),
  );
const query = { app: "", domain: "", route: "", server: "", offset: 0 };
test("core metadata and OS owner require an exact endpoint match", () => {
  const data = sample();
  const r = data.rows![0];
  assert.equal(r.pid, null);
  assert.equal(r.process, "browser");
  assert.equal(r.server, "A");
  assert.deepEqual(data.total, { download: 555, upload: 900 });
  attachOwners(
    [r],
    'tcp ESTAB 0 0 192.0.2.10:51000 192.0.2.1:80 users:(("bad",pid=100,fd=1))',
    false,
  );
  assert.equal(r.pid, null);
  attachOwners([r], "TCP 192.0.2.10:51000 192.0.2.1:443 ESTABLISHED 235", true);
  assert.equal(r.pid, 235);
  const sparse = clashSample(
    { connections: [{ id, metadata: { processPath: "1000" }, upload: -1 }] },
    new Map(),
  );
  assert.equal(sparse.rows![0].process, "");
  assert.equal(sparse.rows![0].upload, null);
  assert.deepEqual(sparse.total, { download: null, upload: null });
  const counters = interfaceCounters(
    "lo: 6 0 0 0 0 0 0 0 6 0 0 0 0 0 0 0\n eth0: 12 0 0 0 0 0 0 0 50 0 0 0 0 0 0 0",
  );
  assert.deepEqual([...counters], [["eth0", { download: 12, upload: 50 }]]);
});
test("daily aggregates survive restart, retain missing values and expire with history", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "monitor-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "stats.sqlite");
  let store = new MonitorStore(file);
  const now = new Date(2026, 11, 13, 12).getTime(),
    old = new Date(2026, 11, 7, 12).getTime();
  const batch = new MonitorBatch();
  batch.put("core", "", { download: 10, upload: null });
  batch.put("system", "", { download: 100, upload: null });
  batch.put("app", "browser", { download: 10, upload: null });
  store.configure({ ...defaults, history: true }, now);
  store.write(old, batch, sample().rows!);
  store.write(now, batch, []);
  store.db.close();
  store = new MonitorStore(file);
  t.after(() => store.db.close());
  assert.equal(store.load().history, true);
  const report = store.report(7, now);
  assert.deepEqual(
    report.periods.map((p) => p.core.download),
    [10, 20, 20],
  );
  assert.equal(report.periods[0].system.download, 100);
  assert.equal(report.periods[0].core.upload, null);
  assert.equal(report.history[0].domain, row.metadata.host);
  store.configure({ ...defaults, retention: 1 }, now);
  assert.equal(store.report(30, now).periods[2].core.download, 10);
  assert.deepEqual(store.report(1, now).history, []);
  store.clear();
  assert.deepEqual(store.report(1, now).groups, []);
  assert.equal(store.load().retention, 1);
  assert.throws(() => settings({ ...defaults, enabled: 1 }));
  assert.throws(() => settings({ ...defaults, retention: 0 }));
  assert.deepEqual(
    difference({ download: 4, upload: 10 }, { download: 100, upload: 10 }),
    { download: null, upload: 0 },
  );
});
test("disabled monitoring performs no reads and ignores late completions after clear or disable", async () => {
  let reads = 0,
    systemReads = 0,
    closed = 0;
  let notified = () => {};
  let finish: (() => void) | undefined;
  const source: MonitorSource = {
    kind: "sing-box",
    read: async () => {
      reads++;
      await new Promise<void>((ok) => {
        finish = ok;
      });
      return sample();
    },
    close: async () => {
      closed++;
    },
  };
  const store = new MonitorStore(":memory:");
  const monitor = new NetworkMonitor(
    store,
    () => source,
    () => notified(),
    async () => "",
    async () => {
      systemReads++;
      return new Map();
    },
  );
  const tick = () => new Promise<void>((ok) => setImmediate(ok));
  try {
    assert.equal(reads, 0);
    assert.equal(systemReads, 0);
    monitor.configure({ ...defaults, enabled: true, history: true });
    const first = finish!;
    monitor.clear();
    assert.equal(reads, 2);
    first();
    await tick();
    assert.equal(monitor.summary(1).history.length, 0);
    monitor.configure(defaults);
    finish!();
    await tick();
    assert.equal(monitor.summary(1).history.length, 0);
    assert.equal((await monitor.page(query)).count, null);
    await assert.rejects(monitor.close(id));
    monitor.configure({ ...defaults, enabled: true });
    const sampled = new Promise<void>((ok) => {
      notified = ok;
    });
    finish!();
    await sampled;
    assert.equal(
      (await monitor.page({ ...query, app: "BROWSER" })).rows[0].id,
      id,
    );
    assert.equal(
      (await monitor.page({ ...query, domain: "unmatched" })).count,
      0,
    );
    assert.deepEqual(monitor.summary(1).history, []);
    await assert.rejects(monitor.close("../connections"));
    await monitor.close(id);
    assert.equal(closed, 1);
    monitor.configure(defaults);
    assert.equal(systemReads, 3);
  } finally {
    monitor.stop();
    store.db.close();
  }
});

test("10,000 live rows are aggregated in batches and paged before IPC", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const count = 10000;
  const rows = Array.from({ length: count }, (_, i) => ({
    ...row,
    id: "88888888-abcd-abcd-abcd-" + i.toString(16).padStart(12, "0"),
  }));
  const wire = JSON.stringify({
    downloadTotal: 555,
    uploadTotal: 900,
    connections: rows,
  });
  const servers = new Map([["node-a", "A"]]);
  let samples = 0;
  let sampled = () => {};
  const source: MonitorSource = {
    kind: "sing-box",
    read: async () => {
      samples++;
      const result = clashSample(JSON.parse(wire), servers);
      for (const row of result.rows!)
        row.download = (row.download ?? 0) + samples;
      result.total.download = 555 + count * samples;
      return result;
    },
  };
  const store = new MonitorStore(":memory:");
  store.configure({ ...defaults, enabled: true }, Date.now());
  const nextSample = () =>
    new Promise<void>((ok) => {
      sampled = ok;
    });
  let done = nextSample();
  let before = process.cpuUsage();
  const monitor = new NetworkMonitor(
    store,
    () => source,
    () => sampled(),
    async () => "",
  );
  try {
    let ms = 0;
    for (let i = 0; i < 5; i++) {
      if (i) {
        before = process.cpuUsage();
        done = nextSample();
        t.mock.timers.tick(30000);
      }
      await done;
      const page = await monitor.page({ ...query, offset: 4800 });
      assert.equal(page.count, count);
      assert.equal(page.rows.length, 64);
      assert.equal(
        (await monitor.page({ ...query, domain: "missing" })).count,
        0,
      );
      const used = process.cpuUsage(before);
      ms += (used.system + used.user) / 1000;
    }
    const report = monitor.summary(1);
    assert.equal(samples, 5);
    assert.equal(report.periods[0].core.download, 4 * count);
    assert.equal(
      report.groups.find((g) => g.category === "app")?.traffic.download,
      4 * count,
    );
    assert.equal(report.history.length, 0);
    t.diagnostic(
      "10,000 synthetic connections: mean process CPU " +
        (ms / 5).toFixed(1) +
        " ms/sample; IPC page 64 rows",
    );
  } finally {
    monitor.stop();
    store.db.close();
  }
});
