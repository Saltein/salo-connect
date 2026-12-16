export interface AppRule {
  kind: "path" | "name";
  value: string;
}
export interface Profile {
  id: string;
  name: string;
  type: string;
  server: string;
  port: number;
}
export interface Preferences {
  theme: "light" | "dark";
  closeToTray: boolean;
  autoRefresh: boolean;
  interval: number;
  mode: "all" | "include" | "exclude";
  apps: AppRule[];
}
export type Phase =
  "idle" | "connected" | "connecting" | "disconnecting" | "error";
export interface Snapshot extends Preferences {
  state: { phase: Phase; message?: string; startedAt?: number };
  profiles: Profile[];
  url: string;
  selectedId: string;
  corePath: string;
  coreVersion: string;
  loadingError: string;
  secure: boolean;
  updating: boolean;
  platform: string;
  lastUpdate: number | null;
  warnings: string[];
  info: Partial<Record<"upload" | "download" | "total" | "expire", number>>;
}
export interface Ping {
  id: string;
  ms: number | null;
  error: string | null;
}
export interface Notice {
  type: "ok" | "error";
  text: string;
}
export interface ImportResult {
  count: number;
  skipped: number;
}
type Listener<T> = (listener: (value: T) => void) => () => void;
export interface DesktopApi {
  get(): Promise<Snapshot>;
  refresh(url: string): Promise<ImportResult>;
  importText(text: string): Promise<ImportResult>;
  select(id: string): Promise<void>;
  settings(patch: Partial<Preferences>): Promise<void>;
  pickApps(): Promise<AppRule[]>;
  processes(): Promise<string[]>;
  chooseCore(): Promise<string | null>;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  ping(id?: string): Promise<Ping[]>;
  cancelPing(): Promise<void>;
  openReleases(): Promise<void>;
  openData(): Promise<string>;
  clear(): Promise<void>;
  onSnapshot: Listener<Snapshot>;
  onLog: Listener<string>;
  onPing: Listener<Ping>;
  onNotice: Listener<Notice>;
}
declare global {
  interface Window {
    vpn: DesktopApi;
  }
}
