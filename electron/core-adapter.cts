import type { ConfigOptions } from "./types";
import type {
  Ping,
  SettingsChange,
  CoreKind,
  XrayStatus,
} from "../src/shared/api/contracts";
import type { ConnectionConfig } from "./core.cjs";

export interface CoreCapabilities {
  version: string;
  tags: readonly string[];
  tun?: boolean;
  processRouting?: boolean;
  apiCommands?: readonly string[];
  clashApi: boolean;
  amneziaWG: boolean;
}

export interface CoreSession {
  quality?: import("./quality-probe.cjs").QualityProbe;
  monitor?: import("./monitor-sources.cjs").MonitorSource;
  done: Promise<void>;
  setZapretMode?(mode: import("../src/shared/api/contracts").ZapretMode, signal: AbortSignal): Promise<void>;
  engine?: CoreKind;
  applyPolicy?(
    options: ConfigOptions,
    signal: AbortSignal,
  ): Promise<(() => Promise<void>) | undefined>;
  xrayStatus?(): Promise<XrayStatus>;
  xrayBalance?(pool: string, target: string | null): Promise<void>;
  effectiveOptions?: ConfigOptions;
  stop(): Promise<void>;
  measure(id: string, signal: AbortSignal): Promise<Ping>;
  selector?: {
    ids: readonly string[];
    current(signal: AbortSignal): Promise<string>;
    select(id: string, signal: AbortSignal): Promise<void>;
    verify(id: string | null, signal: AbortSignal): Promise<void>;
    connections?(
      signal: AbortSignal,
      exceptServerId?: string,
    ): Promise<Set<string>>;
    closeConnections?(ids: Set<string>, signal: AbortSignal): Promise<void>;
  };
}

// The adapter resolves launch only after validation and readiness.
// On rejection it has already stopped any child it created.
export interface CoreAdapter {
  inspect(binary: string, signal?: AbortSignal): Promise<CoreCapabilities>;
  preflight?(binary: string, signal: AbortSignal): Promise<void>;
  classifyChange?(
    previous: ConnectionConfig,
    next: ConnectionConfig,
  ): SettingsChange;
  check?(
    binary: string,
    options: ConfigOptions,
    signal: AbortSignal,
  ): Promise<void>;
  guardReplacement?(signal: AbortSignal): Promise<() => Promise<void>>;
  launch(
    binary: string,
    options: ConfigOptions,
    tun: boolean,
    signal: AbortSignal,
  ): Promise<CoreSession>;
}

export class OperationQueue {
  private tail = Promise.resolve();
  run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation);
    this.tail = next.then(
      () => {},
      () => {},
    );
    return next;
  }
}
