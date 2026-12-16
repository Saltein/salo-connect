import { errorMessage } from "./errors";
import type { Commands, Events } from "../src/shared/api/channels";
import { Store } from "./store.cjs";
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
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parseSubscription, publicProfile } from "./subscription.cjs";
import { downloadSubscription } from "./net.cjs";
import { Core, version, scrub } from "./core.cjs";
const exec = promisify(execFile);
const appName = "salo.connect";
import type { Snapshot, AppRule } from "../src/shared/api/contracts";
let window: BrowserWindow | null,
  tray: Tray | null,
  store: Store,
  core: Core,
  timer: NodeJS.Timeout,
  shuttingDown = false,
  quitting = false,
  loadingError = "",
  updating = false,
  coreVersion = "",
  state: Snapshot["state"] = { phase: "idle" },
  queue: Promise<unknown> = Promise.resolve();
const send = <K extends keyof Events>(name: K, value: Events[K]) => {
  if (window && !window.isDestroyed()) window.webContents.send(name, value);
};
function publicState(): Snapshot {
  const { profiles, ...data } = store.data;
  return {
    ...data,
    profiles: profiles.map(publicProfile),
    platform: process.platform,
    secure: store.secure,
    coreVersion,
    state,
    updating,
    loadingError,
  };
}
function publish() {
  send("snapshot", publicState());
}
function mutate<T>(fn: () => Promise<T>) {
  const next = queue.then(() => {
    if (loadingError) throw Error(loadingError);
    return fn();
  });
  queue = next.catch(() => {});
  return next;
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
      event.senderFrame?.url !== window?.webContents.getURL()
    )
      throw Error("Неверный IPC отправитель");
    try {
      return await fn(...(args as Parameters<Commands[K]>));
    } catch (e) {
      throw Error(scrub(errorMessage(e)));
    }
  });
}
function active() {
  return (
    ["connecting", "connected", "disconnecting"].includes(core.phase) ||
    !!core.current
  );
}
function requireIdle() {
  if (active() || core.probe)
    throw Error("Сначала отключите VPN и завершите проверки");
}
async function save() {
  if (loadingError) throw Error(loadingError);
  await store.save();
  publish();
}
async function refresh(url = store.data.url) {
  requireIdle();
  if (loadingError) throw Error(loadingError);
  if (updating) throw Error("Обновление уже выполняется");
  if (typeof url !== "string" || url.length > 8192 || !url.trim())
    throw Error("Введите HTTPS ссылку подписки");
  updating = true;
  publish();
  try {
    const result = await downloadSubscription(url.trim());
    return await mutate(async () => {
      const d = store.data;
      d.url = url.trim();
      d.profiles = result.profiles;
      d.warnings = result.warnings;
      d.format = result.format;
      d.info = result.info;
      d.lastUpdate = Date.now();
      if (!d.profiles.some((p) => p.id === d.selectedId))
        d.selectedId = d.profiles[0].id;
      await save();
      return { count: d.profiles.length, skipped: d.warnings.length };
    });
  } finally {
    updating = false;
    publish();
  }
}
function schedule() {
  clearInterval(timer);
  timer = setInterval(() => {
    const d = store.data;
    if (
      d.autoRefresh &&
      d.url &&
      !active() &&
      !core.probe &&
      !updating &&
      Date.now() - (d.lastUpdate || 0) >= d.interval * 60000
    )
      refresh().catch((e) =>
        send("notice", {
          type: "error",
          text: `Автообновление: ${scrub(errorMessage(e))}`,
        }),
      );
  }, 60000);
}
async function listProcesses() {
  if (process.platform === "win32") {
    const { stdout } = await exec(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-Process | ForEach-Object { if ($_.Path) { $_.Path } }",
      ],
      { windowsHide: true, timeout: 10000, maxBuffer: 2 * 1024 * 1024 },
    );
    return [
      ...new Set(
        stdout
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter((x) => /^[a-z]:\\/i.test(x)),
      ),
    ].sort();
  }
  if (process.platform === "linux") {
    const pids = (await fs.readdir("/proc")).filter((x) => /^\d+$/.test(x));
    const result = await Promise.all(
      pids.map((x) => fs.readlink(`/proc/${x}/exe`).catch(() => "")),
    );
    return [
      ...new Set(
        result.filter((x) => x.startsWith("/") && !x.endsWith(" (deleted)")),
      ),
    ].sort();
  }
  return [];
}
function appRule(a: AppRule) {
  if (
    !a ||
    !["path", "name"].includes(a.kind) ||
    typeof a.value !== "string" ||
    a.value.length > 1024 ||
    !a.value.trim() ||
    /[\u0000-\u001f]/.test(a.value)
  )
    throw Error("Некорректное приложение");
  const value = a.value.trim();
  if (a.kind === "path" && !path.isAbsolute(value))
    throw Error("Требуется абсолютный путь");
  if (a.kind === "name" && /[\\/]/.test(value))
    throw Error("Введите только имя процесса");
  return { kind: a.kind, value };
}
function destroyTray() {
  tray?.destroy();
  tray = null;
}
function showWindow() {
  if (!window || quitting || shuttingDown) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  destroyTray();
}
function hideToTray() {
  try {
    if (!tray) {
      const icon = nativeImage.createFromPath(
        path.join(app.getAppPath(), "electron/tray.png"),
      );
      if (icon.isEmpty()) throw Error("Не удалось загрузить значок трея");
      tray = new Tray(icon);
      tray.setToolTip(appName);
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: `Открыть ${appName}`, click: showWindow },
          { label: "Выйти", click: () => app.quit() },
        ]),
      );
      tray.on("click", showWindow);
    }
    window?.hide();
  } catch (e) {
    destroyTray();
    console.warn("Не удалось свернуть приложение в трей:", errorMessage(e));
    app.quit();
  }
}
function createWindow() {
  window = new BrowserWindow({
    width: 1180,
    height: 840,
    minWidth: 900,
    minHeight: 650,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#111719" : "#ffffff",
    title: appName,
    icon: path.join(app.getAppPath(), "electron/icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (e) => e.preventDefault());
  window.webContents.session.setPermissionRequestHandler(
    (_wc, _perm, callback) => callback(false),
  );
  window.loadFile(path.join(app.getAppPath(), "dist/index.html"));
  window.once("ready-to-show", () => window?.show());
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
      store = new Store(dir, safeStorage);
      try {
        await store.load();
      } catch (e) {
        loadingError = `Настройки не прочитаны: ${scrub(errorMessage(e))}. Файл сохранён без изменений.`;
      }
      nativeTheme.themeSource = store.data.theme === "dark" ? "dark" : "light";
      core = new Core(
        dir,
        (s) => {
          state = s;
          publish();
        },
        (line) => send("log", line),
      );
      if (store.data.corePath)
        try {
          coreVersion = await version(store.data.corePath);
        } catch {}
      register("get", () => publicState());
      register("refresh", (url) => refresh(url));
      register("import", (text) =>
        mutate(async () => {
          requireIdle();
          if (typeof text !== "string") throw Error("Некорректные данные");
          const r = parseSubscription(text);
          const d = store.data;
          d.profiles = r.profiles;
          d.warnings = r.warnings;
          d.format = r.format;
          d.info = {};
          d.selectedId = r.profiles[0].id;
          d.lastUpdate = Date.now();
          d.url = "";
          await save();
          return { count: r.profiles.length, skipped: r.warnings.length };
        }),
      );
      register("select", (id) =>
        mutate(async () => {
          requireIdle();
          if (!store.data.profiles.some((p) => p.id === id))
            throw Error("Сервер не найден");
          store.data.selectedId = id;
          await save();
        }),
      );
      register("settings", (patch) =>
        mutate(async () => {
          if (!patch || typeof patch !== "object")
            throw Error("Некорректные настройки");
          if ("closeToTray" in patch && typeof patch.closeToTray !== "boolean")
            throw Error("Некорректная настройка сворачивания в трей");
          if (
            "theme" in patch &&
            !["light", "dark"].includes(patch.theme ?? "")
          )
            throw Error("Некорректная тема оформления");
          const d = store.data;
          if ("mode" in patch || "apps" in patch) requireIdle();
          if ("mode" in patch) {
            if (
              !patch.mode ||
              !["all", "include", "exclude"].includes(patch.mode)
            )
              throw Error("Некорректный режим");
            d.mode = patch.mode;
          }
          if ("apps" in patch) {
            if (!Array.isArray(patch.apps) || patch.apps.length > 300)
              throw Error("Некорректный список приложений");
            d.apps = patch.apps.map(appRule);
          }
          if ("autoRefresh" in patch) d.autoRefresh = !!patch.autoRefresh;
          if ("interval" in patch) {
            if (
              !patch.interval ||
              ![60, 180, 360, 720, 1440].includes(patch.interval)
            )
              throw Error("Некорректный интервал");
            d.interval = patch.interval;
          }
          const previousCloseToTray = d.closeToTray;
          const previousTheme = d.theme;
          if (typeof patch.closeToTray === "boolean")
            d.closeToTray = patch.closeToTray;
          if (patch.theme) d.theme = patch.theme;
          try {
            await save();
          } catch (e) {
            d.closeToTray = previousCloseToTray;
            d.theme = previousTheme;
            throw e;
          }
          if ("theme" in patch) nativeTheme.themeSource = d.theme;
        }),
      );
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
      register("processes", listProcesses);
      register("choose-core", async () => {
        requireIdle();
        const r = await dialog.showOpenDialog(window!, {
          title: "Выберите официальный sing-box",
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
            (process.platform === "win32" ? "sing-box.exe" : "sing-box")
          )
            throw Error("Выберите файл sing-box из официального релиза");
          coreVersion = await version(p);
          store.data.corePath = p;
          await save();
          return coreVersion;
        });
      });
      register("connect", async () => {
        if (loadingError) throw Error(loadingError);
        if (updating) throw Error("Дождитесь обновления");
        if (!coreVersion) throw Error("Сначала выберите sing-box в настройках");
        const d = store.data;
        return core.start(d.corePath, {
          profiles: d.profiles,
          selectedId: d.selectedId,
          apps: d.apps,
          mode: d.mode,
        });
      });
      register("disconnect", () => core.stop());
      register("ping", async (id) => {
        if (!coreVersion) throw Error("Сначала выберите sing-box");
        const profiles = id
          ? store.data.profiles.filter((p) => p.id === id)
          : store.data.profiles;
        if (!profiles.length) throw Error("Нет серверов для проверки");
        return core.ping(store.data.corePath, profiles, (r) =>
          send("ping-result", r),
        );
      });
      register("cancel-ping", () => core.probe?.cancel());
      register("open-releases", () =>
        shell.openExternal("https://github.com/SagerNet/sing-box/releases"),
      );
      register("open-data", () => shell.openPath(dir));
      register("clear", () =>
        mutate(async () => {
          requireIdle();
          if (updating) throw Error("Дождитесь обновления");
          Object.assign(store.data, {
            url: "",
            profiles: [],
            selectedId: "",
            warnings: [],
            info: {},
            lastUpdate: null,
            format: "",
          });
          await save();
        }),
      );
      createWindow();
      schedule();
      if (
        !loadingError &&
        store.data.url &&
        store.data.autoRefresh &&
        Date.now() - (store.data.lastUpdate || 0) >= store.data.interval * 60000
      )
        refresh().catch((e) =>
          send("notice", {
            type: "error",
            text: `Автообновление: ${scrub(errorMessage(e))}`,
          }),
        );
    })
    .catch((e) => {
      dialog.showErrorBox(appName, scrub(errorMessage(e)));
      app.quit();
    });
}
app.on("window-all-closed", () => app.quit());
app.on("will-quit", destroyTray);
app.on("before-quit", (e) => {
  if (!core || quitting) return;
  e.preventDefault();
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(timer);
  queue
    .then(() => core.shutdown())
    .then(() => {
      quitting = true;
      app.quit();
    })
    .catch((e) => {
      shuttingDown = false;
      schedule();
      showWindow();
      dialog.showErrorBox(
        appName,
        `Не удалось остановить VPN. ${scrub(errorMessage(e))}`,
      );
    });
});
