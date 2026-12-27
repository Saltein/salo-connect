import type {
  ZapretMode,
  Ping,
  ServerSwitch,
  Snapshot,
  SwitchMode,
} from "../src/shared/api/contracts";
import { setTimeout as sleep } from "node:timers/promises";
import type { CoreAdapter, CoreSession } from "./core-adapter.cjs";
import { OperationQueue } from "./core-adapter.cjs";
import { NetworkError, errorMessage } from "./errors";
import type { ConfigOptions, StoredProfile } from "./types";
import { LatencyService, type ProbePlan } from "./latency-service.cjs";
import { scrub } from "./diagnostics-service.cjs";

export interface ConnectionConfig {
  binary: string;
  coreChoice?: import("../src/shared/api/contracts").CoreChoice;
  options: ConfigOptions;
}
type State = Snapshot["state"];
type VerifyServer = (
  handle: CoreSession,
  id: string,
  signal: AbortSignal,
) => Promise<void>;
interface SwitchRequest {
  id: string;
  mode: SwitchMode;
  prepare?: (signal: AbortSignal) => Promise<ConnectionConfig>;
  resolve(): void;
  reject(error: unknown): void;
}
export interface ConfigHistory {
  remember(config: ConnectionConfig): Promise<void | (() => Promise<void>)>;
  restoreSettings(): Promise<boolean>;
}

export class CoreManager {
  private session?: CoreSession;
  private lastWorking?: ConnectionConfig;
  private operation?: AbortController;
  private stopping?: Promise<void>;
  private switchQueue?: { pending?: SwitchRequest };
  private sessionExit?: AbortController;
  private startedAt?: number;
  private unblockTraffic?: () => Promise<void>;
  probe?: { cancel(): Promise<void> };
  phase: State["phase"] = "disconnected";
  constructor(
    private adapter: CoreAdapter,
    private queue: OperationQueue,
    private onState: (state: State) => void,
    private history?: ConfigHistory,
  ) {}

  private zapretMode: ZapretMode = "off";

  // Called inside the same operation queue as session launch and policy changes.
  async setZapretMode(mode: ZapretMode) {
    // A disconnected or future session must never inherit stale direct routes.
    if (mode === "off") this.zapretMode = mode;
    if (this.session && this.sessionExit && !this.sessionExit.signal.aborted) {
      if (!this.session.setZapretMode) throw Error("Ядро не поддерживает маршруты Zapret");
      await this.session.setZapretMode(mode, this.sessionExit.signal);
    }
    this.zapretMode = mode;
  }

  get monitorSource() {
    if (
      !this.sessionExit ||
      this.sessionExit.signal.aborted ||
      this.startedAt === undefined
    )
      return undefined;
    return this.session?.monitor;
  }

  xrayControl() {
    const session = this.session;
    if (
      this.phase !== "connected" ||
      !session?.xrayStatus ||
      !session.xrayBalance
    )
      throw new NetworkError("busy", "Требуется активная сессия Xray");
    return { status: session.xrayStatus, balance: session.xrayBalance };
  }
  get active() {
    return (
      !!this.session ||
      !!this.operation ||
      !!this.stopping ||
      !!this.unblockTraffic
    );
  }
  get running() {
    return (
      !!this.session ||
      !!this.unblockTraffic ||
      (this.phase !== "disconnected" && this.phase !== "error")
    );
  }
  private state(phase: State["phase"], extra: Omit<State, "phase"> = {}) {
    this.phase = phase;
    this.onState({
      phase,
      tunnelRunning:
        !!this.session &&
        !!this.sessionExit &&
        !this.sessionExit.signal.aborted,
      startedAt: this.startedAt,
      engine: this.session?.engine,
      trafficBlocked: !!this.unblockTraffic,
      guardedReconnect: !!this.adapter.guardReplacement,
      switchableIds: [...(this.session?.selector?.ids ?? [])],
      ...extra,
    });
  }
  private async release() {
    if (!this.session) return;
    await this.session.stop();
    this.session = undefined;
    this.sessionExit = undefined;
    this.startedAt = undefined;
  }
  private async remember(config: ConnectionConfig, signal: AbortSignal) {
    signal.throwIfAborted();
    const undo = await this.history?.remember(config);
    if (signal.aborted) {
      await undo?.();
      signal.throwIfAborted();
    }
    this.lastWorking = config;
  }
  private async connect(
    config: ConnectionConfig,
    signal: AbortSignal,
    verify?: VerifyServer,
  ) {
    signal.throwIfAborted();
    const handle = await this.adapter.launch(
      config.binary,
      config.options,
      true,
      signal,
    );
    if (handle.effectiveOptions)
      config = { ...config, options: handle.effectiveOptions };
    this.session = handle;
    const lifetime = new AbortController();
    this.sessionExit = lifetime;
    void handle.done.then(() =>
      lifetime.abort(new NetworkError("crash", "VPN-ядро остановилось")),
    );
    if (signal.aborted) {
      await this.release();
      signal.throwIfAborted();
    }
    const live = AbortSignal.any([signal, lifetime.signal]);
    try {
      if (this.zapretMode !== "off") await this.setZapretMode(this.zapretMode);
      await verify?.(handle, config.options.selectedId, live);
      await this.remember(config, live);
    } catch (error) {
      await this.release();
      throw error;
    }
    this.startedAt = Date.now();
    if (!this.unblockTraffic) this.state("connected");
    void handle.done
      .then(() =>
        this.queue.run(async () => {
          if (this.session !== handle) return;
          await this.release();
          this.state("error", {
            code: "crash",
            message: "VPN-ядро остановилось",
          });
        }),
      )
      .catch(() =>
        this.state("error", {
          code: "startup",
          message: "Не удалось очистить сессию ядра",
        }),
      );
  }

  private async removeGuard() {
    await this.unblockTraffic?.();
    this.unblockTraffic = undefined;
  }

  private async replace(
    previous: ConnectionConfig,
    config: ConnectionConfig,
    signal: AbortSignal,
    verify?: VerifyServer,
    phase = (value: "switching" | "reconnecting" | "connected") =>
      this.state(value),
  ) {
    if (!this.adapter.guardReplacement)
      throw new NetworkError(
        "config",
        "Для замены TUN этого ядра сначала отключите VPN. Работающее подключение сохранено",
      );
    phase("switching");
    this.unblockTraffic = await this.adapter.guardReplacement(signal);
    phase("switching");
    signal.throwIfAborted();
    await this.release();
    phase("switching");
    let rejected: string | undefined;
    try {
      await this.connect(config, signal, verify);
      this.sessionExit?.signal.throwIfAborted();
    } catch (error) {
      signal.throwIfAborted();
      if (this.sessionExit?.signal.aborted) await this.release();
      if (this.session) throw error;
      phase("reconnecting");
      try {
        await this.connect(previous, signal, verify);
        this.sessionExit?.signal.throwIfAborted();
      } catch {
        signal.throwIfAborted();
        throw new NetworkError(
          "rollback",
          "Предыдущий VPN не восстановлен. Временная блокировка трафика действует",
        );
      }
      rejected = scrub(errorMessage(error));
    }
    await this.removeGuard();
    signal.throwIfAborted();
    this.sessionExit?.signal.throwIfAborted();
    phase("connected");
    if (rejected !== undefined)
      throw new NetworkError(
        "config",
        "Изменения отклонены. Предыдущее подключение восстановлено. " +
          rejected,
      );
  }

  start(
    read: () => ConnectionConfig,
    replace = false,
    validate?: (config: ConnectionConfig, signal: AbortSignal) => Promise<void>,
    prepare?: (
      config: ConnectionConfig,
      signal: AbortSignal,
    ) => Promise<ConnectionConfig>,
  ) {
    if (
      this.operation ||
      this.stopping ||
      this.probe ||
      this.unblockTraffic ||
      (this.session && (!replace || this.phase !== "connected"))
    )
      return Promise.reject(
        new NetworkError("busy", "Дождитесь окончания операции"),
      );
    const control = new AbortController();
    this.operation = control;
    return this.queue.run(async () => {
      const previous =
        this.phase === "connected" ? this.lastWorking : undefined;
      try {
        control.signal.throwIfAborted();
        let config = structuredClone(read());
        if (prepare) config = await prepare(config, control.signal);
        if (previous) {
          const change =
            this.adapter.classifyChange?.(previous, config) ?? "config";
          if (change === "none") {
            await this.remember(
              config,
              AbortSignal.any([control.signal, this.sessionExit!.signal]),
            );
            return;
          }
          if (change === "api")
            throw new NetworkError(
              "config",
              "Выберите сервер в списке для применения через Selector",
            );
          if (validate) await validate(config, control.signal);
          else
            await this.adapter.check?.(
              config.binary,
              config.options,
              control.signal,
            );
          if (previous.binary === config.binary && this.session?.applyPolicy) {
            const live = AbortSignal.any([
              control.signal,
              this.sessionExit!.signal,
            ]);
            try {
              const undo = await this.session.applyPolicy(config.options, live);
              if (undo) {
                try {
                  await this.remember(config, live);
                } catch (error) {
                  await undo();
                  throw error;
                }
                this.state("connected");
                return;
              }
            } catch (error) {
              if (error instanceof NetworkError && error.code === "rollback") {
                await this.release();
                this.state("error", {
                  code: "rollback",
                  message: error.message,
                });
              }
              throw error;
            }
          }
          return await this.replace(previous, config, control.signal);
        }
        if (validate) await validate(config, control.signal);
        control.signal.throwIfAborted();
        this.state("connecting");
        await this.release();
        try {
          await this.connect(config, control.signal);
        } catch (error) {
          if (
            !config.options.routing &&
            !control.signal.aborted &&
            !this.session &&
            (await this.history?.restoreSettings())
          )
            throw new NetworkError(
              "config",
              "Подключение не удалось. Восстановлены настройки последней рабочей конфигурации",
            );
          throw error;
        }
      } catch (error) {
        if (
          !control.signal.aborted &&
          this.phase === "switching" &&
          this.sessionExit &&
          !this.sessionExit.signal.aborted &&
          !this.unblockTraffic
        )
          this.state("connected");
        if (!control.signal.aborted && this.phase !== "connected") {
          const code = error instanceof NetworkError ? error.code : "startup";
          this.state("error", { code, message: scrub(errorMessage(error)) });
        }
        throw error;
      } finally {
        this.operation = undefined;
      }
    });
  }

  private liveSelector(id: string, mode: SwitchMode) {
    const selector = this.session?.selector;
    if (!selector?.ids.includes(id)) return;
    if (mode === "force" && (!selector.connections || !selector.closeConnections))
      return;
    return selector;
  }

  switchServer(
    id: string,
    mode: SwitchMode,
    prepare?: SwitchRequest["prepare"],
  ): Promise<void> {
    if (
      this.stopping ||
      (!this.switchQueue && (this.operation || this.phase !== "connected"))
    )
      return Promise.reject(
        new NetworkError("busy", "Дождитесь окончания операции"),
      );
    if (
      id !== this.lastWorking?.options.selectedId &&
      !this.liveSelector(id, mode) &&
      !(prepare && this.adapter.guardReplacement && this.adapter.check)
    )
      return Promise.reject(
        new NetworkError(
          "config",
          "Для такой смены сервера требуется переподключение. Работающее подключение сохранено",
        ),
      );

    return new Promise<void>((resolve, reject) => {
      const request = { id, mode, prepare, resolve, reject };
      if (this.switchQueue) {
        this.switchQueue.pending?.resolve();
        this.switchQueue.pending = request;
        return;
      }
      const batch = { pending: request } as NonNullable<
        CoreManager["switchQueue"]
      >;
      // A background Real delay batch owns the same queue and can take minutes.
      // Abort it before publishing "switching" so it cannot report stale failures.
      void this.probe?.cancel().catch(() => {});
      const control = new AbortController();
      this.operation = control;
      this.switchQueue = batch;
      void this.drainSwitches(batch, control);
    });
  }

  private async drainSwitches(
    batch: NonNullable<CoreManager["switchQueue"]>,
    control: AbortController,
  ) {
    try {
      // Collapse clicks before entering the shared queue. Settings writes may
      // run during this window, while a second network operation cannot start.
      this.reportSwitch(batch.pending!, "queued");
      await sleep(20, undefined, { signal: control.signal });
      while (batch.pending) {
        const settle = await this.queue.run(async () => {
          control.signal.throwIfAborted();
          const next = batch.pending!;
          batch.pending = undefined;
          try {
            await this.switchOnce(next, control.signal);
            return next.resolve;
          } catch (error) {
            return () => next.reject(error);
          }
        });
        settle();
        if (this.phase === "error")
          throw new NetworkError("rollback", "Текущий сервер не подтверждён");
      }
    } catch (error) {
      batch.pending?.reject(control.signal.reason ?? error);
    } finally {
      this.switchQueue = undefined;
      this.operation = undefined;
    }
  }

  private reportSwitch(
    { id, mode }: SwitchRequest,
    stage: ServerSwitch["stage"],
    metrics: ServerSwitch["metrics"] = {
      commandMs: null,
      routeReadyMs: null,
      firstRequestMs: null,
      closedConnections: null,
    },
    extra: Omit<State, "phase" | "serverSwitch"> = {},
  ) {
    const phase =
      stage === "done" || stage === "unchanged" || stage === "failed"
        ? extra.code === "rollback" ||
          !this.sessionExit ||
          this.sessionExit.signal.aborted
          ? "error"
          : "connected"
        : "switching";
    this.state(phase, {
      ...extra,
      serverSwitch: { targetId: id, mode, stage, metrics: { ...metrics } },
    });
  }

  private async switchOnce(request: SwitchRequest, cancel: AbortSignal) {
    const selector = this.liveSelector(request.id, request.mode);
    const lifetime = this.sessionExit?.signal;
    const previous = this.lastWorking;
    if (!previous || !lifetime)
      throw new NetworkError("crash", "VPN-сессия завершилась");
    const signal = AbortSignal.any([cancel, lifetime]);
    const { id, mode } = request;
    const previousId = previous.options.selectedId;
    if (id === previousId) {
      signal.throwIfAborted();
      this.reportSwitch(request, "unchanged");
      return;
    }
    if (!selector) {
      signal.throwIfAborted();
      await this.switchByRestart(request, previous, cancel);
      return;
    }
    const start = performance.now();
    const metrics: ServerSwitch["metrics"] = {
      commandMs: null,
      routeReadyMs: null,
      firstRequestMs: null,
      closedConnections: null,
    };
    const report = (
      stage: ServerSwitch["stage"],
      extra?: Omit<State, "phase">,
    ) => this.reportSwitch(request, stage, metrics, extra);
    const sample = async (required = false) => {
      try {
        return await selector.connections?.(signal);
      } catch (error) {
        signal.throwIfAborted();
        if (required) throw error;
      }
    };
    let mayHaveChanged = false;
    let before: Set<string> | undefined;
    try {
      signal.throwIfAborted();
      report("checking");
      if (mode === "preserve") await selector.verify(id, signal);
      before = await sample(mode === "force");
      report("selecting");
      mayHaveChanged = true;
      const commandStart = performance.now();
      await selector.select(id, signal);
      metrics.commandMs = performance.now() - commandStart;
      if ((await selector.current(signal)) !== id)
        throw Error("Ядро не подтвердило новый выход");
      metrics.routeReadyMs = performance.now() - start;
      report("verifying");
      await selector.verify(null, signal);
      metrics.firstRequestMs = performance.now() - start;
      const next = {
        ...previous,
        options: { ...previous.options, selectedId: id },
      };
      signal.throwIfAborted();
      let closing: Set<string> | undefined;
      if (mode === "force") {
        report("closing");
        const remaining = await sample(true);
        closing = await selector.connections!(signal, id);
        for (const connection of before ?? []) {
          if (remaining?.has(connection)) closing.add(connection);
        }
        await selector.closeConnections!(closing, signal);
        for (const connection of closing) before?.add(connection);
      }
      let after = before && (await sample(mode === "force"));
      // L3 flow deletion can complete on the data plane after DELETE returns.
      for (
        let attempt = 0;
        closing && after && [...closing].some((id) => after!.has(id));
        attempt++
      ) {
        if (attempt === 4)
          throw Error("Ядро не подтвердило завершение прежних соединений");
        await sleep(20, undefined, { signal });
        after = await sample(true);
      }
      if (before && after)
        metrics.closedConnections = [...before].filter(
          (connection) => !after.has(connection),
        ).length;
      signal.throwIfAborted();
      await this.remember(next, signal);
      report("done");
    } catch (error) {
      try {
        if (mayHaveChanged && !signal.aborted) {
          report("rolling-back");
          await selector.select(previousId, signal);
          if ((await selector.current(signal)) !== previousId)
            throw Error("Ядро не подтвердило восстановленный выход");
          const after = before && (await sample());
          if (before && after)
            metrics.closedConnections = [...before].filter(
              (connection) => !after.has(connection),
            ).length;
        }
      } catch {
        if (!signal.aborted) {
          const message =
            "Ядро не подтвердило восстановление предыдущего сервера";
          report("failed", { code: "rollback", message });
          throw new NetworkError("rollback", message);
        }
      }
      signal.throwIfAborted();
      const message = mayHaveChanged
        ? "Переключение не удалось. Предыдущий сервер восстановлен"
        : "Проверка перед переключением не пройдена. Текущий сервер сохранён";
      const code = error instanceof NetworkError ? error.code : "config";
      report("failed", { code, message });
      throw new NetworkError(code, message);
    }
  }

  private async switchByRestart(
    request: SwitchRequest,
    previous: ConnectionConfig,
    signal: AbortSignal,
  ) {
    const start = performance.now();
    const metrics: ServerSwitch["metrics"] = {
      commandMs: null,
      routeReadyMs: null,
      firstRequestMs: null,
      closedConnections: null,
    };
    const report = (
      stage: ServerSwitch["stage"],
      extra?: Omit<State, "phase">,
    ) => this.reportSwitch(request, stage, metrics, extra);
    try {
      if (!request.prepare || !this.adapter.check)
        throw new NetworkError(
          "config",
          "Ядро не поддерживает защищённую замену конфигурации",
        );
      report("checking");
      const config = await request.prepare(signal);
      await this.adapter.check(config.binary, config.options, signal);
      const sampled = await this.session?.selector
        ?.connections?.(signal)
        .catch(() => undefined);
      signal.throwIfAborted();
      await this.replace(
        previous,
        config,
        signal,
        async (handle, id, live) => {
          if (id === request.id) {
            metrics.routeReadyMs = performance.now() - start;
            if (sampled) metrics.closedConnections = sampled.size;
            report("verifying");
          }
          if (handle.selector) await handle.selector.verify(null, live);
          else if ((await handle.measure(id, live)).ms === null)
            throw new NetworkError(
              "config",
              "Нет HTTPS-ответа через проверяемый сервер",
            );
          if (id === request.id)
            metrics.firstRequestMs = performance.now() - start;
        },
        (phase) => {
          if (phase === "switching") report("restarting");
          if (phase === "reconnecting") report("rolling-back");
        },
      );
      signal.throwIfAborted();
      report("done");
    } catch (error) {
      signal.throwIfAborted();
      const code = this.unblockTraffic
        ? "rollback"
        : error instanceof NetworkError
          ? error.code
          : "config";
      report("failed", { code, message: scrub(errorMessage(error)) });
      throw error;
    }
  }

  stop() {
    if (this.stopping) return this.stopping;
    this.operation?.abort(new NetworkError("cancelled", "Операция отменена"));
    void this.probe?.cancel().catch(() => {});
    this.stopping = this.queue.run(async () => {
      this.state("disconnecting");
      try {
        await this.release();
        await this.removeGuard();
        this.lastWorking = undefined;
        this.state("disconnected");
      } catch (error) {
        this.state("error", {
          code: "startup",
          message: scrub(errorMessage(error)),
        });
        throw error;
      } finally {
        this.stopping = undefined;
      }
    });
    return this.stopping;
  }

  get probeIds() {
    return this.phase === "connected" ? this.session?.quality?.ids : undefined;
  }
  ping(
    binary: string,
    profiles: StoredProfile[],
    onResult: (result: Ping) => void,
    probeBinary?: (group: StoredProfile[]) => string,
    plan?: ProbePlan,
  ) {
    const live = plan && this.phase === "connected" ? this.session : undefined;
    if (
      this.operation ||
      this.stopping ||
      (this.active && plan?.settings.delayMethod === "tcp") ||
      (this.active && !live) ||
      this.probe
    )
      return Promise.reject(
        new NetworkError("busy", "Сначала отключите VPN и завершите проверки"),
      );
    const control = new AbortController();
    const pending = this.queue.run(async () => {
      try {
        return await LatencyService.measure(
          profiles,
          live && this.sessionExit
            ? AbortSignal.any([control.signal, this.sessionExit.signal])
            : control.signal,
          async (group) => {
            if (live) {
              if (this.session !== live || this.phase !== "connected")
                throw Error("Сессия завершена");
              return live;
            }
            const options = { profiles: group, selectedId: group[0].id };
            this.session = await this.adapter.launch(
              probeBinary?.(group) ?? binary,
              options,
              false,
              control.signal,
            );
            return this.session;
          },
          () => (live ? Promise.resolve() : this.release()),
          onResult,
          plan,
          live ? undefined : probeBinary,
        );
      } finally {
        this.probe = undefined;
      }
    });
    this.probe = {
      cancel: async () => {
        control.abort();
        await pending;
      },
    };
    return pending;
  }
}
