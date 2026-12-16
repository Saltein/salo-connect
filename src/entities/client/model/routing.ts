import type { Phase } from "@/shared/api/contracts";
export const isConnectionActive = (phase: Phase) =>
  phase === "connected" || phase === "connecting" || phase === "disconnecting";
export const modes = [
  ["all", "Весь трафик", "Все приложения через VPN, локальная сеть напрямую."],
  [
    "include",
    "Только выбранные",
    "VPN только для указанных процессов; остальные напрямую.",
  ],
  [
    "exclude",
    "Кроме выбранных",
    "Все приложения через VPN, кроме указанных процессов.",
  ],
] as const;
