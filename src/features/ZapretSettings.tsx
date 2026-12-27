import { ZapretFilterSettings } from "./ZapretFilterSettings";
import {
  defaultRustSettings,
  strategies,
  strategyLabel,
} from "@/shared/api/zapret";
import { useBusy, useCommands } from "@/entities/client";
import type { Snapshot, ZapretEngine } from "@/shared/api/contracts";
import { Button } from "@/shared/ui/Button";
import { Panel } from "@/shared/ui/Panel";
import { Switch } from "@/shared/ui/Switch";
import s from "./ZapretSettings.module.scss";

export function ZapretSettings({ data }: { data: Snapshot }) {
  const { act } = useCommands();
  const busy = useBusy();
  const status = data.zapret;
  if (!status) return null;
  const { engine, supported, checking, installed, running, available } = status;
  const rust = engine === "rust" ? status.rust : undefined;
  const settings = data.zapretRustSettings ?? defaultRustSettings;
  const repair = installed && rust && !(rust.core && rust.pack && rust.cli);
  const auto = data.zapretAutoUpdate ?? true;
  const disabled =
    !!busy ||
    !!data.loadingError ||
    checking ||
    status.testing ||
    !!status.batch?.active;
  const options = (next: ZapretEngine, enabled: boolean) =>
    act("zapret-options", () => window.vpn.setZapretOptions(next, enabled));
  return (
    <Panel id="zapret-settings" className={s.compact}>
      <div className={s.heading}>
        <h2>Zapret для Discord и YouTube</h2>
        {supported &&
          (data.platform === "win32" ? (
            <select
              aria-label="Сборка Zapret"
              disabled={disabled || !!running}
              value={engine}
              onChange={(event) =>
                void options(event.target.value as ZapretEngine, auto)
              }
            >
              <option value="flowseal">Flowseal</option>
              <option value="rust">Zapret-Rust</option>
            </select>
          ) : (
            <b>Zapret-Rust</b>
          ))}
      </div>
      {!supported ? (
        <small>Zapret доступен на Windows и Linux x64.</small>
      ) : (
        <>
          <small>
            {running && data.platform === "win32"
              ? "Для смены сборки остановите Zapret на главном экране."
              : "Запуск и выбор сервисов находятся на главном экране."}
            {data.platform === "linux" &&
              " Для запуска нужны polkit и выбранный фаервол."}
          </small>
          {engine === "rust" && !installed && (
            <small>
              Вместе с Zapret-Rust установятся ядро zapret2 v1.0.8 и набор из{" "}
              {strategies.length} стратегий 2.0.0.
            </small>
          )}
          <div className={s.actions}>
            <div aria-live="polite">
              <b>
                {repair
                  ? "Комплект требует восстановления"
                  : installed
                    ? "Установлена версия " + installed
                    : "Сборка не установлена"}
              </b>
              {rust && installed && (
                <small>
                  CLI {rust.cli ? installed : "не прошёл проверку"} · Ядро{" "}
                  {rust.core ? "v1.0.8" : "не найдено или повреждено"} ·
                  Стратегии{" "}
                  {rust.pack
                    ? "2.0.0 (" + strategies.length + ")"
                    : "не найдены или повреждены"}
                </small>
              )}
              {checking ? (
                <small>Проверяем релиз, ядро и стратегии…</small>
              ) : (
                available &&
                available !== installed && (
                  <small>Последний релиз · {available}</small>
                )
              )}
              {running && installed && installed !== running && (
                <small>
                  Сейчас работает {running}. Новая версия применится при
                  следующем запуске Zapret.
                </small>
              )}
            </div>
            <Button
              variant={installed ? "secondary" : "primary"}
              disabled={disabled}
              onClick={() =>
                act("zapret-update", () => window.vpn.checkZapret())
              }
            >
              {repair
                ? "Восстановить комплект"
                : !installed
                  ? "Установить"
                  : available && available !== installed
                    ? "Обновить"
                    : "Проверить обновления"}
            </Button>
          </div>
          <div className={s.actions}>
            <small>
              Автоматически обновлять установленную сборку при запуске
            </small>
            <Switch
              aria-label="Автообновление Zapret"
              checked={auto}
              disabled={disabled}
              onChange={(event) => void options(engine, event.target.checked)}
            />
          </div>
          {engine === "rust" && (
            <details className={s.filters}>
              <summary>
                Стратегия и настройки · {strategyLabel(settings.strategy)}
              </summary>
              <ZapretFilterSettings
                key={JSON.stringify(settings)}
                saved={settings}
                disabled={disabled}
                interfaces={
                  data.platform === "linux"
                    ? (rust?.interfaces ?? [])
                    : undefined
                }
              />
            </details>
          )}
          {status.updateError && (
            <small role="alert">{status.updateError}</small>
          )}
        </>
      )}
    </Panel>
  );
}
