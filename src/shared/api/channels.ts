import type { DesktopApi, Notice, Ping, Snapshot } from "./contracts";

export interface Commands extends Pick<
  DesktopApi,
  | "get"
  | "refresh"
  | "select"
  | "settings"
  | "processes"
  | "connect"
  | "disconnect"
  | "ping"
  | "clear"
> {
  import: DesktopApi["importText"];
  "pick-apps": DesktopApi["pickApps"];
  "choose-core": DesktopApi["chooseCore"];
  "cancel-ping": DesktopApi["cancelPing"];
  "open-releases": DesktopApi["openReleases"];
  "open-data": DesktopApi["openData"];
}

export interface Events {
  snapshot: Snapshot;
  notice: Notice;
  log: string;
  "ping-result": Ping;
}
