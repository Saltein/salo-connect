import { ZapretFilterSettings } from "./ZapretFilterSettings";
import { useState } from "react";
import {
  strategies,
  strategyLabel,
  type Strategy,
  defaultRustSettings,
  defaultZapretFilters,
} from "@/shared/api/zapret";
import s from "./ZapretSettings.module.scss";
import { useBusy, useCommands } from "@/entities/client";
import type { Snapshot } from "@/shared/api/contracts";
import { Button } from "@/shared/ui/Button";

export function ZapretTools({ data }: { data: Snapshot }) {
  const { act } = useCommands();
  const busy = useBusy();
  const [selected, setSelected] = useState<Strategy[]>([]);
  const status = data.zapret;
  if (!status) return null;
  const disabled = !!busy || !!data.loadingError || status.checking;
  const filters = data.zapretFilters ?? defaultZapretFilters;
  const rustSettings = data.zapretRustSettings ?? defaultRustSettings;
  const flowseal = status.engine === "flowseal";
  return (
    <div className={s.tools}>
      {flowseal && (
        <details className={s.filters}>
          <summary>Стратегия и фильтры</summary>
          <ZapretFilterSettings
            key={JSON.stringify(filters)}
            saved={filters}
            disabled={disabled}
          />
        </details>
      )}
      <div className={s.actions}>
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
      <details className={s.filters}>
        <summary>Проверить несколько стратегий</summary>
        <p>
          Проверка по очереди запустит стратегии для выбранных сервисов, затем
          вернёт исходный режим. При выключенном Zapret проверяются оба сервиса.{" "}
          {data.platform === "linux" &&
            "При каждом запуске polkit может запросить подтверждение."}
        </p>
        <fieldset disabled={disabled || status.batch?.active}>
          <label>
            <input
              type="checkbox"
              checked={selected.length === strategies.length}
              onChange={(e) =>
                setSelected(e.target.checked ? [...strategies] : [])
              }
            />
            Выбрать все ({strategies.length})
          </label>
          {strategies.map((id) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={selected.includes(id)}
                onChange={(e) =>
                  setSelected(
                    e.target.checked
                      ? [...selected, id]
                      : selected.filter((s) => s !== id),
                  )
                }
              />
              {strategyLabel(id)}
            </label>
          ))}
          <Button
            disabled={!selected.length || !status.installed}
            onClick={() =>
              act("zapret-batch", () =>
                window.vpn.testZapretStrategies(selected),
              )
            }
          >
            Проверить выбранные ({selected.length})
          </Button>
        </fieldset>
        {status.batch?.active && (
          <>
            <small>
              {status.batch.current} · завершено {status.batch.rows.length} из{" "}
              {status.batch.total}
            </small>
            <Button
              onClick={() =>
                act("zapret-cancel", () => window.vpn.cancelZapretTests())
              }
            >
              Остановить проверку
            </Button>
          </>
        )}
        {status.batch?.rows.map((row) => (
          <div key={row.strategy}>
            <b>
              {strategyLabel(row.strategy)}
              {row.results.length
                ? " · доступно " +
                  row.results.filter((r) => r.ok).length +
                  " из " +
                  row.results.length
                : ""}
            </b>
            {!flowseal && !row.error && !status.batch?.active && (
              <Button
                disabled={
                  disabled ||
                  status.testing ||
                  row.strategy === rustSettings.strategy
                }
                onClick={() =>
                  act(
                    "zapret-filters",
                    () =>
                      window.vpn.setZapretRustSettings({
                        ...rustSettings,
                        strategy: row.strategy,
                      }),
                    "Стратегия сохранена",
                  )
                }
              >
                {row.strategy === rustSettings.strategy
                  ? "Выбрана"
                  : "Выбрать стратегию"}
              </Button>
            )}
            <small>
              {row.error ||
                row.results
                  .map(
                    (r) =>
                      r.name +
                      " — " +
                      (r.ok ? "доступен" : "ошибка") +
                      " (" +
                      r.detail +
                      ", " +
                      r.ms +
                      " мс)",
                  )
                  .join(" · ")}
            </small>
          </div>
        ))}
      </details>
      <div aria-live="polite">
        {status.lastCheck && (
          <>
            <small>
              Проверено в{" "}
              {new Date(status.lastCheck.checkedAt).toLocaleTimeString()}.
              Успешно {status.lastCheck.results.filter((r) => r.ok).length} из{" "}
              {status.lastCheck.results.length}.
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
    </div>
  );
}
