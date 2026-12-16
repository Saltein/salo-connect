import { coreKind, type CoreRegistry } from "./core-registry.cjs";
import { serverIds } from "./profile-routing.cjs";
import {
  cachePath,
  requiredSets,
  type RuleSetManager,
} from "./rule-set-manager.cjs";
import type { RoutingProfile } from "../src/shared/api/routing";
import { isDeepStrictEqual } from "node:util";
import type { ConnectionConfig, ConfigHistory } from "./core.cjs";
import type { StoreData, SettingsService } from "./store.cjs";
import type { CoreManager } from "./core.cjs";
import type {
  Preferences,
  SwitchMode,
  CoreChoice,
} from "../src/shared/api/contracts";
import { NetworkError } from "./errors";

type SimpleRouting = Pick<Preferences, "mode" | "apps" | "destinations">;

// Resolve settings inside the manager's queue, after earlier settings writes.
export class ConnectionService {
  constructor(
    private manager: CoreManager,
    private read: () => StoreData,
    private resourceDir = "",
    private sets?: RuleSetManager,
    private registry?: CoreRegistry,
  ) {}
  config(
    routing = this.read().appliedRouting,
    selectedId = this.read().selectedId,
  ): ConnectionConfig {
    const { corePath, profiles, apps, destinations, mode, ruleSets } =
      this.read();
    const ids = routing
      ? serverIds(routing, selectedId)
      : new Set([selectedId]);
    const chosen = profiles.find((p) => p.id === selectedId);
    const switchCandidates =
      chosen && !chosen.awg
        ? profiles.filter((p) => !p.awg).map((p) => p.id)
        : undefined;
    for (const id of switchCandidates ?? []) ids.add(id);
    const needed = requiredSets(routing);
    const ruleSetFiles = Object.fromEntries(
      ruleSets
        .filter(
          (s) => needed.has(s.id) && (s.current || /^[a-f0-9]{64}$/.test(s.id)),
        )
        .map((s) => [s.id, cachePath(this.resourceDir, s)]),
    );
    return {
      binary: corePath,
      options: {
        selectedId,
        switchCandidates,
        profiles: profiles.filter((p) => ids.has(p.id)),
        apps,
        destinations,
        mode,
        ...(routing ? { routing, ruleSetFiles } : {}),
      },
    };
  }
  async resolve(
    c: ConnectionConfig,
    signal: AbortSignal,
    choice = this.read().coreChoice ?? "auto",
  ) {
    const prepareSing = async () => {
      await this.sets?.ensure(c.options.routing ?? null, signal);
      const refreshed = this.config(
        c.options.routing ?? null,
        c.options.selectedId,
      );
      return { ...c.options, ruleSetFiles: refreshed.options.ruleSetFiles };
    };
    if (!this.registry) return { ...c, options: await prepareSing() };
    const d = this.read();
    return this.registry.resolve(
      c,
      choice,
      { "sing-box": d.corePath, xray: d.xrayPath ?? "" },
      signal,
      prepareSing,
      true,
    );
  }
  prepare(
    profile: RoutingProfile | null,
    signal = new AbortController().signal,
  ) {
    return this.resolve(this.config(profile), signal);
  }
  connect(replace = false) {
    return this.manager.start(
      () => this.config(),
      replace,
      undefined,
      (c, signal) => this.prepare(c.options.routing ?? null, signal),
    );
  }
  changeCore(choice: CoreChoice) {
    return this.manager.start(
      () => this.config(),
      true,
      undefined,
      async (c, signal) => ({
        ...(await this.resolve(c, signal, choice)),
        coreChoice: choice,
      }),
    );
  }
  switchServer(id: string, mode: SwitchMode) {
    if (!this.read().profiles.some((profile) => profile.id === id))
      throw new NetworkError("config", "Сервер не найден");
    return this.manager.switchServer(id, mode, async (signal) => {
      const { appliedRouting } = this.read();
      return this.resolve(this.config(appliedRouting, id), signal);
    });
  }
  applySimple(patch: Partial<SimpleRouting>) {
    return this.manager.start(
      () => {
        if (this.read().appliedRouting)
          throw new NetworkError(
            "config",
            "Включён продвинутый профиль маршрутизации",
          );
        const config = this.config(null);
        return { ...config, options: { ...config.options, ...patch } };
      },
      true,
      undefined,
      (c, signal) => this.resolve(c, signal),
    );
  }
  apply(
    read: () => RoutingProfile | null,
    check: (c: ConnectionConfig, signal: AbortSignal) => Promise<void>,
  ) {
    return this.manager.start(
      () => this.config(read()),
      true,
      check,
      (c, signal) => this.prepare(c.options.routing ?? null, signal),
    );
  }
}

// Persist the server definitions needed to reconstruct the working policy.
export class SettingsConfigHistory implements ConfigHistory {
  constructor(private store: SettingsService) {}
  async remember(config: ConnectionConfig) {
    const previous = this.store.data;
    const appliedRouting = config.options.routing ?? null;
    let routingEditor = previous.routingEditor;
    if (appliedRouting) routingEditor = "advanced";
    else if (previous.appliedRouting) routingEditor = "simple";
    if (
      !isDeepStrictEqual(previous.lastWorking, config) ||
      previous.selectedId !== config.options.selectedId ||
      !isDeepStrictEqual(previous.appliedRouting, appliedRouting) ||
      previous.routingEditor !== routingEditor
    ) {
      await this.store.save({
        ...previous,
        ...(appliedRouting
          ? {}
          : {
              apps: config.options.apps ?? previous.apps,
              destinations:
                config.options.destinations ?? previous.destinations,
              mode: config.options.mode ?? previous.mode,
            }),
        coreChoice: config.coreChoice ?? previous.coreChoice,
        selectedId: config.options.selectedId,
        lastWorking: config,
        appliedRouting,
        routingEditor,
      });
      return () => this.store.restore(previous);
    }
  }
  async restoreSettings() {
    const current = this.store.data;
    const saved = current.lastWorking;
    if (
      !saved ||
      saved.options.routing ||
      saved.binary !==
        (coreKind(saved.binary) === "xray"
          ? current.xrayPath
          : current.corePath)
    )
      return false;
    const {
      selectedId,
      apps = [],
      destinations = [],
      mode = "all",
    } = saved.options;
    if (
      current.selectedId === selectedId &&
      current.mode === mode &&
      isDeepStrictEqual(current.apps, apps) &&
      isDeepStrictEqual(current.destinations, destinations)
    )
      return false;
    await this.store.save({ ...current, selectedId, apps, destinations, mode });
    return true;
  }
}
