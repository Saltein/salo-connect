export const strategies = [
  "general",
  "alt",
  "alt2",
  "alt3",
  "alt4",
  "alt5",
  "alt6",
  "alt7",
  "alt8",
  "alt9",
  "alt10",
  "alt11",
  "alt12",
  "alt13",
  "alt14",
  "exp",
  "fake tls auto",
  "fake tls auto alt",
  "fake tls auto alt2",
  "fake tls auto alt3",
  "fake tls auto alt4",
  "simple fake",
  "simple fake alt",
  "simple fake alt2",
] as const;
export type Strategy = (typeof strategies)[number];
export const strategyLabel = (id: Strategy) =>
  id === "general" ? "General" : "General (" + id.toUpperCase() + ")";
export interface ZapretFilters {
  strategy: Strategy;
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
    strategy: choice("strategy", strategies),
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

// File names and Lua identifiers in the pinned v2 strategy pack.
export const rustBlobs: Readonly<Record<string, string>> = {
  "quic_initial_4pda_to.bin": "quic_4pda",
  "quic_initial_5ka_ru.bin": "quic_5ka",
  "quic_initial_lemana_pro.bin": "quic_lemana",
  "quic_initial_rutube_ru.bin": "quic_rutube",
  "quic_initial_steam_chat_com.bin": "quic_steam_chat",
  "quic_initial_steamcommunity_com.bin": "quic_steamcomm",
  "quic_initial_steamstatic_com.bin": "quic_steamstatic",
  "quic_initial_tencent_com.bin": "quic_tencent",
  "quic_initial_www_google_com.bin": "quic_google",
  "quic_initial_www_google_com_2.bin": "quic_google2",
  "quic_initial_www_google_com_3.bin": "quic_google3",
  "stun.bin": "stun",
  "stun2.bin": "stun2",
  "tls_clienthello_4pda_to.bin": "tls_4pda",
  "tls_clienthello_5ka_ru.bin": "tls_5ka",
  "tls_clienthello_awswaf_com.bin": "tls_awswaf",
  "tls_clienthello_max_ru.bin": "tls_onetrust",
  "tls_clienthello_sochi_park.bin": "tls_sochi_park",
  "tls_clienthello_steam_chat_com.bin": "tls_steam_chat",
  "tls_clienthello_steamstatic_com.bin": "tls_steamstatic",
  "tls_clienthello_teamspeak_com.bin": "tls_teamspeak",
  "tls_clienthello_www_google_com.bin": "tls_google",
  "tls_clienthello_www_google_com_2.bin": "tls_google2",
  "tls_clienthello_www_google_com_3.bin": "tls_google3",
  "tls_clienthello_www_sferum_ru.bin": "tls_sferum",
};

export interface RustSettings extends ZapretFilters {
  backend: "nftables" | "iptables";
  customIps: string;
  ttl: number | null;
  interfaceName: string;
  fakeDiscord: string;
  fakeGame: string;
}

export const defaultRustSettings: RustSettings = {
  ...defaultZapretFilters,
  youtubeWS: "ws-disorder",
  backend: "nftables",
  customIps: "",
  ttl: null,
  interfaceName: "any",
  fakeDiscord: "quic_initial_steamcommunity_com.bin",
  fakeGame: "quic_initial_4pda_to.bin",
};

export function allowedInterface(name: string) {
  return (
    /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,14}$/.test(name) &&
    !/^(?:lo$|tun|salo)/.test(name)
  );
}

export function readRustSettings(value: unknown): RustSettings {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Неверные настройки Zapret-Rust");
  const {
    backend,
    customIps,
    ttl,
    interfaceName,
    fakeDiscord,
    fakeGame,
    ...rest
  } = value as Record<string, unknown>;
  if (backend !== "nftables" && backend !== "iptables")
    throw Error("Неизвестный фаервол Zapret-Rust");
  if (
    typeof customIps !== "string" ||
    customIps.length > 4096 ||
    /[^0-9a-fA-F.:,\s/]/.test(customIps)
  )
    throw Error("Укажите IP-адреса или подсети через запятую");
  const ips = customIps
    .split(/[,\s]+/)
    .filter(Boolean)
    .join(",");
  if (
    ttl !== null &&
    (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < 3 || ttl > 20)
  )
    throw Error("Укажите TTL от 3 до 20 или выберите автоматический режим");
  if (typeof interfaceName !== "string" || !allowedInterface(interfaceName))
    throw Error("Неверный сетевой интерфейс Zapret-Rust");
  if (
    typeof fakeDiscord !== "string" ||
    !Object.hasOwn(rustBlobs, fakeDiscord) ||
    typeof fakeGame !== "string" ||
    !Object.hasOwn(rustBlobs, fakeGame)
  )
    throw Error("Неизвестный файл UDP для Zapret-Rust");
  return {
    ...readZapretFilters(rest),
    backend,
    customIps: ips,
    ttl,
    interfaceName,
    fakeDiscord,
    fakeGame,
  };
}
