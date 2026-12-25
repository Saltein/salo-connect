export interface ZapretFilters {
  strategy: "general" | "alt2";
  game: "off" | "tcp" | "udp" | "both";
  tcpPorts: string;
  udpPorts: string;
  ipset: "none" | "loaded" | "any";
  youtubeWS: "disabled" | "ws-disorder" | "ws-disorder2" | "ws-fake";
}

export const defaultZapretFilters: ZapretFilters = {
  strategy: "general",
  game: "off",
  tcpPorts: "1024-65535",
  udpPorts: "1024-65535",
  ipset: "none",
  youtubeWS: "disabled",
};

export function readZapretFilters(value: unknown): ZapretFilters {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !Object.hasOwn(defaultZapretFilters, k))
  )
    throw Error("Неверные настройки фильтров Zapret");
  const fields = value as Record<string, unknown>;
  function choice<T extends string>(name: string, allowed: readonly T[]): T {
    const match = allowed.find((item) => item === fields[name]);
    if (match === undefined)
      throw Error("Неизвестный параметр Zapret: " + name);
    return match;
  }
  function ports(name: string) {
    const raw = fields[name];
    if (typeof raw !== "string" || raw.length > 200)
      throw Error("Некорректный список портов");
    const parts = raw.split(",").map((v) => v.trim());
    if (
      !parts.every((v) => {
        if (!/^[1-9]\d{0,4}(?:-[1-9]\d{0,4})?$/.test(v)) return false;
        const [start, end = start] = v.split("-").map(Number);
        return start <= end && end <= 65535;
      })
    )
      throw Error("Введите порты от 1 до 65535 или диапазоны через запятую");
    return parts.join(",");
  }
  return {
    strategy: choice("strategy", ["general", "alt2"]),
    game: choice("game", ["off", "tcp", "udp", "both"]),
    ipset: choice("ipset", ["none", "loaded", "any"]),
    youtubeWS: choice("youtubeWS", [
      "disabled",
      "ws-disorder",
      "ws-disorder2",
      "ws-fake",
    ]),
    tcpPorts: ports("tcpPorts"),
    udpPorts: ports("udpPorts"),
  };
}
