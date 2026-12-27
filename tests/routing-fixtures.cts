import {
  domains,
  leaf,
  rule,
  template,
  type RoutingAction,
  type RuleGroup,
} from "../src/shared/api/routing";
const current: RoutingAction = { type: "current" };
const direct: RoutingAction = { type: "direct" };
const block: RoutingAction = { type: "block" };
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
