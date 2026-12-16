import type { Snapshot } from "../../shared/api/contracts";
import type {
  RoutingCondition,
  RoutingProfile,
} from "../../shared/api/routing";
function covers(a: RoutingCondition, b: RoutingCondition): boolean {
  if (
    "operator" in a &&
    "operator" in b &&
    JSON.stringify(a) === JSON.stringify(b)
  )
    return true;
  if (
    "field" in a &&
    "field" in b &&
    a.field === b.field &&
    a.value === b.value
  )
    return true;
  if ("operator" in a)
    return a.operator === "or"
      ? a.children.some((c) => covers(c, b))
      : a.operator === "and" && a.children.every((c) => covers(c, b));
  if ("operator" in b)
    return b.operator === "and"
      ? b.children.some((c) => covers(a, c))
      : b.operator === "or" && b.children.every((c) => covers(a, c));
  if (a.field === "suffix" && ["domain", "suffix"].includes(b.field))
    return a.value === b.value || b.value.endsWith("." + a.value);
  if (
    a.field === "portRange" &&
    (b.field === "port" || b.field === "portRange")
  ) {
    const [min, max] = a.value.split("-").map(Number),
      [from, to = from] = b.value.split("-").map(Number);
    return min <= from && max >= to;
  }
  return false;
}
function overlaps(a: RoutingCondition, b: RoutingCondition): boolean {
  if ("operator" in a || "operator" in b) return false;
  if (a.field === "portRange" && b.field === "portRange") {
    const [lo, hi] = a.value.split("-").map(Number);
    const [from, to] = b.value.split("-").map(Number);
    return lo <= to && hi >= from;
  }
  return covers(b, a);
}
export function warnings(p: RoutingProfile, data: Snapshot) {
  const notes = new Set<string>(),
    rules = p.rules.filter((r) => r.enabled);
  const known = new Set(data.profiles.map((p) => p.id));
  if (!known.has(data.selectedId))
    notes.add(
      "Выберите доступный текущий сервер. Он нужен для защищённого DNS.",
    );
  for (const a of [...rules.map((r) => r.action), p.fallback]) {
    const ids =
      a.type === "server"
        ? [a.id]
        : a.type === "group" || a.type === "auto"
          ? a.ids
          : null;
    if (ids && (!ids.length || ids.some((id) => !known.has(id))))
      notes.add(
        "Недоступен сервер назначения. Исправьте действие перед применением.",
      );
  }
  function inspect(c: RoutingCondition) {
    if ("operator" in c) return c.children.forEach(inspect);
    if (c.field === "protocol" && c.value === "dns")
      notes.add(
        "Уберите условие DNS или отключите правило перед применением профиля.",
      );
    if (
      ["geoIP", "geoSite", "ruleSet"].includes(c.field) &&
      !data.ruleSets.some((s) => s.id === c.value)
    )
      notes.add(
        /^(geosite|geoip):/.test(c.value)
          ? "Xray проверит категорию в локальной DAT. Для sing-box потребуется соответствующий набор из каталога."
          : "Набор отсутствует. Импортируйте файл или добавьте источник.",
      );
    if (
      [
        "domain",
        "suffix",
        "keyword",
        "regex",
        "protocol",
        "processName",
        "processPath",
        "geoSite",
        "ruleSet",
      ].includes(c.field)
    )
      notes.add(
        "Домен, процесс и протокол определяются не для всех соединений. При отсутствии признака обычное условие не совпадёт, NOT может совпасть. Затем действуют следующие правила и остаточное действие.",
      );
  }
  for (const [i, r] of rules.entries()) {
    inspect(r.condition);
    let prior, intersection;
    for (let j = 0; j < i; j++) {
      const earlier = rules[j];
      if (covers(earlier.condition, r.condition)) {
        prior = earlier;
        break;
      }
      if (
        !intersection &&
        overlaps(earlier.condition, r.condition) &&
        JSON.stringify(earlier.action) !== JSON.stringify(r.action)
      )
        intersection = earlier;
    }
    if (prior)
      notes.add(
        `«${r.name}» перекрыто правилом «${prior.name}»${JSON.stringify(prior.action) !== JSON.stringify(r.action) ? " с другим действием" : ""}.`,
      );
    else if (intersection)
      notes.add(
        `У «${intersection.name}» и «${r.name}» пересекаются условия с разными действиями. В области пересечения сработает «${intersection.name}».`,
      );
  }
  return [...notes];
}
