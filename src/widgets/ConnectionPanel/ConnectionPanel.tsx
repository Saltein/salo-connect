import { Button } from "@/shared/ui/Button";
import { useState, useEffect } from "react";
import { useBusy, useCommands } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";
import { QuickProfilePicker } from "@/features/RoutingProfiles/QuickProfilePicker";

import s from "./ConnectionPanel.module.scss";
export function ConnectionPanel({
  data,
  setTab,
}: {
  data: Snapshot;
  setTab: (tab: string) => void;
}) {
  const busy = useBusy();
  const lastMs = data.qualityHistory?.[data.selectedId]?.at(-1)?.ms;
  const { act } = useCommands();
  const [now, setNow] = useState(Date.now);
  const phase = data.state.phase,
    connected = data.state.tunnelRunning ?? phase === "connected";
  const blockedTraffic = data.state.trafficBlocked === true;
  const canDisconnect = connected || blockedTraffic;
  const replacing = phase === "switching" || phase === "reconnecting";
  useEffect(() => {
    if (!connected) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [connected]);
  const selected = data.profiles.find((p) => p.id === data.selectedId);
  const uptime = connected
    ? Math.max(0, Math.floor((now - (data.state.startedAt ?? now)) / 1000))
    : 0;
  const connectionTitle = {
    disconnected: "VPN отключён",
    connected: "VPN подключён",
    switching: "Переключение…",
    reconnecting: "Восстановление…",
    connecting: "Подключение…",
    disconnecting: "Отключение…",
    error: blockedTraffic
      ? "Трафик временно заблокирован"
      : connected
        ? "Текущий сервер не подтверждён"
        : "Ошибка подключения",
  }[phase];
  return (
    <section className={s.hero} aria-labelledby="connection-title">
      <div className={s.heading}>
        <div role="status">
          <h1 id="connection-title">
            <span
              className={connected && phase !== "error" ? s.online : s.dot}
            />
            {connectionTitle}
          </h1>
          <p title={selected?.name}>
            {selected ? selected.name : "Добавьте подписку и выберите сервер"}
          </p>
        </div>
        <Button
          variant="primary"
          className={s.connect}
          disabled={
            (!!busy &&
              !(
                canDisconnect &&
                (replacing || busy === "select") &&
                busy !== "vpn"
              )) ||
            data.updating ||
            (replacing && !canDisconnect) ||
            phase === "connecting" ||
            phase === "disconnecting" ||
            (!canDisconnect && (!selected || !data.coreVersion))
          }
          onClick={() =>
            act("vpn", () =>
              canDisconnect ? window.vpn.disconnect() : window.vpn.connect(),
            )
          }
        >
          <Icon name="power" size={17} />
          {blockedTraffic && !connected && phase === "error"
            ? "Снять блокировку"
            : canDisconnect
              ? "Отключиться"
              : phase === "connecting"
                ? "Подключение…"
                : phase === "disconnecting"
                  ? "Отключение…"
                  : "Подключиться"}
        </Button>
      </div>
      {!data.coreVersion && (
        <button className={s["inline-link"]} onClick={() => setTab("settings")}>
          Настроить VPN-ядро <span aria-hidden="true">→</span>
        </button>
      )}
      <QuickProfilePicker key={data.appliedRouting?.id ?? ""} data={data} />
      {(connected || (selected && lastMs != null)) && (
        <dl className={s.metrics}>
          {selected && lastMs != null && (
            <div>
              <dt>Задержка</dt>
              <dd>{lastMs} мс</dd>
            </div>
          )}
          {connected && data.state.engine && (
            <div>
              <dt>Ядро</dt>
              <dd>{data.state.engine === "xray" ? "Xray" : "sing-box"}</dd>
            </div>
          )}
          {connected && (
            <div>
              <dt>Время сессии</dt>
              <dd>
                {[
                  Math.floor(uptime / 3600),
                  Math.floor(uptime / 60) % 60,
                  uptime % 60,
                ]
                  .map((part) => String(part).padStart(2, "0"))
                  .join(":")}
              </dd>
            </div>
          )}
        </dl>
      )}
      {data.state.serverSwitch && (
        <details className={s.switchDetails}>
          <summary>Подробности переключения</summary>
          <dl className={s.metrics}>
            {(
              [
                ["Команда Selector", "commandMs"],
                ["Подтверждение маршрута", "routeReadyMs"],
                ["Первый HTTPS-ответ", "firstRequestMs"],
                ["Исчезло соединений¹", "closedConnections"],
              ] as const
            ).map(([label, key]) => {
              const value = data.state.serverSwitch?.metrics[key];
              return (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>
                    {value == null
                      ? "—"
                      : key === "closedConnections"
                        ? value
                        : value.toFixed(1) + " мс"}
                  </dd>
                </div>
              );
            })}
          </dl>
          <small>¹ По снимкам Clash API, включая обычные завершения.</small>
        </details>
      )}
    </section>
  );
}
