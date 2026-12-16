import { Button } from "@/shared/ui/Button";
import { useState, useEffect } from "react";
import { useBusy, useCommands, useSession } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";
import { modes } from "@/entities/client";

import s from "./ConnectionPanel.module.scss";
export function ConnectionPanel({
  data,
  setTab,
}: {
  data: Snapshot;
  setTab: (tab: string) => void;
}) {
  const busy = useBusy();
  const pings = useSession((state) => state.pings);
  const { act } = useCommands();
  const [now, setNow] = useState(Date.now);
  const phase = data.state.phase,
    connected = phase === "connected";
  useEffect(() => {
    if (!connected) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [connected]);
  const selected = data.profiles.find((p) => p.id === data.selectedId);
  const uptime = connected
    ? Math.max(0, Math.floor((now - (data.state.startedAt ?? now)) / 1000))
    : 0;
  const connectionStatus = {
    idle: "Отключено",
    connected: "Подключено",
    connecting: "Подключение…",
    disconnecting: "Отключение…",
    error: "Ошибка",
  }[phase];
  const connectionTitle = {
    idle: "VPN отключён",
    error: "VPN отключён",
    connected: "VPN подключён",
    connecting: connectionStatus,
    disconnecting: connectionStatus,
  }[phase];
  return (
    <section className={s.hero} aria-labelledby="connection-title">
      <div
        className={s.status + " " + (connected ? s.online : "")}
        role="status"
      >
        <span className={s.dot} />
        {connectionStatus}
      </div>
      <div className={s["hero-mark"]} aria-hidden="true">
        <Icon name="pulse" size={35} />
      </div>
      <div>
        <h1 id="connection-title">{connectionTitle}</h1>
        <p>
          {selected ? selected.name : "Добавьте подписку и выберите сервер"}
        </p>
        <Button
          variant="primary"
          className={s.connect}
          disabled={
            !!busy ||
            data.updating ||
            phase === "connecting" ||
            phase === "disconnecting" ||
            (!connected && (!selected || !data.coreVersion))
          }
          onClick={() =>
            act("vpn", () =>
              connected ? window.vpn.disconnect() : window.vpn.connect(),
            )
          }
        >
          <Icon name="power" size={17} />
          {connected
            ? "Отключиться"
            : phase === "connecting"
              ? "Подключение…"
              : phase === "disconnecting"
                ? "Отключение…"
                : "Подключиться"}
        </Button>
        {!data.coreVersion && (
          <button
            className={s["inline-link"] + " " + s["engine-link"]}
            onClick={() => setTab("settings")}
          >
            Настроить VPN-ядро <span aria-hidden="true">→</span>
          </button>
        )}
      </div>
      <dl className={s.metrics}>
        <div>
          <dt>Маршрутизация</dt>
          <dd>{modes.find((x) => x[0] === data.mode)?.[1]}</dd>
        </div>
        {selected && pings[selected.id]?.ms != null && (
          <div>
            <dt>Задержка</dt>
            <dd>{pings[selected.id].ms} мс</dd>
          </div>
        )}
        {connected && (
          <div>
            <dt>Время сессии</dt>
            <dd className={s["session-time"]}>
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
    </section>
  );
}
