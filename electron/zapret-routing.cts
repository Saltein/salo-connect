import type { ZapretMode } from "../src/shared/api/contracts";
import type { SingRule } from "./profile-routing.cjs";
import type { XrayRule } from "./xray-config.cjs";

export function readZapretMode(value: unknown): ZapretMode {
  if (
    value === "off" ||
    value === "youtube" ||
    value === "discord" ||
    value === "both"
  )
    return value;
  throw Error("Неизвестный режим Zapret");
}

const youtube = [
  "youtube.com",
  "youtu.be",
  "youtube-nocookie.com",
  "googlevideo.com",
  "ytimg.com",
  "youtubekids.com",
  "youtube.googleapis.com",
  "youtubei.googleapis.com",
  "youtubeembeddedplayer.googleapis.com",
  "youtube-ui.l.google.com",
  "wide-youtube.l.google.com",
  "yt-video-upload.l.google.com",
  "ytimg.l.google.com",
  "yt3.ggpht.com",
  "yt4.ggpht.com",
  "yt3.googleusercontent.com",
  "jnn-pa.googleapis.com",
];
const discord = [
  "discord.com",
  "discord.gg",
  "discord.media",
  "discordapp.com",
  "discordapp.net",
  "discordcdn.com",
  "discord.app",
  "discord.co",
  "discord.design",
  "discord.dev",
  "discord.gift",
  "discord.gifts",
  "discord.new",
  "discord.store",
  "discord.status",
  "discord-activities.com",
  "discordactivities.com",
  "discordmerch.com",
  "discordpartygames.com",
  "discordsays.com",
  "discordsez.com",
  "discordstatus.com",
  "discord-attachments-uploads-prd.storage.googleapis.com",
];
export const includesDiscord = (mode: ZapretMode) =>
  mode === "discord" || mode === "both";
export function zapretDomains(mode: ZapretMode) {
  return [
    ...(mode === "youtube" || mode === "both" ? youtube : []),
    ...(includesDiscord(mode) ? discord : []),
  ];
}
const discordProcesses = ["Discord.exe", "DiscordPTB.exe", "DiscordCanary.exe"];
export const clashMode = (mode: ZapretMode) =>
  mode === "off" ? "Rule" : "zapret-" + mode;

export function singZapretRules(): SingRule[] {
  return (["discord", "youtube", "both"] as const).flatMap((mode) => {
    const route = {
      inbound: ["tun-in"],
      clash_mode: clashMode(mode),
      action: "route",
      outbound: "direct",
    };
    return [
      { ...route, domain_suffix: zapretDomains(mode) },
      ...(includesDiscord(mode)
        ? [
            {
              ...route,
              process_path_regex: [
                "(?i)(?:^|[\\\\/])Discord(?:PTB|Canary)?\\.exe$",
              ],
            },
          ]
        : []),
    ];
  });
}
export function xrayZapretRules(
  rules: XrayRule[],
  mode: ZapretMode,
): XrayRule[] {
  const clean = rules.filter((r) => !r.ruleTag.startsWith("zapret-"));
  if (mode === "off") return clean;
  const route = { inboundTag: ["tun"], outboundTag: "direct" };
  const index = clean.findIndex((r) => r.ruleTag === "system-dns");
  clean.splice(
    index + 1,
    0,
    {
      ...route,
      ruleTag: "zapret-domains",
      domain: zapretDomains(mode).map((d) => "domain:" + d),
    },
    ...(includesDiscord(mode)
      ? [
          {
            ...route,
            ruleTag: "zapret-discord-process",
            process: discordProcesses,
          },
        ]
      : []),
  );
  return clean;
}
