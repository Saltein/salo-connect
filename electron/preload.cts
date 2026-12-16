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
    get: invoke("get"),
    refresh: invoke("refresh"),
    importText: invoke("import"),
    select: invoke("select"),
    settings: invoke("settings"),
    pickApps: invoke("pick-apps"),
    processes: invoke("processes"),
    chooseCore: invoke("choose-core"),
    connect: invoke("connect"),
    disconnect: invoke("disconnect"),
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
