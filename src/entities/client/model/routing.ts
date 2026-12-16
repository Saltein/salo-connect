import type { Phase, Snapshot } from "@/shared/api/contracts";
export const isConnectionActive = (phase: Phase) =>
  phase !== "disconnected" && phase !== "error";
export const canEditSimpleRouting = ({ state, appliedRouting }: Snapshot) =>
  !state.trafficBlocked &&
  ((!state.tunnelRunning && !isConnectionActive(state.phase)) ||
    (state.phase === "connected" && state.guardedReconnect && !appliedRouting));
export const modes = [
  ["all", "Весь трафик", "Все приложения через VPN, локальная сеть напрямую."],
  [
    "include",
    "Только выбранные",
    "Через VPN идут выбранные приложения и адреса. Остальное — напрямую.",
  ],
  [
    "exclude",
    "Кроме выбранных",
    "Выбранные приложения и адреса идут напрямую. Остальное — через VPN.",
  ],
] as const;
