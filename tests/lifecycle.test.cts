import test from "node:test";
import assert from "node:assert/strict";
import { CoreManager, type ConfigHistory } from "../electron/core.cjs";
import {
  OperationQueue,
  type CoreAdapter,
  type CoreSession,
} from "../electron/core-adapter.cjs";
import { parseCapabilities } from "../electron/sing-box-adapter.cjs";
import type { Snapshot } from "../src/shared/api/contracts";

function latch() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}
function session() {
  const exit = latch();
  return {
    done: exit.wait,
    stop: async () => exit.open(),
    measure: async (id: string) => ({ id, ms: 1, error: null }),
    crash: exit.open,
  };
}
function setup(
  launch: CoreAdapter["launch"],
  guardReplacement: CoreAdapter["guardReplacement"] = async () =>
    async () => {},
  extra?: Partial<CoreAdapter>,
  history?: ConfigHistory,
) {
  const states: Snapshot["state"][] = [];
  const queue = new OperationQueue();
  const manager = new CoreManager(
    {
      inspect: async () => parseCapabilities("sing-box version 1.14.8"),
      launch,
      guardReplacement,
      ...extra,
    },
    queue,
    (state) => states.push(state),
    history,
  );
  return { states, manager, queue };
}
const config = (id = "one") => ({
  binary: "test",
  options: { selectedId: id, profiles: [] },
});

test("disconnect during an equivalent profile save restores the committed settings", async () => {
  const writing = latch(),
    finish = latch();
  let saved = "";
  const { manager } = setup(
    async () => session(),
    undefined,
    {
      classifyChange: () => "none",
    },
    {
      async remember(config) {
        const previous = saved;
        saved = config.options.apps?.[0]?.value ?? "";
        if (saved) {
          writing.open();
          await finish.wait;
        }
        return async () => {
          saved = previous;
        };
      },
      restoreSettings: async () => false,
    },
  );
  await manager.start(config);
  const applying = manager.start(
    () => ({
      ...config(),
      options: {
        ...config().options,
        mode: "all",
        apps: [{ kind: "name", value: "ignored-in-all-mode" }],
      },
    }),
    true,
  );
  await writing.wait;
  const stop = manager.stop();
  finish.open();
  await assert.rejects(applying, { code: "cancelled" });
  await stop;
  assert.equal(saved, "");
});

test("failed connection teardown and Selector rollback never persist the uncommitted target", async () => {
  let selected = "one";
  const saved: string[] = [];
  const { manager, states } = setup(
    async () => ({
      ...session(),
      selector: {
        ids: ["one", "two"],
        current: async () => selected,
        select: async (id) => {
          if (id === "one") throw Error("cannot restore Selector");
          selected = id;
        },
        verify: async () => {},
        connections: async () => new Set(["existing"]),
        closeConnections: async () => {
          throw Error("cannot close");
        },
      },
    }),
    undefined,
    undefined,
    {
      remember: async (c) => {
        saved.push(c.options.selectedId);
      },
      restoreSettings: async () => false,
    },
  );
  await manager.start(config);
  await assert.rejects(manager.switchServer("two", "force"), {
    code: "rollback",
  });
  assert.deepEqual(saved, ["one"]);
  assert.equal(states.at(-1)?.phase, "error");
  await manager.stop();
});

test("restart rollback keeps the guard if the old controller starts but its route is down", async () => {
  let releases = 0;
  const measured: string[] = [];
  const { manager, states } = setup(
    async () => ({
      ...session(),
      measure: async (id) => {
        measured.push(id);
        return { id, ms: null, error: "unreachable" };
      },
    }),
    async () => async () => {
      releases++;
    },
    { check: async () => {} },
  );
  await manager.start(config);
  await assert.rejects(
    manager.switchServer("two", "preserve", async () => config("two")),
    { code: "rollback" },
  );
  assert.deepEqual(measured, ["two", "one"]);
  assert.equal(states.at(-1)?.trafficBlocked, true);
  assert.equal(states.at(-1)?.tunnelRunning, false);
  assert.equal(releases, 0);
  await manager.stop();
  assert.equal(releases, 1);
});
test("start waits for readiness, rejects overlap and shares in-flight stop", async () => {
  const ready = latch(),
    entered = latch(),
    stopped = latch();
  const handle = session();
  let stops = 0;
  const { manager } = setup(async () => {
    entered.open();
    await ready.wait;
    return {
      ...handle,
      stop: async () => {
        stops++;
        await stopped.wait;
        handle.crash();
      },
    };
  });
  const start = manager.start(config);
  await entered.wait;
  assert.equal(manager.phase, "connecting");
  await assert.rejects(manager.start(config), { code: "busy" });
  await assert.rejects(
    manager.ping("test", [], () => {}),
    { code: "busy" },
  );
  ready.open();
  await start;
  assert.equal(manager.phase, "connected");
  const stop = manager.stop();
  assert.equal(stop, manager.stop());
  await assert.rejects(manager.start(config), { code: "busy" });
  stopped.open();
  await stop;
  assert.equal(stops, 1);
  assert.equal(manager.phase, "disconnected");
});
test("cancellation during launch cannot publish connected", async () => {
  const entered = latch();
  const { manager, states } = setup(async (_bin, _opts, _tun, signal) => {
    entered.open();
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    signal.throwIfAborted();
    return session();
  });
  const start = manager.start(config);
  await entered.wait;
  const stop = manager.stop();
  await assert.rejects(start, { code: "cancelled" });
  await stop;
  assert(!states.some((s) => s.phase === "connected"));
  assert.equal(manager.active, false);
});
test("failed replacement restores last ready config and observes its crash", async () => {
  const attempts: string[] = [];
  let current = session();
  const { manager, states, queue } = setup(async (_bin, options) => {
    attempts.push(options.selectedId);
    if (options.selectedId === "bad") throw Error("check failed");
    current = session();
    return current;
  });
  await manager.start(config);
  await assert.rejects(
    manager.start(() => config("bad"), true),
    { code: "config" },
  );
  assert.deepEqual(attempts, ["one", "bad", "one"]);
  assert.deepEqual(
    states.map((s) => s.phase),
    [
      "connecting",
      "connected",
      "switching",
      "switching",
      "switching",
      "reconnecting",
      "connected",
    ],
  );
  current.crash();
  await current.done;
  await queue.run(async () => {});
  assert.equal(states.at(-1)?.code, "crash");
  assert.equal(manager.active, false);
});
test("late settings are read in queue order and cancellation before dequeue skips launch", async () => {
  let selected = "old";
  const gate = latch();
  const ids: string[] = [];
  const { manager, queue } = setup(async (_bin, opts) => {
    ids.push(opts.selectedId);
    return session();
  });
  const write = queue.run(async () => {
    await gate.wait;
    selected = "new";
  });
  const start = manager.start(() => config(selected));
  const stop = manager.stop();
  gate.open();
  await write;
  await assert.rejects(start, { code: "cancelled" });
  await stop;
  await manager.start(() => config(selected));
  assert.deepEqual(ids, ["new"]);
  await manager.stop();
});
test("failed cleanup holds the lease until stop succeeds", async () => {
  const handle = session();
  let first = true;
  const { manager } = setup(async () => ({
    ...handle,
    stop: async () => {
      if (first) {
        first = false;
        throw Error("busy");
      }
      await handle.stop();
    },
  }));
  await manager.start(config);
  await assert.rejects(manager.stop());
  assert.equal(manager.active, true);
  await manager.stop();
  assert.equal(manager.active, false);
});
test("probe cancellation drains measurements and releases its core once", async () => {
  const entered = latch();
  let stops = 0;
  const handle = session();
  const { manager } = setup(
    async () =>
      ({
        ...handle,
        monitor: {
          kind: "sing-box",
          read: async () => assert.fail("latency probe sampled"),
        },
        async measure(id, signal) {
          entered.open();
          await new Promise<void>((r) =>
            signal.addEventListener("abort", () => r(), { once: true }),
          );
          return { id, ms: null, error: null };
        },
        async stop() {
          stops++;
          await handle.stop();
        },
      }) satisfies CoreSession,
  );
  const pending = manager.ping(
    "test",
    [
      {
        id: "p",
        name: "p",
        type: "test",
        server: "example.test",
        port: 443,
        outbound: {},
      },
    ],
    () => assert.fail(),
  );
  await entered.wait;
  assert.equal(manager.monitorSource, undefined);
  await manager.probe!.cancel();
  assert.deepEqual(await pending, []);
  assert.equal(stops, 1);
  assert.equal(manager.active, false);
});
test("adapter reads advertised tags and rejects unsupported versions", () => {
  const caps = parseCapabilities(
    "sing-box version 1.14.7-lx.50\r\nTags: with_quic,with_clash_api\r\n",
  );
  assert.deepEqual(caps.tags, ["with_quic", "with_clash_api"]);
  assert(caps.amneziaWG && caps.clashApi);
  assert.throws(() => parseCapabilities("sing-box version 1.12.0"), {
    code: "incompatible",
  });
});

test("failed rollback releases the core but keeps the firewall lease until explicit disconnect", async () => {
  let tries = 0;
  const { manager, states } = setup(async () => {
    if (++tries > 1) throw Error("cannot launch");
    return session();
  });
  await manager.start(config);
  await assert.rejects(
    manager.start(() => config("bad"), true),
    { code: "rollback" },
  );
  assert.equal(tries, 3);
  assert.equal(states.at(-1)?.code, "rollback");
  assert.equal(states.at(-1)?.trafficBlocked, true);
  assert.equal(manager.active, true);
  await manager.stop();
  assert.equal(manager.active, false);
});

test("guard refusal leaves the running session and settings intact", async () => {
  let launches = 0;
  const { manager, states } = setup(
    async () => {
      launches++;
      return session();
    },
    async () => {
      throw Error("authorization denied");
    },
  );
  await manager.start(config);
  const start = states.at(-1)?.startedAt;
  await assert.rejects(
    manager.start(() => config("two"), true),
    /authorization denied/,
  );
  assert.equal(launches, 1);
  assert.equal(states.at(-1)?.startedAt, start);
  assert.equal(manager.phase, "connected");
  await manager.stop();
});

test("a core exit during firewall release cannot publish a connected replacement", async () => {
  let handle = session();
  const { manager, states, queue } = setup(
    async () => (handle = session()),
    async () => async () => {
      handle.crash();
      await handle.done;
    },
  );
  await manager.start(config);
  await assert.rejects(
    manager.start(() => config("two"), true),
    { code: "crash" },
  );
  await queue.run(async () => {});
  assert.equal(manager.phase, "error");
  assert.equal(states.filter((s) => s.phase === "connected").length, 1);
  assert.equal(manager.active, false);
});

test("switch requests during an active check coalesce to the latest target", async () => {
  const verifying = latch(),
    finish = latch();
  let current = "one";
  const writes: string[] = [];
  const { manager } = setup(async () => ({
    ...session(),
    selector: {
      ids: ["one", "two", "three", "four"],
      current: async () => current,
      select: async (id) => {
        writes.push(id);
        current = id;
      },
      verify: async () => {
        if (current === "two") {
          verifying.open();
          await finish.wait;
        }
      },
      connections: async () => new Set(),
      closeConnections: async () => {},
    },
  }));
  await manager.start(config);
  const first = manager.switchServer("two", "new-connections");
  await verifying.wait;
  const middle = manager.switchServer("three", "new-connections");
  const last = manager.switchServer("four", "new-connections");
  await assert.rejects(manager.start(config, true), { code: "busy" });
  finish.open();
  await Promise.all([first, middle, last]);
  assert.deepEqual(writes, ["two", "four"]);
  await manager.stop();
});

test("Zapret mode follows VPN reconnects and can be changed without replacing the session", async () => {
  const modes: string[] = [];
  let launches = 0;
  const { manager, queue } = setup(async () => {
    launches++;
    return { ...session(), setZapretMode: async mode => { modes.push(mode); } };
  });
  const set = (mode: "both" | "youtube" | "off") => queue.run(() => manager.setZapretMode(mode));
  await set("both");
  await manager.start(config);
  await set("youtube");
  assert.equal(launches, 1);
  await manager.stop();
  await manager.start(config);
  await set("off");
  await manager.stop();
  await manager.start(config);
  await manager.stop();
  assert.deepEqual(modes, ["both", "youtube", "youtube", "off"]);
});

test("a server switch cancels an active Real delay probe without stopping the VPN", async () => {
  const { qualityDefaults } = await import("../src/shared/api/quality.js");
  const entered = latch();
  let selected = "one";
  let stops = 0;
  const { manager } = setup(async () => ({
    ...session(),
    stop: async () => {
      stops++;
    },
    quality: {
      ids: ["one"],
      async run(_id, _q, _speed, signal) {
        entered.open();
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        throw Error("cancelled");
      },
    },
    selector: {
      ids: ["one", "two"],
      current: async () => selected,
      select: async (id) => {
        selected = id;
      },
      verify: async () => {},
      connections: async () => new Set(),
      closeConnections: async () => {},
    },
  }));
  await manager.start(config);
  const pending = manager.ping(
    "test",
    [
      {
        id: "one",
        name: "one",
        type: "test",
        server: "example.test",
        port: 443,
        outbound: {},
      },
    ],
    () => assert.fail("stale result"),
    undefined,
    {
      settings: qualityDefaults,
      speed: false,
      onSample: () => assert.fail("stale sample"),
    },
  );
  await entered.wait;
  const switching = manager.switchServer("two", "preserve");
  assert.deepEqual(await pending, []);
  await switching;
  assert.equal(manager.phase, "connected");
  assert.equal(selected, "two");
  assert.equal(stops, 0);
  await manager.stop();
});

test("switch without connection enumeration verifies, rolls back and reports unavailable counts", async () => {
  let selected = "one",
    fail = true,
    launches = 0;
  const checks: string[] = [],
    saved: string[] = [];
  const { manager, states } = setup(
    async () => {
      launches++;
      return {
        ...session(),
        engine: "xray",
        selector: {
          ids: ["one", "two"],
          current: async () => selected,
          select: async (id) => {
            selected = id;
          },
          verify: async (id) => {
            checks.push(id ?? "current");
            if (fail && !id) throw Error("offline");
          },
        },
      };
    },
    undefined,
    {},
    {
      remember: async (c) => {
        saved.push(c.options.selectedId);
      },
      restoreSettings: async () => false,
    },
  );
  await manager.start(config);
  await assert.rejects(manager.switchServer("two", "force"), /переподключение/);
  await assert.rejects(manager.switchServer("two", "preserve"), /восстановлен/);
  assert.equal(selected, "one");
  assert.deepEqual(saved, ["one"]);
  fail = false;
  await manager.switchServer("two", "preserve");
  assert.deepEqual(checks, ["two", "current", "two", "current"]);
  assert.deepEqual(saved, ["one", "two"]);
  assert.equal(launches, 1);
  assert.equal(states.at(-1)?.serverSwitch?.metrics.closedConnections, null);
  await manager.stop();
});
