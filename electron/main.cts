import { readZapretFilters } from "../src/shared/api/zapret";
import { readZapretEngine, readZapretMode, validateRustSettings } from "./zapret-routing.cjs";
import { ZapretService, zapretPlatform } from "./zapret-service.cjs";
import { AppInstaller } from "./platform/app-installer.cjs";
import { AppUpdateService } from "./app-update.cjs";
import { loginFlag, registerLoginStart } from "./platform/login-start.cjs";
import {
  qualityDefaults,
  type QualitySample,
  type QualitySettings,
} from "../src/shared/api/quality";
import { readQuality, SmartServerSelector } from "./smart-server-selector.cjs";
import { isDeepStrictEqual } from "node:util";
import { NetworkMonitor } from "./network-monitor.cjs";
import { MonitorStore } from "./monitor-store.cjs";
import { readProfile } from "./profile-routing.cjs";
import { availablePresets, builtin } from "../src/shared/api/routing";
import { previewForCore } from "./routing-preview.cjs";
import { RuleSetManager, requiredSets } from "./rule-set-manager.cjs";
import { parseAwg } from "./awg.cjs";
import { normalizeDestinations, appRule } from "./routing-service.cjs";
import { NetworkError, errorMessage } from "./errors";
import type { Commands, Events } from "../src/shared/api/channels";
import { SettingsService, type StoreData } from "./store.cjs";
import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  safeStorage,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
} from "electron";

import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { parseSubscription, publicProfile } from "./subscription.cjs";
import {
  downloadSubscription,
  replaceSubscription,
} from "./subscription-service.cjs";
import {
  PlatformNetworkService,
  type PrivilegedNetworkService,
  installedApplications,
  listProcesses,
} from "./platform-network-service.cjs";
import { CoreManager } from "./core.cjs";
import { OperationQueue } from "./core-adapter.cjs";
import { LinuxReconnect } from "./platform/linux-reconnect.cjs";
import { CoreRegistry, coreKind } from "./core-registry.cjs";
import { XrayAdapter } from "./xray-adapter.cjs";
import { SingBoxAdapter } from "./sing-box-adapter.cjs";
import {
  ConnectionService,
  SettingsConfigHistory,
} from "./connection-service.cjs";
import { scrub } from "./diagnostics-service.cjs";
let zapret: ZapretService | undefined;
let monitor: NetworkMonitor | undefined;
const queue = new OperationQueue();
let sets: RuleSetManager;
let setControl = new AbortController();
let setTick = false;
async function updateSetsDue() {
  if (setTick || shuttingDown || loadingError || !sets || !store.data.corePath)
    return;
  setTick = true;
  try {
    await mutate(() =>
      sets.due(store.data.ruleSetInterval ?? 24, setControl.signal),
    );
  } catch {
    /* Shutdown or unavailable storage. */
  } finally {
    setTick = false;
  }
}
let refreshControl: AbortController | undefined;
const appName = "salo.connect";
import type { Preferences, Snapshot } from "../src/shared/api/contracts";
let window: BrowserWindow | null,
  tray: Tray | null,
  store: SettingsService,
  core: CoreManager,
  adapter: CoreRegistry,
  network: PrivilegedNetworkService,
  timer: NodeJS.Timeout,
  shuttingDown = false,
  quitting = false,
  loadingError = "",
  updating = false,
  installing = false,
  coreVersion = "",
  state: Snapshot["state"] = { phase: "disconnected" };
const send = <K extends keyof Events>(name: K, value: Events[K]) => {
  if (window && !window.isDestroyed()) window.webContents.send(name, value);
};
const appUpdates = new AppUpdateService(app.getVersion(), publish);
let updateTimer: NodeJS.Timeout | undefined;
let appInstaller: AppInstaller | null = null;
let installOnShutdown = false;
const smart = new SmartServerSelector();
let testing = false,
  testingIds: string[] = [],
  cancelled = false,
  nextBackground = 0;
let backgroundTick: (() => Promise<void>) | undefined;
function publicState(): Snapshot {
  const {
    profiles,
    ruleSets,
    lastWorking: _privateConfig,
    originals: _privateSources,
    ...data
  } = store.data;
  return {
    ...data,
    profiles: profiles.map(publicProfile),
    ruleSets: ruleSets.map(({ remote: _source, ...item }) => item),
    platform: process.platform,
    zapret: zapret?.state,
    appUpdate: appUpdates.state,
    canInstallAppUpdate: !!appInstaller,
    secure: store.secure,
    coreVersion,
    probing: testing,
    testingIds,
    probeIds: core?.probeIds,
    engineProblems,
    engineVersions: versions,
    state,
    updating,
    loadingError,
  };
}
function publish() {
  send("snapshot", publicState());
  updateTrayMenu();
}
function mutate<T>(fn: () => Promise<T>) {
  return queue.run(async () => {
    if (shuttingDown) throw Error("Приложение завершает работу");
    if (loadingError) throw Error(loadingError);
    return fn();
  });
}
function register<K extends keyof Commands>(
  name: K,
  fn: (
    ...args: Parameters<Commands[K]>
  ) => ReturnType<Commands[K]> | Awaited<ReturnType<Commands[K]>>,
) {
  ipcMain.handle(name, async (event, ...args) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== window?.webContents.mainFrame ||
      event.senderFrame?.url !== window?.webContents.getURL()
    )
      throw Error("Неверный IPC отправитель");
    try {
      if (shuttingDown) throw Error("Приложение завершает работу");
      return await fn(...(args as Parameters<Commands[K]>));
    } catch (e) {
      const message = scrub(errorMessage(e));
      throw Error(
        e instanceof NetworkError ? "[" + e.code + "] " + message : message,
      );
    }
  });
}
function active() {
  return core.active;
}
function requireIdle() {
  if (installing) throw Error("Дождитесь установки VPN-ядра");
  if (core.running || core.probe)
    throw Error("Сначала отключите VPN и завершите проверки");
}
function readSimpleRouting(patch: Partial<Preferences>) {
  const result: Partial<Pick<Preferences, "mode" | "apps" | "destinations">> =
    {};
  if ("mode" in patch) {
    if (!patch.mode || !["all", "include", "exclude"].includes(patch.mode))
      throw Error("Некорректный режим");
    result.mode = patch.mode;
  }
  if ("apps" in patch) {
    if (!Array.isArray(patch.apps) || patch.apps.length > 300)
      throw Error("Некорректный список приложений");
    result.apps = patch.apps.map(appRule);
  }
  if ("destinations" in patch)
    result.destinations = normalizeDestinations(patch.destinations);
  return result;
}
async function save(candidate: StoreData) {
  if (loadingError) throw Error(loadingError);
  await store.save(candidate);
  publish();
}
const engineProblems: Partial<Record<"sing-box" | "xray", string>> = {};
const versions: Record<"sing-box" | "xray", string> = {
  "sing-box": "",
  xray: "",
};
async function selectEngine(binary: string) {
  const verified = (await adapter.inspect(binary)).version;
  const kind = coreKind(binary);
  await store.save({
    ...store.data,
    [kind === "xray" ? "xrayPath" : "corePath"]: binary,
  });
  delete engineProblems[kind];
  versions[kind] = verified;
  coreVersion = Object.values(versions).filter(Boolean).join(" · ");
  publish();
  return verified;
}
async function refresh(url: string) {
  requireIdle();
  if (loadingError) throw Error(loadingError);
  if (updating) throw Error("Обновление уже выполняется");
  if (typeof url !== "string" || url.length > 8192 || !url.trim())
    throw Error("Введите HTTPS ссылку подписки");
  updating = true;
  publish();
  try {
    refreshControl = new AbortController();
    const result = await downloadSubscription(
      url.trim(),
      refreshControl.signal,
    );
    return await mutate(async () => {
      const d = structuredClone(store.data);
      requireIdle();
      replaceSubscription(d, url, result);
      await save(d);
      return {
        count: result.profiles.length,
        skipped: result.warnings.length,
        advisory: result.advisory,
      };
    });
  } finally {
    refreshControl = undefined;
    updating = false;
    publish();
  }
}
function schedule() {
  clearInterval(timer);
  timer = setInterval(() => {
    void refreshDue();
    void updateSetsDue();
    void backgroundTick?.().catch(() =>
      send("notice", {
        type: "error",
        text: "Фоновая проверка серверов не завершена",
      }),
    );
  }, 60000);
}
async function refreshDue() {
  const d = store.data;
  if (loadingError || !d.autoRefresh || updating || active() || core.probe)
    return;
  for (const source of [...d.subscriptions]) {
    if (!store.data.autoRefresh || updating || active() || core.probe) break;
    if (
      !store.data.subscriptions.some(
        (s) => s.id === source.id && s.lastUpdate === source.lastUpdate,
      ) ||
      Date.now() - (source.lastUpdate || 0) < d.interval * 60000
    )
      continue;
    try {
      await refresh(source.url);
    } catch (e) {
      send("notice", {
        type: "error",
        text: "Автообновление: " + scrub(errorMessage(e)),
      });
    }
  }
}
function trayIcon(connected: boolean) {
  return path.join(
    app.getAppPath(),
    "electron",
    connected ? "tray-on.png" : "tray-off.png",
  );
}
let trayConnected = false;
function destroyTray() {
  tray?.destroy();
  tray = null;
}
function showWindow() {
  if (!window || quitting || shuttingDown) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
async function connectSelected() {
  if (installing) throw Error("Дождитесь установки VPN-ядра");
  if (loadingError) throw Error(loadingError);
  if (updating) throw Error("Дождитесь обновления");
  if (!coreVersion) throw Error("Выберите VPN-ядро в настройках");
  if (testing) {
    cancelled = true;
    await core.probe?.cancel();
  }
  return network.connect();
}

function updateTrayMenu() {
  if (!tray) return;
  const { profiles, selectedId } = store.data;
  const selected = profiles.find((profile) => profile.id === selectedId);
  const phase = core.phase;
  const connected = state.tunnelRunning === true;
  const canDisconnect = connected || state.trafficBlocked === true;
  if (connected !== trayConnected) {
    tray.setImage(trayIcon(connected));
    trayConnected = connected;
  }
  tray.setToolTip(
    appName +
      " · " +
      (state.trafficBlocked
        ? "Трафик временно защищён"
        : connected
          ? "VPN включён"
          : "VPN выключен"),
  );
  const label = {
    disconnected: "Подключить VPN",
    switching: "Переключение…",
    reconnecting: "Восстановление…",
    error: canDisconnect ? "Отключить VPN и снять защиту" : "Подключить VPN",
    connected: "Отключить VPN",
    connecting: "Подключение…",
    disconnecting: "Отключение…",
  }[phase];
  const canConnect =
    !!selected &&
    !!coreVersion &&
    !loadingError &&
    !updating &&
    !core.probe &&
    !core.running;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: selected?.name.replaceAll("&", "&&") || "Сервер не выбран",
        enabled: false,
      },
      {
        label,
        enabled:
          !shuttingDown &&
          (canConnect || (canDisconnect && phase !== "disconnecting")),
        click: async () => {
          if (shuttingDown || quitting || core.phase !== phase) return;
          try {
            if (canDisconnect) await network.disconnect();
            else await connectSelected();
          } catch (error) {
            dialog.showErrorBox(appName, scrub(errorMessage(error)));
          }
        },
      },
      { type: "separator" },
      { label: `Открыть ${appName}`, click: showWindow },
      { label: "Выйти", click: () => app.quit() },
    ]),
  );
}

function ensureTray() {
  if (tray) return;
  try {
    trayConnected = state.tunnelRunning === true;
    const icon = nativeImage.createFromPath(trayIcon(trayConnected));
    if (icon.isEmpty()) throw Error("Не удалось загрузить значок трея");
    tray = new Tray(icon);
    tray.setToolTip(appName);
    tray.on("click", showWindow);
    updateTrayMenu();
  } catch (error) {
    destroyTray();
    console.warn("Не удалось создать значок трея:", errorMessage(error));
  }
}

function hideToTray() {
  ensureTray();
  if (tray) window?.hide();
  else app.quit();
}
function createWindow() {
  const development = !app.isPackaged && process.env.SALO_DEV === "1";
  window = new BrowserWindow({
    width: 1180,
    height: 840,
    frame: false,
    minWidth: 900,
    minHeight: 650,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#111719" : "#ffffff",
    title: appName,
    icon: path.join(app.getAppPath(), "electron/desktop-icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: development,
    },
  });
  if (development) {
    const contents = window.webContents;
    contents.on("before-input-event", (event, input) => {
      if (
        input.type === "keyDown" &&
        input.control &&
        input.shift &&
        !input.alt &&
        !input.meta &&
        input.code === "KeyI"
      ) {
        event.preventDefault();
        if (!input.isAutoRepeat) contents.toggleDevTools();
      }
    });
  }
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (e) => e.preventDefault());
  window.webContents.session.setPermissionRequestHandler(
    (_wc, _perm, callback) => callback(false),
  );
  void window
    .loadFile(path.join(app.getAppPath(), "dist/index.html"))
    .catch((error: unknown) => {
      if (shuttingDown || quitting || !window) return;
      dialog.showErrorBox(
        appName,
        `Не удалось загрузить интерфейс. ${errorMessage(error)}`,
      );
      app.quit();
    });
  window.once("ready-to-show", () => window?.show());
  window.on("maximize", () => send("window-maximized", true));
  window.on("unmaximize", () => send("window-maximized", false));
  window.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    if (shuttingDown) return;
    if (store.data.closeToTray === true) hideToTray();
    else app.quit();
  });
  window.on("closed", () => {
    window = null;
  });
}
// Source launches before 1.1.0 used the npm package name for Electron's profile.
if (!app.isPackaged && !app.commandLine.hasSwitch("user-data-dir")) {
  const legacyDir = path.join(app.getPath("appData"), "quattro-desktop-client");
  if (
    existsSync(path.join(legacyDir, "settings.json")) &&
    !existsSync(path.join(app.getPath("userData"), "settings.json"))
  ) {
    app.setPath("userData", legacyDir);
    app.setPath("sessionData", legacyDir);
  }
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null);
      const dir = app.getPath("userData");
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      store = new SettingsService(dir, safeStorage);
      try {
        await store.load();
      } catch (e) {
        loadingError = `Настройки не прочитаны: ${scrub(errorMessage(e))}. Файл сохранён без изменений.`;
      }
      nativeTheme.themeSource = store.data.theme === "dark" ? "dark" : "light";
      const reconnect =
        process.platform === "linux" ? new LinuxReconnect() : undefined;
      adapter = new CoreRegistry(
        new SingBoxAdapter(
          dir,
          (line) => send("log", line),
          undefined,
          reconnect,
        ),
        new XrayAdapter(
          (line) => send("log", line),
          reconnect,
          () => monitor?.enabled ?? false,
        ),
      );
      core = new CoreManager(
        adapter,
        queue,
        (next) => {
          state = next;
          publish();
        },
        new SettingsConfigHistory(store),
      );
      try {
        const monitorDir = path.join(dir, "network-monitor");
        await fs.mkdir(monitorDir, { recursive: true, mode: 0o700 });
        monitor = new NetworkMonitor(
          new MonitorStore(path.join(monitorDir, "stats.sqlite")),
          () => core.monitorSource,
          () => {
            if (window?.isVisible()) send("monitor", Date.now());
          },
          async (file) =>
            (await app.getFileIcon(file, { size: "small" })).toDataURL(),
        );
      } catch {
        // An unavailable statistics database must not prevent starting the VPN.
      }
      const helper = new ZapretService(
        (mode) => core.setZapretMode(mode),
        mutate,
        publish,
        zapretPlatform(store.data.zapretEngine),
        () => {
          if (!state.tunnelRunning || !core.probe) return;
          cancelled = true;
          void core.probe.cancel().catch(() => {});
        },
      );
      zapret = helper;
      const currentFilters = () => helper.state.engine === "rust"
        ? store.data.zapretRustSettings : store.data.zapretFilters;
      register("setZapretRustSettings", input => {
        const settings = validateRustSettings(input);
        return mutate(() => {
          if (helper.state.engine !== "rust") throw Error("Сначала выберите Zapret-Rust");
          return helper.configure(
            helper.state.mode,
            () => store.save({ ...store.data, zapretRustSettings: settings }),
            settings,
          );
        });
      });
      register("testZapretStrategies", ids => mutate(() => helper.testStrategies(ids,store.data.zapretMode,currentFilters())));
      register("cancelZapretTests", async () => helper.cancelBatch());
      register("testZapret", () => helper.test());
      register("setZapretFilters", input => {
        const filters = readZapretFilters(input);
        return mutate(() => {
          if (helper.state.engine !== "flowseal") throw Error("Фильтры доступны только для Flowseal");
          return helper.configure(
            helper.state.mode,
            () => store.save({ ...store.data, zapretFilters: filters }),
            filters,
          );
        });
      });
      register("setZapretOptions", async (input, auto) => {
        const engine = readZapretEngine(input);
        if (typeof auto !== "boolean") throw Error("Неверная настройка обновления Zapret");
        await mutate(async () => {
          const changed = helper.state.engine !== engine;
          await helper.select(engine, () => store.save({
            ...store.data, zapretEngine: engine, zapretAutoUpdate: auto,
            ...(changed ? { zapretMode: "off" as const } : {}),
          }));
          if (changed) void helper.check("notify");
        });
      });
      register("checkZapret", () => {
        if (loadingError) throw Error(loadingError);
        return helper.check();
      });
      register("setZapret", input => {
        const mode = readZapretMode(input);
        return mutate(() => helper.configure(
          mode,
          () => store.save({ ...store.data, zapretMode: mode,
            zapretServices: mode === "off" ? store.data.zapretServices : mode }),
          currentFilters(),
        ));
      });
      function networkMonitor() {
        if (!monitor) throw Error("Локальная база Network Monitor недоступна");
        return monitor;
      }
      register("monitorSummary", (days) => networkMonitor().summary(days));
      register("monitorRows", (query) => networkMonitor().page(query));
      register("monitorSettings", (value) => networkMonitor().configure(value));
      register("monitorClear", () => networkMonitor().clear());
      register("monitorClose", (id) => networkMonitor().close(id));
      const resourceDir = path.join(dir, "routing-sets");
      sets = new RuleSetManager(
        resourceDir,
        () => store.data.ruleSets,
        async (item) => {
          const list = store.data.ruleSets.filter((s) => s.id !== item.id);
          await save({ ...store.data, ruleSets: [...list, item] });
        },
        () => store.data.corePath,
        (text) => send("notice", { type: "error", text }),
      );
      await sets.init();
      const connection = new ConnectionService(
        core,
        () => store.data,
        resourceDir,
        sets,
        adapter,
      );
      network = new PlatformNetworkService(
        () => connection.connect(),
        () => {
          cancelled = true;
          return core.stop();
        },
      );
      for (const binary of [store.data.corePath, store.data.xrayPath]) {
        if (binary)
          try {
            versions[coreKind(binary)] = (
              await adapter.inspect(binary)
            ).version;
          } catch (e) {
            engineProblems[coreKind(binary)] = scrub(errorMessage(e));
          }
      }
      coreVersion = Object.values(versions).filter(Boolean).join(" · ");
      function resolveRouting(id: string | null) {
        if (id === null) return null;
        const profile = [
          ...availablePresets(store.data.appliedRouting),
          ...store.data.routingProfiles,
        ].find((p) => p.id === id);
        if (!profile) throw Error("Профиль не найден");
        return readProfile(profile);
      }
      register("exportRouting", async (input) => {
        const profile = readProfile(input);
        const result = await dialog.showSaveDialog(window!, {
          defaultPath: "routing-profile.json",
          filters: [{ name: "JSON", extensions: ["json"] }],
        });
        if (!result.canceled && result.filePath)
          await fs.writeFile(
            result.filePath,
            JSON.stringify(profile, null, 2),
            { mode: 0o600 },
          );
      });
      register("saveRouting", (input) =>
        mutate(async () => {
          const profile = readProfile(input);
          if (builtin(profile.id))
            throw Error("Создайте копию встроенного профиля");
          const list = store.data.routingProfiles.filter(
            (p) => p.id !== profile.id,
          );
          if (list.length >= 128) throw Error("Лимит профилей — 128");
          profile.modifiedAt = new Date().toISOString();
          await save({ ...store.data, routingProfiles: [...list, profile] });
          return profile;
        }),
      );
      register("deleteRouting", (id) =>
        mutate(async () => {
          if (
            typeof id !== "string" ||
            builtin(id) ||
            store.data.appliedRouting?.id === id
          )
            throw Error("Нельзя удалить встроенный или применённый профиль");
          resolveRouting(id);
          await save({
            ...store.data,
            routingProfiles: store.data.routingProfiles.filter(
              (p) => p.id !== id,
            ),
          });
        }),
      );
      register("previewRouting", async (input) => {
        const profile = readProfile(input);
        const c = connection.config(profile);
        c.options.ruleSetFiles = {
          ...sets.preview(profile),
          ...c.options.ruleSetFiles,
        };
        return previewForCore(c.options, store.data.coreChoice ?? "auto", {
          "sing-box": store.data.corePath,
          xray: store.data.xrayPath ?? "",
        });
      });
      register("applyRouting", async (id) => {
        if (id !== null && typeof id !== "string")
          throw Error("Некорректный ID профиля");
        // While idle, the simple rules can be edited before the next connect.
        if (
          id === null &&
          (core.phase !== "connected" || !store.data.appliedRouting)
        ) {
          return mutate(async () => {
            if (core.phase !== "connected" || store.data.appliedRouting)
              requireIdle();
            if (
              store.data.routingEditor !== "simple" ||
              store.data.appliedRouting
            )
              await save({
                ...store.data,
                routingEditor: "simple",
                appliedRouting: null,
              });
          });
        }
        if (
          !coreVersion ||
          loadingError ||
          installing ||
          updating ||
          core.probe
        )
          throw Error("Требуется готовое ядро и завершённое обновление");
        if (core.phase === "connected") {
          await connection.apply(
            () => resolveRouting(id),
            (c, signal) => adapter.check(c.binary, c.options, signal),
          );
          publish();
        } else
          await mutate(async () => {
            requireIdle();
            const profile = resolveRouting(id);
            const c = await connection.prepare(profile, setControl.signal);
            await adapter.check(c.binary, c.options);
            await save({
              ...store.data,
              routingEditor: "advanced",
              appliedRouting: profile,
            });
          });
      });
      register("setCatalog", () => sets.catalog());
      register("refreshCatalog", () =>
        mutate(() => sets.refreshCatalog(setControl.signal)),
      );
      register("addRuleSource", (source) =>
        mutate(async () => {
          const { remote: _source, ...item } = await sets.add(
            source,
            setControl.signal,
          );
          return item;
        }),
      );
      register("updateRuleSet", (id) =>
        mutate(async () => {
          if (typeof id !== "string" || id.length > 180)
            throw Error("Некорректный ID");
          await sets.update(
            id,
            setControl.signal,
            store.data.ruleSets.some((s) => s.id === id),
          );
        }),
      );
      register("setRuleInterval", (hours) =>
        mutate(async () => {
          if (![0, 1, 6, 12, 24, 72, 168].includes(hours))
            throw Error("Недопустимый интервал");
          await save({ ...store.data, ruleSetInterval: hours });
        }),
      );
      register("rollbackRuleSet", (id) => mutate(() => sets.rollback(id)));
      register("removeRuleSet", (id) =>
        mutate(async () => {
          if (
            typeof id !== "string" ||
            !store.data.ruleSets.some((s) => s.id === id)
          )
            throw Error("Набор не найден");
          if (
            [...store.data.routingProfiles, store.data.appliedRouting].some(
              (p) =>
                p &&
                requiredSets({
                  ...p,
                  rules: p.rules.map((r) => ({ ...r, enabled: true })),
                }).has(id),
            )
          )
            throw Error("Сначала удалите ссылки на набор из профилей");
          await save({
            ...store.data,
            ruleSets: store.data.ruleSets.filter((s) => s.id !== id),
          });
        }),
      );
      register("importRuleSet", async () => {
        const r = await dialog.showOpenDialog(window!, {
          properties: ["openFile"],
          filters: [{ name: "Sing-box rule-set", extensions: ["json", "srs"] }],
        });
        if (r.canceled) return null;
        return mutate(() => sets.importFile(r.filePaths[0]));
      });
      appInstaller = AppInstaller.detect(app.isPackaged);
      register("checkAppUpdate", (...args) => {
        if (args.length) throw Error("Лишние параметры проверки");
        return appUpdates.check();
      });
      register("installAppUpdate", (...args) => {
        const [version] = args;
        if (args.length !== 1 || typeof version !== "string" || !appInstaller)
          throw Error("Установка доступна в упакованном приложении");
        const installer = appInstaller;
        return appUpdates.install(version, async () => {
          await installer.download(version);
          if (shuttingDown) return;
          installOnShutdown = true;
          app.quit();
        });
      });
      register("get", () => publicState());
      register("window-minimize", () => window?.minimize());
      register("window-toggle-maximize", () => {
        if (window?.isMaximized()) window.unmaximize();
        else window?.maximize();
      });
      register("window-close", () => window?.close());
      register("window-is-maximized", () => window?.isMaximized() ?? false);
      register("refresh", (url) => refresh(url));
      register("removeSubscription", (id) =>
        mutate(async () => {
          requireIdle();
          if (updating) throw Error("Дождитесь обновления");
          const d = structuredClone(store.data);
          d.subscriptions = d.subscriptions.filter((s) => s.id !== id);
          d.profiles = d.profiles.filter((p) => p.sourceId !== id);
          d.url = d.subscriptions.at(-1)?.url ?? "";
          if (!d.profiles.some((p) => p.id === d.selectedId))
            d.selectedId = d.profiles[0]?.id ?? "";
          await save(d);
        }),
      );
      register("importAwg", async () => {
        requireIdle();
        const file = await dialog.showOpenDialog(window!, {
          properties: ["openFile"],
          filters: [{ name: "AmneziaWG", extensions: ["conf"] }],
        });
        if (file.canceled) return null;
        return mutate(async () => {
          requireIdle();
          const source = file.filePaths[0];
          if ((await fs.stat(source)).size > 131072)
            throw Error("Файл слишком большой");
          const profile = parseAwg(
            await fs.readFile(source, "utf8"),
            path.basename(source, path.extname(source)),
          );
          const d = structuredClone(store.data);
          d.profiles = [
            ...d.profiles.filter((p) => p.id !== profile.id),
            profile,
          ];
          if (!d.selectedId) d.selectedId = profile.id;
          await save(d);
          return profile.name;
        });
      });
      register("import", (text) =>
        mutate(async () => {
          requireIdle();
          if (typeof text !== "string") throw Error("Некорректные данные");
          const r = parseSubscription(text);
          const d = structuredClone(store.data);
          if (r.original) (d.originals ??= {})[r.original.id] = r.original.text;
          const incoming = new Set(r.profiles.map((p) => p.id));
          d.profiles = [
            ...d.profiles.filter((p) => !incoming.has(p.id)),
            ...r.profiles,
          ];
          if (!d.selectedId) d.selectedId = r.profiles[0].id;
          await save(d);
          return {
            count: r.profiles.length,
            skipped: r.warnings.length,
            advisory: r.advisory,
          };
        }),
      );
      async function selectServer(
        id: string,
        mode: import("../src/shared/api/contracts").SwitchMode = "preserve",
      ) {
        if (
          typeof id !== "string" ||
          !["preserve", "new-connections", "force"].includes(mode)
        )
          throw Error("Некорректный запрос переключения сервера");
        if (loadingError) throw Error(loadingError);
        if (updating || installing)
          throw Error("Дождитесь окончания обновления");
        if (core.running) return connection.switchServer(id, mode);
        return mutate(async () => {
          requireIdle();
          if (!store.data.profiles.some((p) => p.id === id))
            throw Error("Сервер не найден");
          await save({ ...store.data, selectedId: id });
        });
      }
      register("select", async (id, mode) => {
        await selectServer(id, mode);
        smart.changed();
      });
      register("settings", async (patch) => {
        if (!patch || typeof patch !== "object" || Array.isArray(patch))
          throw Error("Некорректные настройки");
        if ("coreChoice" in patch) {
          const choice = patch.coreChoice;
          if (
            Object.keys(patch).length !== 1 ||
            !choice ||
            !["auto", "sing-box", "xray"].includes(choice)
          )
            throw Error("Выберите одно из доступных ядер");
          if (updating || installing || loadingError)
            throw Error("Настройки ядра сейчас недоступны");
          if (core.running) {
            await connection.changeCore(choice);
            publish();
            return;
          }
          return mutate(async () => {
            requireIdle();
            const d = store.data;
            if (
              d.selectedId &&
              (choice === "xray"
                ? d.xrayPath
                : choice === "sing-box"
                  ? d.corePath
                  : d.xrayPath || d.corePath)
            )
              await connection.resolve(
                connection.config(),
                setControl.signal,
                choice,
              );
            await save({ ...store.data, coreChoice: choice });
          });
        }
        const simple = readSimpleRouting(patch);
        const routingKeys = Object.keys(simple);
        if (routingKeys.length && core.running) {
          if (loadingError) throw Error(loadingError);
          if (
            installing ||
            updating ||
            Object.keys(patch).length !== routingKeys.length
          )
            throw Error(
              "Примените сетевые настройки отдельно после обновления",
            );
          await connection.applySimple(simple);
          publish();
          return;
        }
        return mutate(async () => {
          if ("closeToTray" in patch && typeof patch.closeToTray !== "boolean")
            throw Error("Некорректная настройка сворачивания в трей");
          if (
            "theme" in patch &&
            !["light", "dark"].includes(patch.theme ?? "")
          )
            throw Error("Некорректная тема оформления");
          const d = { ...structuredClone(store.data), ...simple };
          if ("routingEditor" in patch) {
            if (
              patch.routingEditor !== "advanced" &&
              patch.routingEditor !== "simple"
            )
              throw Error("Некорректный режим настроек маршрутизации");
            if (patch.routingEditor === "simple" && d.appliedRouting)
              throw Error("Переключите действующий профиль в простой режим");
            d.routingEditor = patch.routingEditor;
          }
          if (routingKeys.length) requireIdle();
          if ("autoRefresh" in patch) {
            if (typeof patch.autoRefresh !== "boolean")
              throw Error("Некорректная настройка автообновления");
            d.autoRefresh = patch.autoRefresh;
          }
          if ("interval" in patch) {
            if (
              !patch.interval ||
              ![60, 180, 360, 720, 1440].includes(patch.interval)
            )
              throw Error("Некорректный интервал");
            d.interval = patch.interval;
          }
          for (const key of [
            "showFolderTags",
            "startAtLogin",
            "vpnAtLogin",
          ] as const) {
            if (!(key in patch)) continue;
            if (typeof patch[key] !== "boolean")
              throw Error("Некорректный переключатель настроек");
            d[key] = patch[key];
          }
          if (!d.startAtLogin) d.vpnAtLogin = false;
          if ("showQualityDetails" in patch) {
            if (typeof patch.showQualityDetails !== "boolean")
              throw Error("Некорректная настройка подробностей проверки");
            d.showQualityDetails = patch.showQualityDetails;
          }
          if (typeof patch.closeToTray === "boolean")
            d.closeToTray = patch.closeToTray;
          if (patch.theme) d.theme = patch.theme;
          const oldStart = store.data.startAtLogin === true;
          const changed = oldStart !== (d.startAtLogin === true);
          if (changed) await registerLoginStart(d.startAtLogin === true);
          try {
            await save(d);
          } catch (error) {
            if (changed) await registerLoginStart(oldStart);
            throw error;
          }
          if ("theme" in patch) nativeTheme.themeSource = d.theme;
        });
      });
      register("pick-apps", async () => {
        const r = await dialog.showOpenDialog(window!, {
          title: "Исполняемые файлы",
          properties: ["openFile", "multiSelections"],
          filters:
            process.platform === "win32"
              ? [{ name: "Приложения", extensions: ["exe"] }]
              : undefined,
        });
        if (r.canceled) return [];
        return Promise.all(
          r.filePaths.map(async (p) => ({
            kind: "path",
            value: await fs.realpath(p),
          })),
        );
      });
      register("installedApplications", installedApplications);
      register("processes", listProcesses);
      register("install-core", async (variant) => {
        if (variant !== undefined && variant !== "awg" && variant !== "xray")
          throw Error("Неизвестный вариант ядра");
        requireIdle();
        installing = true;
        try {
          return await mutate(async () =>
            selectEngine(await network.installCore(variant)),
          );
        } finally {
          installing = false;
          updateTrayMenu();
        }
      });
      register("choose-core", async (kind = "sing-box") => {
        if (kind !== "sing-box" && kind !== "xray")
          throw Error("Неизвестное ядро");
        requireIdle();
        const r = await dialog.showOpenDialog(window!, {
          title: "Выберите официальный " + kind,
          properties: ["openFile"],
          filters:
            process.platform === "win32"
              ? [{ name: "Исполняемый файл", extensions: ["exe"] }]
              : undefined,
        });
        if (r.canceled) return null;
        return mutate(async () => {
          requireIdle();
          const p = await fs.realpath(r.filePaths[0]);
          if (
            path.basename(p).toLowerCase() !==
            kind + (process.platform === "win32" ? ".exe" : "")
          )
            throw Error("Выберите файл " + kind + " из официального релиза");
          return selectEngine(p);
        });
      });
      register("xrayStatus", () => mutate(() => core.xrayControl().status()));
      register("xrayBalance", (pool, target) => {
        if (
          typeof pool !== "string" ||
          pool.length > 160 ||
          (target !== null &&
            (typeof target !== "string" || target.length > 200))
        )
          throw Error("Некорректный балансировщик или тег выхода");
        return mutate(() => core.xrayControl().balance(pool, target));
      });
      register("connect", connectSelected);
      register("disconnect", () => network.disconnect());
      const resources = (q: QualitySettings) => [
        q.delayMethod,
        q.httpsUrl,
        q.httpUrl,
        q.services,
        q.downloadUrl,
      ];
      register("qualitySettings", (input) =>
        mutate(async () => {
          const d = store.data;
          const q = readQuality(
            input,
            new Set(d.profiles.map((p) => p.id)),
            d.quality?.groups.map((g) => g.name),
          );
          const sameResources = isDeepStrictEqual(
            resources(q),
            resources(d.quality ?? qualityDefaults),
          );
          await save({
            ...d,
            quality: q,
            qualityHistory: sameResources ? d.qualityHistory : {},
          });
          nextBackground = 0;
        }),
      );
      async function testServers(
        scope?: string | string[],
        speed = false,
        background = false,
      ) {
        if (
          typeof speed !== "boolean" ||
          (scope !== undefined &&
            typeof scope !== "string" &&
            !Array.isArray(scope))
        )
          throw Error("Некорректный запрос проверки");
        if (testing || installing || updating || loadingError || shuttingDown)
          throw Error("Проверка сейчас недоступна");
        const sessionStart = state.startedAt;
        const d = store.data,
          q = d.quality ?? qualityDefaults;
        const ids =
          scope === undefined
            ? d.profiles.map((p) => p.id)
            : typeof scope === "string"
              ? [scope]
              : scope;
        const allowed = new Set(core.probeIds ?? d.profiles.map((p) => p.id));
        if (
          !ids.length ||
          ids.length > d.profiles.length ||
          ids.some((id) => !allowed.has(id))
        )
          throw Error("Список содержит недоступный для проверки выход");
        if (speed && q.delayMethod === "tcp")
          throw Error("Для теста загрузки выберите Real delay");
        if (speed && (!q.downloadUrl || ids.length !== 1))
          throw Error("Для теста загрузки выберите один сервер и HTTPS-ресурс");
        const requested = new Set(ids);
        const profiles = d.profiles.filter((p) => requested.has(p.id));
        const samples: QualitySample[] = [];
        testing = true;
        testingIds = profiles.map((profile) => profile.id);
        cancelled = false;
        publish();
        try {
          const results = await core.ping(
            d.corePath,
            profiles,
            (r) => {
              send("ping-result", r);
            },
            (group) => {
              const xray =
                d.coreChoice === "xray" ||
                (d.coreChoice !== "sing-box" &&
                  (!d.corePath || group.some((p) => p.nativeXray)));
              const binary = xray ? d.xrayPath : d.corePath;
              if (!binary) throw Error("Выберите VPN-ядро в настройках");
              return binary;
            },
            {
              settings: q,
              speed,
              delayOnly: !speed && !d.showQualityDetails && q.mode === "Off" && !q.services.length,
              onSample: (r) => samples.push(r),
            },
          );
          if (samples.length && !shuttingDown)
            await mutate(async () => {
              const latest = store.data;
              if (
                !isDeepStrictEqual(
                  resources(q),
                  resources(latest.quality ?? qualityDefaults),
                )
              )
                return;
              const history = { ...latest.qualityHistory };
              for (const row of samples)
                history[row.id] = [...(history[row.id] ?? []).slice(-23), row];
              await save({ ...latest, qualityHistory: history });
            });
          const current = store.data;
          const configured = q.groups.find((g) => g.name === q.group);
          const pool = [...allowed].filter(
            (id) =>
              (!configured || configured.ids.includes(id)) &&
              (!state.tunnelRunning ||
                id === d.selectedId ||
                state.guardedReconnect ||
                state.switchableIds?.includes(id)),
          );
          const completed = new Set(samples.map((s) => s.id));
          if (
            !cancelled &&
            !shuttingDown &&
            state.phase !== "switching" &&
            sessionStart === state.startedAt &&
            current.selectedId === d.selectedId &&
            isDeepStrictEqual(current.quality, q) &&
            pool.every((id) => completed.has(id))
          ) {
            await smart.apply(
              pool,
              current.selectedId,
              current.qualityHistory ?? {},
              q,
              selectServer,
            );
          }
          return results;
        } finally {
          testing = false;
          testingIds = [];
          if (background || scope === undefined)
            nextBackground = Date.now() + q.intervalMinutes * 60000;
          publish();
        }
      }
      register("ping", (ids, speed) => testServers(ids, speed));
      register("cancel-ping", async () => {
        cancelled = true;
        await core.probe?.cancel();
      });
      backgroundTick = async () => {
        const d = store.data,
          q = d.quality ?? qualityDefaults;
        if (
          (!q.background && q.mode === "Off") ||
          Date.now() < nextBackground ||
          testing ||
          updating ||
          installing ||
          (q.delayMethod === "tcp" ? core.active : !coreVersion) ||
          loadingError ||
          shuttingDown ||
          (core.active && core.phase !== "connected")
        )
          return;
        const ids = (core.probeIds ?? d.profiles.map((p) => p.id)).filter(
          (id) =>
            !q.group ||
            q.groups.find((g) => g.name === q.group)?.ids.includes(id),
        );
        if (
          ids.length &&
          ids.some(
            (id) =>
              Date.now() - (d.qualityHistory?.[id]?.at(-1)?.at ?? 0) >=
              q.intervalMinutes * 60000,
          )
        )
          await testServers(ids, false, true);
      };
      register("open-releases", (kind = "sing-box") => {
        if (kind !== "sing-box" && kind !== "xray")
          throw Error("Неизвестное ядро");
        return shell.openExternal(
          kind === "xray"
            ? "https://github.com/XTLS/Xray-core/releases/tag/v26.11.9"
            : "https://github.com/SagerNet/sing-box/releases",
        );
      });
      register("open-data", () => shell.openPath(dir));
      register("clear", () =>
        mutate(async () => {
          requireIdle();
          if (updating) throw Error("Дождитесь обновления");
          const custom = store.data.profiles.filter(
            (profile) => !profile.sourceId,
          );
          const d = {
            ...store.data,
            url: "",
            subscriptions: [],
            profiles: custom,
            selectedId: custom.some((p) => p.id === store.data.selectedId)
              ? store.data.selectedId
              : (custom[0]?.id ?? ""),
            warnings: [],
            info: {},
            lastUpdate: null,
            format: "",
          };
          await save(d);
        }),
      );
      createWindow();
      ensureTray();
      void appUpdates.check();
      updateTimer = setInterval(() => {
        if (!shuttingDown) void appUpdates.check();
      }, 60 * 60 * 1000);
      schedule();
      if (!loadingError && helper.state.supported) {
        const check = helper.check(store.data.zapretAutoUpdate ? "auto" : "notify");
        const desired = store.data.zapretMode;
        if (desired && desired !== "off") {
          void check.then(() => mutate(async () => {
            if (store.data.zapretMode === desired && !helper.state.running)
              await helper.configure(desired, async () => {}, currentFilters());
          })).catch(() => {});
        }
      }
      if (
        !shuttingDown &&
        process.argv.includes(loginFlag) &&
        !loadingError &&
        store.data.startAtLogin === true &&
        store.data.vpnAtLogin === true
      ) {
        try {
          await connectSelected();
        } catch (e) {
          dialog.showErrorBox("Автоподключение VPN", scrub(errorMessage(e)));
        }
      }
      void refreshDue();
    })
    .catch((e) => {
      dialog.showErrorBox(appName, scrub(errorMessage(e)));
      app.quit();
    });
}
app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => {
  clearInterval(updateTimer);
  monitor?.stop();
  destroyTray();
});
app.on("before-quit", (e) => {
  if (!core || quitting) return;
  e.preventDefault();
  if (shuttingDown) return;
  shuttingDown = true;
  updateTrayMenu();
  clearInterval(timer);
  setControl.abort();
  refreshControl?.abort();
  zapret?.cancelUpdate();
  core
    .stop()
    .then(() => zapret?.shutdown())
    .then(() => {
      if (installOnShutdown) {
        installOnShutdown = false;
        appInstaller!.launch();
        quitting = true;
      } else {
        quitting = true;
        app.quit();
      }
    })
    .catch((e) => {
      if (appUpdates.state.phase === "installing") appUpdates.failInstall();
      installOnShutdown = false;
      shuttingDown = false;
      setControl = new AbortController();
      updateTrayMenu();
      schedule();
      showWindow();
      dialog.showErrorBox(
        appName,
        `Не удалось завершить работу приложения. ${scrub(errorMessage(e))}`,
      );
    });
});
