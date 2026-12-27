import type { DesktopApi, Notice, Ping, Snapshot } from "./contracts";

export interface Commands extends Pick<
  DesktopApi,
  | "setZapret"
  | "setZapretRustSettings"
  | "setZapretFilters"
  | "testZapretStrategies"
  | "cancelZapretTests"
  | "testZapret"
  | "setZapretOptions"
  | "checkZapret"
  | "exportRouting"
  | "saveRouting"
  | "deleteRouting"
  | "applyRouting"
  | "previewRouting"
  | "setCatalog"
  | "refreshCatalog"
  | "updateRuleSet"
  | "addRuleSource"
  | "setRuleInterval"
  | "rollbackRuleSet"
  | "removeRuleSet"
  | "importRuleSet"
  | "importAwg"
  | "xrayStatus"
  | "xrayBalance"
  | "monitorSummary"
  | "monitorRows"
  | "monitorSettings"
  | "monitorClear"
  | "monitorClose"
  | "checkAppUpdate"
  | "installAppUpdate"
  | "get"
  | "refresh"
  | "removeSubscription"
  | "select"
  | "settings"
  | "installedApplications"
  | "processes"
  | "connect"
  | "disconnect"
  | "qualitySettings"
  | "ping"
  | "clear"
> {
  import: DesktopApi["importText"];
  "window-minimize": DesktopApi["minimizeWindow"];
  "window-toggle-maximize": DesktopApi["toggleMaximizeWindow"];
  "window-close": DesktopApi["closeWindow"];
  "window-is-maximized": DesktopApi["isWindowMaximized"];
  "pick-apps": DesktopApi["pickApps"];
  "install-core": DesktopApi["installCore"];
  "choose-core": DesktopApi["chooseCore"];
  "cancel-ping": DesktopApi["cancelPing"];
  "open-releases": DesktopApi["openReleases"];
  "open-data": DesktopApi["openData"];
}

export interface Events {
  monitor: number;
  snapshot: Snapshot;
  "window-maximized": boolean;
  notice: Notice;
  log: string;
  "ping-result": Ping;
}
