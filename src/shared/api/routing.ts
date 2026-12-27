export const conditionLabels = {
  processName: "Имя процесса",
  processPath: "Путь процесса",
  domain: "Точный домен",
  suffix: "Домен с поддоменами",
  keyword: "Слово в домене",
  regex: "Регулярное выражение домена",
  ip: "IP-адрес",
  cidr: "CIDR-подсеть",
  geoSite: "GeoSite",
  geoIP: "GeoIP",
  ruleSet: "Rule-set",
  port: "Порт",
  portRange: "Диапазон портов",
  network: "TCP/UDP",
  ipVersion: "Версия IP",
  protocol: "Протокол приложения",
  lan: "Локальная сеть",
} as const;
export type Field = keyof typeof conditionLabels;
export type RoutingCondition = { field: Field; value: string } | RuleGroup;
export interface RuleGroup {
  operator: "and" | "or" | "not";
  children: RoutingCondition[];
}
export type OutboundTarget =
  | { type: "current" }
  | { type: "server"; id: string }
  | { type: "group" | "auto"; ids: string[] };
export type RoutingAction =
  { type: "direct" } | { type: "block" } | OutboundTarget;
export interface RoutingRule {
  id: string;
  name: string;
  enabled: boolean;
  condition: RoutingCondition;
  action: RoutingAction;
}
export interface RoutingProfile {
  schemaVersion: 1;
  id: string;
  name: string;
  description: string;
  icon: string;
  rules: RoutingRule[];
  fallback: RoutingAction;
  modifiedAt: string;
}
export type SetFormat = "json" | "srs";
export interface SetRevision {
  digest: string;
  size: number;
  updatedAt: number;
}
export interface RemoteSource {
  name: string;
  url: string;
  format: SetFormat;
  checksum?: string;
}
export interface Category {
  id: string;
  name: string;
  description: string;
  source: string;
  format: SetFormat;
  version: string;
  published?: string;
  size?: number;
  updatedAt?: number;
  status: string;
}
export interface SetResource {
  format?: SetFormat;
  sourceBlob?: string;
  current?: SetRevision;
  previous?: SetRevision;
  remote?: RemoteSource;
  checkedAt?: number;
  id: string;
  name: string;
}
export const builtin = (id: string) => id.startsWith("builtin-");
const current: RoutingAction = { type: "current" };
const direct: RoutingAction = { type: "direct" };
const block: RoutingAction = { type: "block" };
export const leaf = (field: Field, value = ""): RoutingCondition => ({
  field,
  value,
});
export const domains = (...names: string[]): RuleGroup => ({
  operator: "or",
  children: names.map((n) => leaf("suffix", n)),
});
export function rule(
  name: string,
  condition: RoutingCondition,
  action: RoutingAction,
): Omit<RoutingRule, "id"> {
  return { name, condition, action, enabled: true };
}
export function template(
  id: string,
  name: string,
  description: string,
  icon: string,
  fallback: RoutingAction,
  rules: Omit<RoutingRule, "id">[] = [],
): RoutingProfile {
  return {
    id: "builtin-" + id,
    name,
    description,
    icon,
    fallback,
    rules: rules.map((r, i) => ({ id: "rule-" + (i + 1), ...r })),
    schemaVersion: 1,
    modifiedAt: "2026-12-12T00:00:00.000Z",
  };
}
export const presets = [
  template(
    "full",
    "Весь трафик через VPN",
    "Все пользовательские соединения через выбранный сервер.",
    "globe",
    current,
  ),
  template(
    "smart",
    "Кроме локальной сети",
    "Локальная сеть напрямую, остальные соединения через VPN.",
    "apps",
    current,
    [rule("Локальная сеть", leaf("lan"), direct)],
  ),
  template(
    "except-ru",
    "Кроме российских сайтов",
    "Домены .ru, .рф, .su и сайты из категории GeoSite category-ru открываются напрямую. Остальной трафик идёт через VPN.",
    "globe",
    current,
    [
      rule("Домены .ru, .рф и .su", domains("ru", "xn--p1ai", "su"), direct),
      rule(
        "Российские сервисы",
        leaf("geoSite", "geosite:category-ru"),
        direct,
      ),
    ],
  ),
];

export const blankProfile = template(
  "custom",
  "Новый профиль",
  "",
  "settings",
  block,
);

// A previously applied template remains available for review and copying
// until the user chooses another policy. Never replace its stored rules.
export function availablePresets(applied: RoutingProfile | null) {
  return applied &&
    builtin(applied.id) &&
    !presets.some((p) => p.id === applied.id)
    ? [...presets, applied]
    : presets;
}
