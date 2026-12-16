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
const leaf = (field: Field, value = ""): RoutingCondition => ({ field, value });
const domains = (...names: string[]): RuleGroup => ({
  operator: "or",
  children: names.map((n) => leaf("suffix", n)),
});
function rule(
  name: string,
  condition: RoutingCondition,
  action: RoutingAction,
): Omit<RoutingRule, "id"> {
  return { name, condition, action, enabled: true };
}
function template(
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
    "Full VPN",
    "Все пользовательские соединения через выбранный сервер.",
    "globe",
    current,
  ),
  template(
    "smart",
    "Smart VPN",
    "Локальная сеть напрямую, остальные соединения через VPN.",
    "apps",
    current,
    [rule("Локальная сеть", leaf("lan"), direct)],
  ),
  template(
    "gaming",
    "Gaming",
    "Steam напрямую, остальные приложения через VPN.",
    "pulse",
    current,
    [
      rule(
        "Steam",
        {
          operator: "or",
          children: ["steam", "steam.exe"].map((n) => leaf("processName", n)),
        },
        direct,
      ),
    ],
  ),
  template(
    "streaming",
    "Streaming",
    "YouTube и Netflix через VPN, остальной трафик напрямую.",
    "globe",
    direct,
    [
      rule(
        "Видео",
        domains(
          "youtube.com",
          "youtu.be",
          "googlevideo.com",
          "netflix.com",
          "nflxvideo.net",
        ),
        current,
      ),
    ],
  ),
  template(
    "privacy",
    "Privacy",
    "Публичный трафик через VPN, подключения к частным адресам блокируются.",
    "shield",
    current,
    [rule("Частные адреса", leaf("lan"), block)],
  ),
  template(
    "custom",
    "Custom",
    "Пустой профиль с блокировкой по умолчанию.",
    "settings",
    block,
  ),
];

const processes = (...names: string[]): RuleGroup => ({
  operator: "or",
  children: names.map((name) => leaf("processName", name)),
});

export const manualTestProfiles = [
  template(
    "test-applications",
    "Приложения и два выхода",
    "Дублируйте профиль и назначьте разные серверы для Chrome и Discord. Steam и остальной трафик идут напрямую.",
    "apps",
    direct,
    [
      rule(
        "Chrome · YouTube",
        {
          operator: "and",
          children: [
            processes("chrome", "chrome.exe", "chromium", "chromium-browser"),
            domains("youtube.com", "youtu.be", "googlevideo.com"),
          ],
        },
        current,
      ),
      rule("Discord", processes("discord", "Discord", "Discord.exe"), current),
      rule("Steam напрямую", processes("steam", "steam.exe"), direct),
    ],
  ),
  template(
    "test-dual-stack",
    "IPv4, IPv6 и блокировка",
    "Дублируйте профиль и назначьте узлы для IPv4 на порту 18080 и IPv6 на порту 18081. Остальные подключения блокируются.",
    "shield",
    block,
    [
      rule(
        "IPv4 · порт 18080",
        {
          operator: "and",
          children: [leaf("ipVersion", "4"), leaf("port", "18080")],
        },
        current,
      ),
      rule(
        "IPv6 · порт 18081",
        {
          operator: "and",
          children: [leaf("ipVersion", "6"), leaf("port", "18081")],
        },
        current,
      ),
    ],
  ),
  template(
    "test-rule-order",
    "Порядок правил и перекрытие",
    "Общее правило YouTube перекрывает точный адрес. В копии переместите точное правило вверх и сравните выход для www.youtube.com.",
    "globe",
    direct,
    [
      rule("YouTube напрямую", leaf("suffix", "youtube.com"), direct),
      rule(
        "www.youtube.com через VPN",
        leaf("domain", "www.youtube.com"),
        current,
      ),
    ],
  ),
  template(
    "test-missing-srs",
    "Отказ при отсутствующем SRS",
    "Проверка отката. Профиль намеренно ссылается на отсутствующий набор. Применение должно завершиться ошибкой и сохранить рабочую сессию.",
    "terminal",
    current,
    [rule("Отсутствующий набор SRS", leaf("ruleSet", "0".repeat(64)), block)],
  ),
];
