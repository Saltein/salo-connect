export interface Traffic {
  download: number | null;
  upload: number | null;
}
export interface MonitorConnection extends Traffic {
  id: string;
  process: string;
  pid: number | null;
  domain: string;
  ip: string;
  port: number | null;
  protocol: string;
  outbound: string;
  server: string;
  route: string;
  rule: string;
  start: number | null;
}
export interface MonitorSettings {
  enabled: boolean;
  history: boolean;
  retention: number;
}
export interface MonitorQuery {
  app: string;
  domain: string;
  server: string;
  route: string;
  offset: number;
}
export interface MonitorPage {
  count: number | null;
  offset: number;
  rows: MonitorConnection[];
  icons: Record<string, string>;
}
export type TrafficGroup = "app" | "server" | "route";
export interface MonitorSummary {
  settings: MonitorSettings;
  engine: string | null;
  issue: string;
  rate: { core: Traffic; system: Traffic };
  session: { core: Traffic; system: Traffic };
  periods: { days: number; core: Traffic; system: Traffic }[];
  groups: { category: TrafficGroup; name: string; traffic: Traffic }[];
  chart: { time: number; core: Traffic; system: Traffic }[];
  history: { time: number; domain: string; ip: string; process: string }[];
}
