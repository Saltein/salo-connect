import type { Commands, Events } from "../src/shared/api/channels";
import type { DesktopApi } from "../src/shared/api/contracts";
import { contextBridge, ipcRenderer } from "electron";
const invoke =
  <K extends keyof Commands>(name: K) =>
  (
    ...args: Parameters<Commands[K]>
  ): Promise<Awaited<ReturnType<Commands[K]>>> =>
    ipcRenderer.invoke(name, ...args);
const subscribe =
  <K extends keyof Events>(name: K) =>
  (fn: (value: Events[K]) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: Events[K]) =>
      fn(value);
    ipcRenderer.on(name, handler);
    return () => ipcRenderer.removeListener(name, handler);
  };
contextBridge.exposeInMainWorld(
  "vpn",
  Object.freeze({
    setZapret: invoke("setZapret"),
    setZapretRustSettings: invoke("setZapretRustSettings"),
    setZapretFilters: invoke("setZapretFilters"),
    testZapretStrategies: invoke("testZapretStrategies"),
    cancelZapretTests: invoke("cancelZapretTests"),
    testZapret: invoke("testZapret"),
    setZapretOptions: invoke("setZapretOptions"),
    checkZapret: invoke("checkZapret"),
    exportRouting: invoke("exportRouting"),
    saveRouting: invoke("saveRouting"),
    deleteRouting: invoke("deleteRouting"),
    applyRouting: invoke("applyRouting"),
    previewRouting: invoke("previewRouting"),
    setCatalog: invoke("setCatalog"),
    refreshCatalog: invoke("refreshCatalog"),
    updateRuleSet: invoke("updateRuleSet"),
    addRuleSource: invoke("addRuleSource"),
    setRuleInterval: invoke("setRuleInterval"),
    rollbackRuleSet: invoke("rollbackRuleSet"),
    removeRuleSet: invoke("removeRuleSet"),
    importRuleSet: invoke("importRuleSet"),
    importAwg: invoke("importAwg"),
    xrayStatus: invoke("xrayStatus"),
    xrayBalance: invoke("xrayBalance"),
    monitorSummary: invoke("monitorSummary"),
    monitorRows: invoke("monitorRows"),
    monitorSettings: invoke("monitorSettings"),
    monitorClear: invoke("monitorClear"),
    monitorClose: invoke("monitorClose"),
    onMonitor: subscribe("monitor"),
    checkAppUpdate: invoke("checkAppUpdate"),
    installAppUpdate: invoke("installAppUpdate"),
    get: invoke("get"),
    minimizeWindow: invoke("window-minimize"),
    toggleMaximizeWindow: invoke("window-toggle-maximize"),
    closeWindow: invoke("window-close"),
    isWindowMaximized: invoke("window-is-maximized"),
    onWindowMaximized: subscribe("window-maximized"),
    removeSubscription: invoke("removeSubscription"),
    refresh: invoke("refresh"),
    importText: invoke("import"),
    select: invoke("select"),
    settings: invoke("settings"),
    pickApps: invoke("pick-apps"),
    installedApplications: invoke("installedApplications"),
    processes: invoke("processes"),
    installCore: invoke("install-core"),
    chooseCore: invoke("choose-core"),
    connect: invoke("connect"),
    disconnect: invoke("disconnect"),
    qualitySettings: invoke("qualitySettings"),
    ping: invoke("ping"),
    cancelPing: invoke("cancel-ping"),
    openReleases: invoke("open-releases"),
    openData: invoke("open-data"),
    clear: invoke("clear"),
    onSnapshot: subscribe("snapshot"),
    onLog: subscribe("log"),
    onPing: subscribe("ping-result"),
    onNotice: subscribe("notice"),
  } satisfies DesktopApi),
);
