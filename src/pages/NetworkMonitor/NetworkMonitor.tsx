import { useState, useEffect } from "react";
import type { Snapshot } from "@/shared/api/contracts";
import type { MonitorSummary } from "@/shared/api/monitor";
import { useCommands, useBusy } from "@/entities/client";
import { Panel } from "@/shared/ui/Panel";
import { Switch } from "@/shared/ui/Switch";
import { Button } from "@/shared/ui/Button";
import { ConnectionTable } from "./ConnectionTable";
import { TrafficStats } from "./TrafficStats";
import s from "./Monitor.module.scss";

export function NetworkMonitor({ data }: { data: Snapshot }) {
  const [summary, setSummary] = useState<MonitorSummary | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [days, setDays] = useState(1);
  const { act } = useCommands(),
    busy = !!useBusy();
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) setRevision((v) => v + 1);
    };
    const unsubscribe = window.vpn.onMonitor(refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  useEffect(() => {
    let active = true;
    window.vpn
      .monitorSummary(days)
      .then((s) => {
        if (active) {
          setSummary(s);
          setError("");
        }
      })
      .catch(() => {
        if (active) setError("Не удалось открыть локальную статистику.");
      });
    return () => {
      active = false;
    };
  }, [
    days,
    revision,
    data.state.engine,
    data.state.phase,
    data.state.startedAt,
  ]);
  if (error)
    return (
      <Panel role="alert">
        {error}{" "}
        <Button onClick={() => setRevision((v) => v + 1)}>Повторить</Button>
      </Panel>
    );
  if (!summary) return <p>Загрузка монитора…</p>;
  const prefs = summary.settings;
  const configure = (patch: Partial<typeof prefs>) =>
    act("monitor-settings", () =>
      window.vpn.monitorSettings({ ...prefs, ...patch }),
    );
  return (
    <div>
      <Panel>
        <div className={s.settings}>
          <div>
            <h2>Мониторинг сети</h2>
            <small>
              {prefs.enabled
                ? "Сбор работает во время работы клиента."
                : "Сбор остановлен. Сохранённая статистика доступна ниже."}
            </small>
          </div>
          <Switch
            aria-label="Мониторинг сети"
            checked={prefs.enabled}
            disabled={busy}
            onChange={(e) => configure({ enabled: e.target.checked })}
          />
        </div>
        <div className={s.options}>
          <label>
            Срок хранения{" "}
            <select
              value={prefs.retention}
              disabled={busy}
              onChange={(e) => configure({ retention: Number(e.target.value) })}
            >
              {[1, 7, 30, 90].map((d) => (
                <option key={d} value={d}>
                  {d} {d === 1 ? "день" : "дней"}
                </option>
              ))}
            </select>
          </label>
          <div className={s.heading}>
            История доменов и соединений{" "}
            <Switch
              aria-label="История доменов и соединений"
              checked={prefs.history}
              disabled={busy}
              onChange={(e) => configure({ history: e.target.checked })}
            />
          </div>
          <Button
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  "Очистить локальную статистику и историю соединений?",
                )
              )
                void act(
                  "monitor-clear",
                  () => window.vpn.monitorClear(),
                  "Локальная статистика очищена",
                );
            }}
          >
            Очистить статистику
          </Button>
        </div>
        {summary.issue && <small role="status">{summary.issue}</small>}
      </Panel>
      {prefs.enabled && (
        <ConnectionTable
          revision={revision}
          engine={summary.engine}
          data={data}
        />
      )}
      <TrafficStats data={summary} days={days} setDays={setDays} />
      {prefs.history && (
        <Panel>
          <h2>История наблюдений</h2>
          <small>
            Последние 100 из сохранённых соединений. Отключение истории удаляет
            записи.
          </small>
          {summary.history.length ? (
            <table className={s.totals}>
              <thead>
                <tr>
                  <th>Замечено</th>
                  <th>Приложение</th>
                  <th>Домен</th>
                  <th>IP назначения</th>
                </tr>
              </thead>
              <tbody>
                {summary.history.map((r, i) => (
                  <tr key={i}>
                    <td>{new Date(r.time).toLocaleString()}</td>
                    <td>{r.process || "—"}</td>
                    <td>{r.domain || "—"}</td>
                    <td>{r.ip || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>Записей пока нет.</p>
          )}
        </Panel>
      )}
    </div>
  );
}
