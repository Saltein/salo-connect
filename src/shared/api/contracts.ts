import type {
  MonitorSummary,
  MonitorPage,
  MonitorQuery,
  MonitorSettings,
} from "./monitor";
import type {
  RoutingProfile,
  SetResource,
  Category,
  RemoteSource,
} from "./routing";
export type NetworkErrorCode =
  | "busy"
  | "cancelled"
  | "incompatible"
  | "config"
  | "startup"
  | "crash"
  | "storage"
  | "rollback";
export interface AppRule {
  kind: "path" | "name";
  value: string;
}
export interface SubscriptionSource {
  id: string;
  url: string;
  lastUpdate: number | null;
  info: Snapshot["info"];
  warnings: string[];
}
export interface Profile {
  sourceId?: string;
  id: string;
  name: string;
  type: string;
  server: string;
  port: number;
}
export type CoreKind = "sing-box" | "xray";
export type CoreInstallVariant = "awg" | "xray";
export type CoreChoice = "auto" | CoreKind;
export interface XrayStatus {
  upload: number | null;
  download: number | null;
  rules: string[];
  outbounds: string[];
  pools: { tag: string; members: string[]; override: string | null }[];
}
export interface Preferences {
  coreChoice?: CoreChoice;
  theme: "light" | "dark";
  showFolderTags?: boolean;
  startAtLogin?: boolean;
  vpnAtLogin?: boolean;
  showQualityDetails?: boolean;
  closeToTray: boolean;
  autoRefresh: boolean;
  interval: number;
  routingEditor: "simple" | "advanced";
  mode: "all" | "include" | "exclude";
  apps: AppRule[];
  destinations: string[];
}
export type Phase =
  | "disconnected"
  | "switching"
  | "reconnecting"
  | "connected"
  | "connecting"
  | "disconnecting"
  | "error";
export type SwitchMode = "preserve" | "new-connections" | "force";
export type SettingsChange =
  "none" | "api" | "config" | "core-restart" | "tun-recreate";
export interface SwitchMetrics {
  commandMs: number | null;
  routeReadyMs: number | null;
  firstRequestMs: number | null;
  closedConnections: number | null;
}
export interface ServerSwitch {
  targetId: string;
  mode: SwitchMode;
  stage:
    | "queued"
    | "checking"
    | "selecting"
    | "restarting"
    | "verifying"
    | "closing"
    | "rolling-back"
    | "done"
    | "unchanged"
    | "failed";
  metrics: SwitchMetrics;
}
export interface AppUpdate {
  current: string;
  version: string | null;
  phase: "idle" | "checking" | "current" | "available" | "installing" | "error";
  message: string;
}
export type ZapretEngine = "flowseal" | "rust";
export type ZapretMode = "off" | "discord" | "youtube" | "both";
export interface ZapretCheck {
  checkedAt: number;
  mode: ZapretMode;
  version: string;
  results: { name: string; ok: boolean; ms: number; detail: string }[];
}
export interface ZapretBatch {
  active: boolean;
  current: string;
  total: number;
  rows: { strategy: import("./zapret").Strategy; results: ZapretCheck["results"]; error: string }[];
}
export interface ZapretStatus {
  rust?: {cli:boolean; core:boolean; pack:boolean; interfaces:string[]};
  engine: ZapretEngine;
  available: string | null;
  diagnostics?: { at: number; message: string }[];
  batch?: ZapretBatch;
  testing: boolean;
  lastCheck: ZapretCheck | null;
  supported: boolean;
  installed: string | null;
  running: string | null;
  mode: ZapretMode;
  checking: boolean;
  updateError: string;
  error: string;
}
export interface Snapshot extends Preferences {
  zapretEngine?: ZapretEngine;
  zapretAutoUpdate?: boolean;
  zapretServices?: Exclude<ZapretMode, "off">;
  zapretRustSettings?: import("./zapret").RustSettings;
  zapretFilters?: import("./zapret").ZapretFilters;
  zapretMode?: ZapretMode;
  zapret?: ZapretStatus;
  appUpdate: AppUpdate;
  canInstallAppUpdate: boolean;
  quality?: import("./quality").QualitySettings;
  qualityHistory?: import("./quality").QualityHistory;
  probing?: boolean;
  testingIds?: string[];
  probeIds?: string[];
  routingProfiles: RoutingProfile[];
  appliedRouting: RoutingProfile | null;
  ruleSetInterval?: number;
  ruleSets: SetResource[];
  state: {
    phase: Phase;
    code?: NetworkErrorCode;
    message?: string;
    startedAt?: number;
    engine?: CoreKind;
    tunnelRunning?: boolean;
    trafficBlocked?: boolean;
    guardedReconnect?: boolean;
    switchableIds?: string[];
    serverSwitch?: ServerSwitch;
  };
  subscriptions: SubscriptionSource[];
  profiles: Profile[];
  url: string;
  selectedId: string;
  corePath: string;
  xrayPath?: string;
  coreVersion: string;
  engineVersions?: Partial<Record<CoreKind, string>>;
  engineProblems?: Partial<Record<CoreKind, string>>;
  loadingError: string;
  secure: boolean;
  updating: boolean;
  platform: string;
  lastUpdate: number | null;
  warnings: string[];
  info: Partial<Record<"upload" | "download" | "total" | "expire", number>>;
}
export interface Ping {
  unavailable?: boolean;
  id: string;
  ms: number | null;
  error: string | null;
}
export interface Notice {
  code?: NetworkErrorCode;
  type: "ok" | "error";
  text: string;
}
export interface ImportResult {
  count: number;
  advisory?: string;
  skipped: number;
}
type Listener<T> = (listener: (value: T) => void) => () => void;
export interface DesktopApi {
  setZapret(mode: ZapretMode): Promise<void>;
  setZapretRustSettings(filters: import("./zapret").RustSettings): Promise<void>;
  setZapretFilters(filters: import("./zapret").ZapretFilters): Promise<void>;
  testZapretStrategies(ids: import("./zapret").Strategy[]): Promise<void>;
  cancelZapretTests(): Promise<void>;
  testZapret(): Promise<void>;
  setZapretOptions(engine: ZapretEngine, autoUpdate: boolean): Promise<void>;
  checkZapret(): Promise<void>;
  monitorSummary(days: number): Promise<MonitorSummary>;
  monitorRows(query: MonitorQuery): Promise<MonitorPage>;
  monitorSettings(settings: MonitorSettings): Promise<void>;
  monitorClear(): Promise<void>;
  monitorClose(id: string): Promise<void>;
  onMonitor: Listener<number>;
  exportRouting(profile: RoutingProfile): Promise<void>;
  saveRouting(profile: RoutingProfile): Promise<RoutingProfile>;
  deleteRouting(id: string): Promise<void>;
  applyRouting(id: string | null): Promise<void>;
  previewRouting(profile: RoutingProfile): Promise<string>;
  setCatalog(): Promise<Category[]>;
  refreshCatalog(): Promise<Category[]>;
  updateRuleSet(id: string): Promise<void>;
  addRuleSource(source: RemoteSource): Promise<SetResource>;
  setRuleInterval(hours: number): Promise<void>;
  rollbackRuleSet(id: string): Promise<void>;
  removeRuleSet(id: string): Promise<void>;
  importRuleSet(): Promise<SetResource | null>;

  checkAppUpdate(): Promise<void>;
  installAppUpdate(version: string): Promise<void>;
  get(): Promise<Snapshot>;
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<void>;
  closeWindow(): Promise<void>;
  isWindowMaximized(): Promise<boolean>;
  onWindowMaximized: Listener<boolean>;
  removeSubscription(id: string): Promise<void>;
  refresh(url: string): Promise<ImportResult>;
  importText(text: string): Promise<ImportResult>;
  select(id: string, mode?: SwitchMode): Promise<void>;
  settings(patch: Partial<Preferences>): Promise<void>;
  pickApps(): Promise<AppRule[]>;
  installedApplications(): Promise<string[]>;
  processes(): Promise<string[]>;
  importAwg(): Promise<string | null>;
  installCore(variant?: CoreInstallVariant): Promise<string>;
  xrayStatus(): Promise<XrayStatus>;
  xrayBalance(pool: string, target: string | null): Promise<void>;
  chooseCore(kind?: CoreKind): Promise<string | null>;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  qualitySettings(settings: import("./quality").QualitySettings): Promise<void>;
  ping(id?: string | string[], throughput?: boolean): Promise<Ping[]>;
  cancelPing(): Promise<void>;
  openReleases(kind?: CoreKind): Promise<void>;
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
