import { strategyLabel } from "@/shared/api/zapret";
import { ZapretTools } from "./ZapretTools";
import { useState } from "react";
import { useBusy, useCommands } from "@/entities/client";
import type { Snapshot, ZapretMode } from "@/shared/api/contracts";
import { Button } from "@/shared/ui/Button";
import { Panel } from "@/shared/ui/Panel";
import s from "./ZapretSettings.module.scss";

type Services = Exclude<ZapretMode, "off">;
const labels: Record<Services, string> = {
  both: "Discord и YouTube",
  discord: "Только Discord",
  youtube: "Только YouTube",
};

export function ZapretPanel({
  data,
  onSettings,
}: {
  data: Snapshot;
  onSettings: () => void;
}) {
  const { act } = useCommands();
  const busy = useBusy();
  const [selected, select] = useState<Services>();
  const status = data.zapret;
  if (!status?.supported) return null;
  const mode =
    status.mode !== "off"
      ? status.mode
      : (selected ?? data.zapretServices ?? "both");
  const name = status.engine === "rust" ? "Zapret-Rust" : "Zapret · Flowseal";
  const incomplete =
    status.rust && !(status.rust.cli && status.rust.core && status.rust.pack);
  if ((!status.installed || incomplete) && !status.running)
    return (
      <Panel className={s.compact}>
        <div className={s.heading}>
          <h2>{name}</h2>
          <Button onClick={onSettings}>
            {status.installed ? "К восстановлению" : "К установке"}
          </Button>
        </div>
        <small>
          {status.checking
            ? "Проверяем релизы…"
            : status.installed
              ? "Проверьте ядро и стратегии в настройках."
              : "YouTube и Discord напрямую, с VPN или без него."}
        </small>
      </Panel>
    );
  const disabled =
    !!busy || !!data.loadingError || status.testing || status.batch?.active;
  return (
    <Panel className={s.compact}>
      <div className={s.heading}>
        <h2>{name}</h2>
        <small aria-live="polite">
          {status.batch?.active
            ? "Проверка стратегий"
            : status.running
              ? "Запущен · " + status.running
              : "Остановлен"}
        </small>
      </div>
      {status.engine === "rust" && (
        <div className={s.actions}>
          <small>
            Стратегия ·{" "}
            {strategyLabel(data.zapretRustSettings?.strategy ?? "general")}
          </small>
          <Button onClick={onSettings}>Настроить</Button>
        </div>
      )}
      <div className={s.actions}>
        <select
          aria-label="Сервисы для отдельного запуска Zapret"
          value={mode}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value as Services;
            if (status.running) {
              void act("zapret", async () => {
                await window.vpn.setZapret(next);
                select(next);
              });
            } else select(next);
          }}
        >
          {Object.entries(labels).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <Button
          disabled={disabled}
          onClick={() => {
            select(mode);
            return act("zapret", () =>
              window.vpn.setZapret(status.running ? "off" : mode),
            );
          }}
        >
          {status.running ? "Остановить" : "Запустить"}
        </Button>
      </div>
      <small>
        {status.running
          ? "Новые соединения выбранных сервисов идут напрямую."
          : "Запустите Zapret, чтобы открывать выбранные сервисы в обход VPN."}
      </small>
      {status.error && <small role="alert">{status.error}</small>}
      <details className={s.debug}>
        <summary>
          Диагностика{status.error || status.updateError ? " · ошибка" : ""}
        </summary>
        <small>
          {status.checking
            ? "Проверяем обновления…"
            : "Установленная версия: " + (status.installed ?? "нет данных")}
        </small>
        {status.updateError && <p>Обновление: {status.updateError}</p>}
        <ZapretTools data={data} />
        {status.diagnostics?.length ? (
          <ol>
            {status.diagnostics.map(({ at, message }, i) => (
              <li key={i}>
                <time>{new Date(at).toLocaleTimeString()}</time> {message}
              </li>
            ))}
          </ol>
        ) : (
          <small>Событий запуска пока нет.</small>
        )}
      </details>
    </Panel>
  );
}
