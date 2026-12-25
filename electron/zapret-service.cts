import { isDeepStrictEqual } from "node:util";
import {
  defaultZapretFilters,
  type ZapretFilters,
} from "../src/shared/api/zapret";
import { testZapretEndpoints } from "./zapret-check.cjs";
import type { ZapretMode, ZapretStatus } from "../src/shared/api/contracts";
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
import { scrub } from "./diagnostics-service.cjs";
import { errorMessage } from "./errors";

const repo = "Flowseal/zapret-discord-youtube";
type Enabled = Exclude<ZapretMode, "off">;
export function zapretRelease(raw: unknown) {
  const invalid = () =>
    Error("GitHub не вернул стабильный ZIP-релиз Flowseal с SHA-256");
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
  const version = raw.tag_name.replace(/^v/, "");
  if (!versionPattern.test(version)) throw invalid();
  const name = "zapret-discord-youtube-" + version + ".zip";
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
  supported: zapretSupported,
  list: installedVersions,
  resources: hasFilterResources,
  test: testZapretEndpoints,
  install: installZip,
  start: startWinws,
  fetch: fetchBytes,
};
type Runtime = Awaited<ReturnType<typeof startWinws>>;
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
    private platform = windows,
  ) {
    this.state = {
      supported: platform.supported,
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
  private requireSupported() {
    if (!this.platform.supported)
      throw Error("Сборка Flowseal доступна на Windows x64");
  }
  check() {
    this.requireSupported();
    if (this.pending) return this.pending;
    this.state.checking = true;
    this.state.updateError = "";
    this.publish();
    this.pending = this.update()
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
  private async update() {
    const [current] = await this.platform.list();
    this.state.installed = current ?? null;
    const signal = this.cancel.signal;
    const metadata = await this.platform.fetch(
      "https://api.github.com/repos/" + repo + "/releases/latest",
      {
        max: 256 * 1024,
        timeout: 10000,
        signal,
        headers: { Accept: "application/vnd.github+json" },
      },
    );
    const asset = zapretRelease(JSON.parse(metadata.body.toString("utf8")));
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
    if (file.body.length !== asset.size) throw Error("Неполный архив Zapret");
    verifyArchive(file.body, asset.hash, "Zapret");
    signal.throwIfAborted();
    await this.platform.install(asset.version, file.body);
    this.state.installed = asset.version;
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
      .then(() =>
        this.serialize(async () => {
          if (this.session !== session) return;
          this.clearCheck();
          this.session = undefined;
          this.state.running = null;
          this.state.mode = "off";
          this.state.error = "Процесс Zapret завершился";
          try {
            await this.routes("off");
          } catch {
            this.state.error +=
              ". Не удалось убрать прямые маршруты. Переподключите VPN";
          }
          this.publish();
        }),
      )
      .catch(() => {});
    return session;
  }
  private async stop() {
    if (this.session) await this.session.runtime.stop();
    this.session = undefined;
    this.state.running = null;
    this.state.mode = "off";
  }
  private async activate(
    mode: Enabled,
    versions: string[],
    filters: ZapretFilters,
  ) {
    let last: unknown = Error("Сначала загрузите релиз Zapret");
    for (const version of versions) {
      try {
        const session = await this.launch(version, mode, filters);
        if (!session.runtime.alive)
          throw Error("Zapret завершился при запуске");
        this.state.running = version;
        this.state.mode = mode;
        if (version !== versions[0])
          this.state.error =
            "Новый релиз не запустился. Используется " + version;
        return;
      } catch (e) {
        last = e;
        await this.stop();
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
    const previous = this.session;
    if (
      (!previous && mode === "off" && !this.state.error) ||
      (previous?.mode === mode &&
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
      if (previous || mode === "off") await this.routes("off");
      await this.stop();
      if (mode !== "off") {
        await this.activate(mode, versions, filters);
        await this.routes(mode);
      }
      if (this.session && !this.session.runtime.alive)
        throw Error("Zapret завершился при применении маршрутов");
      await persist();
    } catch (e) {
      this.state.error = scrub(errorMessage(e));
      try {
        await this.routes("off");
        await this.stop();
        if (previous) {
          await this.activate(
            previous.mode,
            [previous.version],
            previous.filters,
          );
          await this.routes(previous.mode);
        }
      } catch {
        this.state.error +=
          ". Не удалось восстановить предыдущий режим. Проверьте Zapret и переподключите VPN";
      }
      throw Error(this.state.error);
    } finally {
      this.changing = false;
      this.publish();
    }
  }
  cancelUpdate() {
    this.clearCheck();
    this.cancel.abort();
  }
  async shutdown() {
    await this.pending;
    await this.stop();
  }
}
