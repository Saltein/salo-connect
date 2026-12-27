import { isDeepStrictEqual } from "node:util";
import {
  strategies,
  strategyLabel,
  type Strategy,
  defaultRustSettings,
  defaultZapretFilters,
  type ZapretFilters,
} from "../src/shared/api/zapret";
import { testZapretEndpoints } from "./zapret-check.cjs";
import type {
  ZapretEngine,
  ZapretMode,
  ZapretStatus,
} from "../src/shared/api/contracts";
import { fetchBytes } from "./net.cjs";
import { verifyArchive } from "./engine-installer.cjs";
import {
  compareVersions,
  installedVersions,
  hasFilterResources,
  installZip,
  startWinws,
  versionPattern,
  zapretSupported,
} from "./platform/zapret-windows.cjs";
import {
  inspectRust,
  installRust,
  rustResources,
  rustSupported,
  rustVersions,
  startRust,
} from "./platform/zapret-rust.cjs";
import { scrub } from "./diagnostics-service.cjs";
import { errorMessage, NetworkError } from "./errors";

const repositories = {
  flowseal: "Flowseal/zapret-discord-youtube",
  rust: "Sergeydigl3/zapret-discord-youtube-rust",
};
type Enabled = Exclude<ZapretMode, "off">;
export function zapretRelease(
  raw: unknown,
  engine: ZapretEngine = "flowseal",
  platform: string = process.platform,
) {
  const repo = repositories[engine];
  const invalid = () =>
    Error("GitHub не вернул совместимый стабильный релиз Zapret с SHA-256");
  if (
    !raw ||
    typeof raw !== "object" ||
    !("tag_name" in raw) ||
    typeof raw.tag_name !== "string" ||
    !("draft" in raw) ||
    raw.draft !== false ||
    !("prerelease" in raw) ||
    raw.prerelease !== false ||
    !("assets" in raw) ||
    !Array.isArray(raw.assets)
  )
    throw invalid();
  if (
    engine === "rust" &&
    (!raw.tag_name.startsWith("zapret-rust-v") ||
      !["win32", "linux"].includes(platform))
  )
    throw invalid();
  const version =
    engine === "rust"
      ? raw.tag_name.slice("zapret-rust-v".length)
      : raw.tag_name.replace(/^v/, "");
  if (!versionPattern.test(version)) throw invalid();
  const name =
    engine === "flowseal"
      ? "zapret-discord-youtube-" + version + ".zip"
      : platform === "win32"
        ? "zapret-rust-windows-x86_64.exe"
        : "zapret-rust-linux-x86_64";
  const url =
    "https://github.com/" +
    repo +
    "/releases/download/" +
    raw.tag_name +
    "/" +
    name;
  const file = raw.assets.find(
    (a) => a && a.name === name && a.browser_download_url === url,
  );
  if (
    !file ||
    typeof file.digest !== "string" ||
    !/^sha256:[a-f0-9]{64}$/.test(file.digest) ||
    !Number.isSafeInteger(file.size) ||
    file.size < 1 ||
    file.size > 32 * 1024 * 1024
  )
    throw invalid();
  return {
    version,
    url,
    hash: file.digest.slice(7),
    size: file.size as number,
  };
}
const windows = {
  engine: "flowseal" as const,
  supported: zapretSupported,
  list: installedVersions,
  resources: hasFilterResources,
  test: testZapretEndpoints,
  install: installZip,
  start: startWinws,
  fetch: fetchBytes,
};
type Runtime = Omit<Awaited<ReturnType<typeof startWinws>>, "exitDetail"> & {
  readonly exitDetail?: string;
};
type Platform = Omit<typeof windows, "start" | "engine"> & {
  engine?: ZapretEngine;
  inspect?: typeof inspectRust;
  start(
    version: string,
    mode: Enabled,
    filters: ZapretFilters,
  ): Promise<Runtime>;
};
export function zapretPlatform(
  engine: ZapretEngine = process.platform === "win32" ? "flowseal" : "rust",
): Platform {
  return engine === "flowseal"
    ? windows
    : {
        engine,
        supported: rustSupported,
        list: rustVersions,
        inspect: inspectRust,
        resources: rustResources,
        install: installRust,
        start: startRust,
        test: testZapretEndpoints,
        fetch: fetchBytes,
      };
}
type Session = {
  runtime: Runtime;
  version: string;
  mode: Enabled;
  filters: ZapretFilters;
};

export class ZapretService {
  private session?: Session;
  private pending?: Promise<void>;
  private diagnostic?: AbortController;
  private changing = false;
  private cancel = new AbortController();
  readonly state: ZapretStatus;
  constructor(
    private routes: (mode: ZapretMode) => Promise<void>,
    private serialize: (task: () => Promise<void>) => Promise<void>,
    private publish: () => void,
    private platform: Platform = zapretPlatform(),
    private onCrash?: () => void,
  ) {
    this.state = {
      engine: platform.engine ?? "flowseal",
      available: null,
      supported: platform.supported,
      diagnostics: [],
      testing: false,
      lastCheck: null,
      installed: null,
      running: null,
      mode: "off",
      checking: false,
      error: "",
      updateError: "",
    };
  }
  private record(message: string) {
    const rows = this.state.diagnostics ?? [];
    this.state.diagnostics = [
      ...rows.slice(-39),
      { at: Date.now(), message: scrub(message) },
    ];
  }
  private requireSupported() {
    if (!this.platform.supported)
      throw Error("Zapret доступен на Windows и Linux x64");
  }
  async select(engine: ZapretEngine, persist: () => Promise<void>) {
    this.requireSupported();
    if (engine === this.state.engine) {
      await persist();
      this.publish();
      return;
    }
    const next = zapretPlatform(engine);
    if (!next.supported)
      throw Error("Сборка Zapret недоступна на этой платформе");
    if (this.session || this.changing || this.pending)
      throw Error("Дождитесь окончания операции и остановите Zapret");
    this.changing = true;
    try {
      const [installed] = await next.list();
      await persist();
      this.platform = next;
      this.state.engine = engine;
      this.state.rust = undefined;
      this.state.installed = installed ?? null;
      this.state.available = null;
      this.state.lastCheck = null;
      this.state.batch = undefined;
      this.state.diagnostics = [];
      this.state.error = this.state.updateError = "";
    } finally {
      this.changing = false;
    }
    this.publish();
  }
  check(policy: "manual" | "auto" | "notify" = "manual") {
    this.requireSupported();
    if (this.pending) return this.pending;
    if (this.changing) throw Error("Дождитесь окончания операции Zapret");
    this.state.checking = true;
    this.state.updateError = "";
    this.publish();
    this.pending = this.update(policy)
      .catch((e) => {
        this.state.updateError = scrub(errorMessage(e));
      })
      .finally(() => {
        this.pending = undefined;
        this.state.checking = false;
        this.publish();
      });
    return this.pending;
  }
  private async update(policy: "manual" | "auto" | "notify") {
    const engine = this.state.engine;
    const signal = this.cancel.signal;
    const [current] = await this.platform.list();
    signal.throwIfAborted();
    this.state.installed = current ?? null;
    this.state.rust = await this.platform.inspect?.(current);
    this.publish();
    const metadata = await this.platform.fetch(
      "https://api.github.com/repos/" +
        repositories[engine] +
        "/releases/latest",
      {
        max: 256 * 1024,
        timeout: 10000,
        signal,
        headers: { Accept: "application/vnd.github+json" },
      },
    );
    const asset = zapretRelease(
      JSON.parse(metadata.body.toString("utf8")),
      engine,
    );
    this.state.available =
      current && compareVersions(current, asset.version) > 0
        ? null
        : asset.version;
    if (policy === "notify" || (!current && policy !== "manual")) return;
    if (
      current &&
      (compareVersions(current, asset.version) > 0 ||
        (current === asset.version && (await this.platform.resources(current))))
    )
      return;
    const file = await this.platform.fetch(asset.url, {
      max: asset.size,
      timeout: 45000,
      signal,
    });
    if (file.body.length !== asset.size) throw Error("Неполный файл Zapret");
    verifyArchive(file.body, asset.hash, "Zapret");
    await this.serialize(async () => {
      signal.throwIfAborted();
      if (this.session?.version === asset.version)
        throw Error("Для восстановления файлов остановите Zapret");
      await this.platform.install(asset.version, file.body);
      this.state.installed = asset.version;
      this.state.rust = await this.platform.inspect?.(asset.version);
    });
  }
  private batchControl?: AbortController;
  cancelBatch() {
    this.batchControl?.abort();
  }
  // The caller holds the session queue until the original helper is restored.
  async testStrategies(
    input: Strategy[],
    desired: ZapretMode = "both",
    savedFilters = defaultZapretFilters,
  ) {
    this.requireSupported();
    if (this.state.engine === "rust" && !("ttl" in savedFilters))
      savedFilters = defaultRustSettings;
    if (
      !Array.isArray(input) ||
      !input.length ||
      input.length > strategies.length ||
      !input.every((id) => strategies.includes(id)) ||
      new Set(input).size !== input.length
    )
      throw Error("Выберите стратегии из списка");
    const previous = this.session;
    if (this.diagnostic || this.batchControl)
      throw Error("Завершите текущую проверку");
    const mode = previous?.mode ?? (desired === "off" ? "both" : desired);
    const filters = previous?.filters ?? savedFilters;
    const control = new AbortController();
    this.batchControl = control;
    this.changing = true;
    const batch: NonNullable<ZapretStatus["batch"]> = {
      active: true,
      current: "",
      total: input.length,
      rows: [],
    };
    this.state.batch = batch;
    this.clearCheck();
    try {
      const version = previous?.version ?? (await this.platform.list())[0];
      if (control.signal.aborted) return;
      if (!version) throw Error("Сначала загрузите релиз Zapret");
      if (previous) await this.routes("off");
      await this.stop();
      for (const id of input) {
        if (control.signal.aborted) break;
        batch.current = strategyLabel(id);
        this.publish();
        try {
          await this.activate(mode, [version], { ...filters, strategy: id });
          control.signal.throwIfAborted();
          await this.routes(mode);
          control.signal.throwIfAborted();
          const results = await this.platform.test(mode, control.signal);
          if (!this.session?.runtime.alive)
            throw Error("Процесс стратегии завершился");
          if (!control.signal.aborted)
            batch.rows.push({ strategy: id, results, error: "" });
        } catch (e) {
          if (!control.signal.aborted)
            batch.rows.push({
              strategy: id,
              results: [],
              error: scrub(errorMessage(e)),
            });
          if (e instanceof NetworkError && e.code === "cancelled") break;
        } finally {
          try {
            await this.routes("off");
          } finally {
            await this.stop();
          }
        }
      }
    } finally {
      try {
        await this.restore(previous);
      } catch (error) {
        this.state.error =
          "Не удалось восстановить исходную стратегию Zapret. " +
          scrub(errorMessage(error));
        this.record(this.state.error);
        throw Error(this.state.error);
      } finally {
        this.batchControl = undefined;
        this.changing = false;
        batch.active = false;
        batch.current = "";
        this.publish();
      }
    }
  }
  async test() {
    this.requireSupported();
    const session = this.session;
    if (this.changing || this.diagnostic)
      throw Error("Дождитесь окончания операции Zapret");
    if (!session?.runtime.alive) throw Error("Сначала запустите Zapret");
    const control = new AbortController();
    this.diagnostic = control;
    this.state.testing = true;
    this.state.lastCheck = null;
    this.publish();
    try {
      const results = await this.platform.test(session.mode, control.signal);
      if (
        this.session === session &&
        session.runtime.alive &&
        !control.signal.aborted
      )
        this.state.lastCheck = {
          checkedAt: Date.now(),
          version: session.version,
          mode: session.mode,
          results,
        };
    } catch (e) {
      if (!control.signal.aborted) throw e;
    } finally {
      if (this.diagnostic === control) {
        this.diagnostic = undefined;
        this.state.testing = false;
        this.publish();
      }
    }
  }
  private clearCheck() {
    this.diagnostic?.abort();
    this.state.lastCheck = null;
  }
  private async launch(version: string, mode: Enabled, filters: ZapretFilters) {
    const runtime = await this.platform.start(version, mode, filters);
    const session = { version, mode, runtime, filters };
    this.session = session;
    void runtime.done
      .then(() => {
        if (this.session !== session) return;
        // A live quality probe can hold the VPN queue for several minutes.
        if (!this.changing) this.onCrash?.();
        return this.serialize(async () => {
          if (this.session !== session) return;
          this.clearCheck();
          this.session = undefined;
          this.state.running = null;
          this.state.mode = "off";
          this.state.error = runtime.exitDetail || "Процесс Zapret завершился";
          this.record(this.state.error);
          try {
            await this.routes("off");
          } catch {
            this.state.error +=
              ". Не удалось убрать прямые маршруты. Переподключите VPN";
          }
          this.publish();
        });
      })
      .catch(() => {});
    return session;
  }
  private async stop() {
    if (this.session) {
      await this.session.runtime.stop();
      this.record("Процесс Zapret остановлен");
    }
    this.session = undefined;
    this.state.running = null;
    this.state.mode = "off";
  }
  // The old handle may still be alive if the first stop failed.
  private async restore(previous?: Session) {
    try {
      if (this.session !== previous || !previous?.runtime.alive) {
        try {
          await this.routes("off");
        } finally {
          await this.stop();
        }
        if (previous)
          await this.activate(
            previous.mode,
            [previous.version],
            previous.filters,
          );
      }
      if (previous) {
        await this.routes(previous.mode);
        if (!this.session?.runtime.alive)
          throw Error("Процесс Zapret завершился");
      }
    } catch (error) {
      let reason = scrub(errorMessage(error));
      try {
        await this.routes("off");
      } catch {
        reason += ". Не удалось убрать прямые маршруты. Переподключите VPN";
      }
      try {
        await this.stop();
      } catch {
        reason += ". Не удалось остановить процесс Zapret";
      }
      throw Error(reason);
    }
  }
  private async activate(
    mode: Enabled,
    versions: string[],
    filters: ZapretFilters,
  ) {
    let last: unknown = Error("Сначала загрузите релиз Zapret");
    for (const version of versions) {
      try {
        this.record(
          "Запуск " + version + " · " + strategyLabel(filters.strategy),
        );
        this.publish();
        const session = await this.launch(version, mode, filters);
        if (!session.runtime.alive)
          throw Error(
            session.runtime.exitDetail || "Zapret завершился при запуске",
          );
        this.record(
          this.state.engine === "rust" && process.platform === "linux"
            ? "NFQUEUE подключена, правила захвата применены"
            : "WinDivert сообщил о начале захвата",
        );
        this.state.running = version;
        this.state.mode = mode;
        if (version !== versions[0])
          this.state.error =
            "Новый релиз не запустился. Используется " + version;
        return;
      } catch (e) {
        this.record(errorMessage(e));
        last = e;
        await this.stop();
        if (e instanceof NetworkError && e.code === "cancelled") break;
      }
    }
    throw last;
  }
  // The caller holds the shared VPN operation queue for the entire transaction.
  async configure(
    mode: ZapretMode,
    persist: () => Promise<void>,
    filters = defaultZapretFilters,
  ) {
    this.requireSupported();
    if (this.state.engine === "rust" && !("ttl" in filters))
      filters = defaultRustSettings;
    const previous = this.session;
    if (
      (!previous && mode === "off" && !this.state.error) ||
      (previous?.mode === mode &&
        !this.state.error &&
        previous.runtime.alive &&
        isDeepStrictEqual(previous.filters, filters))
    ) {
      await persist();
      this.publish();
      return;
    }
    this.changing = true;
    this.clearCheck();
    this.state.error = "";
    try {
      const versions = mode === "off" ? [] : await this.platform.list();
      if (mode !== "off") this.state.installed = versions[0] ?? null;
      if (previous || mode === "off") await this.routes("off");
      await this.stop();
      if (mode !== "off") {
        await this.activate(mode, versions, filters);
        await this.routes(mode);
      }
      if (this.session && !this.session.runtime.alive)
        throw Error(
          this.session.runtime.exitDetail ||
            "Zapret завершился при применении маршрутов",
        );
      await persist();
    } catch (e) {
      this.state.error = scrub(errorMessage(e));
      try {
        await this.restore(previous);
      } catch (rollback) {
        this.state.error +=
          ". Не удалось восстановить предыдущий режим. " +
          scrub(errorMessage(rollback));
        this.record(this.state.error);
      }
      throw Error(this.state.error);
    } finally {
      this.changing = false;
      this.publish();
    }
  }
  cancelUpdate() {
    this.cancelBatch();
    this.clearCheck();
    this.cancel.abort();
    this.cancel = new AbortController();
  }
  async shutdown() {
    await this.pending;
    await this.stop();
  }
}
