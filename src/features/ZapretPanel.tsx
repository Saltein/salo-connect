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

export function ZapretPanel({ data }: { data: Snapshot }) {
  const { act } = useCommands();
  const busy = useBusy();
  const [selected, select] = useState<Services>();
  const status = data.zapret;
  if (!status?.supported) return null;
  const mode =
    status.mode !== "off"
      ? status.mode
      : (selected ??
        (data.zapretMode && data.zapretMode !== "off"
          ? data.zapretMode
          : "both"));
  const disabled =
    !!busy ||
    !!data.loadingError ||
    status.checking ||
    status.testing ||
    status.batch?.active;
  return (
    <Panel className={s.compact}>
      <div className={s.heading}>
        <h2>Zapret</h2>
        <small aria-live="polite">
          {status.batch?.active
            ? "Проверка стратегий"
            : status.running
              ? "Запущен · " + status.running
              : "Остановлен"}
        </small>
      </div>
      <div className={s.actions}>
        <select
          aria-label="Сервисы для отдельного запуска Zapret"
          value={mode}
          disabled={disabled || !!status.running}
          onChange={(event) => select(event.target.value as Services)}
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
        {status.error && <p>{status.error}</p>}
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
