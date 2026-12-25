import { ZapretFilterSettings } from "./ZapretFilterSettings";
import { defaultZapretFilters } from "@/shared/api/zapret";
import s from "./ZapretSettings.module.scss";
import { useBusy, useCommands } from "@/entities/client";
import type { Snapshot, ZapretMode } from "@/shared/api/contracts";
import { Button } from "@/shared/ui/Button";
import { Panel } from "@/shared/ui/Panel";
import controls from "@/shared/styles/controls.module.scss";

export function ZapretSettings({ data }: { data: Snapshot }) {
  const { act } = useCommands();
  const busy = useBusy();
  const status = data.zapret;
  if (!status) return null;
  const set = (mode: ZapretMode) =>
    act("zapret", () => window.vpn.setZapret(mode));
  const disabled = !!busy || !!data.loadingError || status.checking;
  const filters = data.zapretFilters ?? defaultZapretFilters;
  return (
    <Panel>
      <div className={controls["setting-row"]}>
        <div>
          <h2>Zapret для Discord и YouTube</h2>
          <small>
            {status.supported
              ? "Выбранные сервисы открываются напрямую даже при включённом VPN. После смены режима заново откройте видео или голосовой канал."
              : "Сборка Flowseal с драйвером WinDivert доступна для Windows x64."}
          </small>
        </div>
        {status.supported && (
          <select
            aria-label="Сервисы для Zapret"
            value={data.zapretMode ?? "off"}
            disabled={disabled}
            onChange={(e) => void set(e.target.value as ZapretMode)}
          >
            <option value="off">Выключен</option>
            <option value="youtube">Только YouTube</option>
            <option value="discord">Только Discord</option>
            <option value="both">Discord и YouTube</option>
          </select>
        )}
      </div>
      {status.supported && (
        <div className={controls["setting-row"]}>
          <div aria-live="polite">
            <small>
              {status.running
                ? "Запущен Zapret " + status.running
                : "Zapret остановлен."}{" "}
              {status.checking
                ? "Проверяем релизы Flowseal…"
                : status.installed
                  ? "Установлена версия " + status.installed + "."
                  : "Установленной версии нет."}
            </small>
            {status.updateError && (
              <small>Обновление: {status.updateError}</small>
            )}
            {status.error && <small>{status.error}</small>}
          </div>
          <div className={controls["button-row"]}>
            {data.zapretMode &&
              data.zapretMode !== "off" &&
              status.mode !== data.zapretMode && (
                <Button
                  disabled={disabled}
                  onClick={() => set(data.zapretMode!)}
                >
                  Повторить запуск
                </Button>
              )}
            <Button
              disabled={disabled}
              onClick={() =>
                act("zapret-update", () => window.vpn.checkZapret())
              }
            >
              Проверить обновления
            </Button>
          </div>
        </div>
      )}
      {status.supported && (
        <>
          <details className={s.filters}>
            <summary>Стратегия и фильтры</summary>
            <ZapretFilterSettings
              key={JSON.stringify(filters)}
              saved={filters}
              disabled={disabled}
            />
          </details>
          <div className={controls["setting-row"]}>
            <div>
              <b>Проверка доступности</b>
              <small>
                {status.running
                  ? "HTTPS-проверка выбранных сервисов с текущими настройками."
                  : "Сначала включите Zapret."}
              </small>
            </div>
            <Button
              disabled={disabled || status.testing || !status.running}
              onClick={() => act("zapret-test", () => window.vpn.testZapret())}
            >
              {status.testing ? "Проверяем…" : "Проверить работу Zapret"}
            </Button>
          </div>
          <div aria-live="polite">
            {status.lastCheck && (
              <>
                <small>
                  Проверено в{" "}
                  {new Date(status.lastCheck.checkedAt).toLocaleTimeString()}.
                  Успешно {status.lastCheck.results.filter((r) => r.ok).length}{" "}
                  из {status.lastCheck.results.length}.
                </small>
                <ul className={s.results}>
                  {status.lastCheck.results.map((r) => (
                    <li key={r.name}>
                      {r.name} — {r.ok ? "доступен" : "ошибка"} · {r.detail} ·{" "}
                      {r.ms} мс
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}
