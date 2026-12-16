import type { MonitorSummary, Traffic } from "@/shared/api/monitor";
import { Panel } from "@/shared/ui/Panel";
import s from "./Monitor.module.scss";
const units = ["Б", "КиБ", "МиБ", "ГиБ", "ТиБ", "ПиБ"];
const fmt = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
export function bytes(n: number | null) {
  if (n === null) return "—";
  const i = Math.max(
    0,
    Math.min(units.length - 1, Math.floor(Math.log(n || 1) / Math.log(1024))),
  );
  return fmt.format(n / 1024 ** i) + " " + units[i];
}
function SpeedChart({
  points,
  source,
}: {
  points: MonitorSummary["chart"];
  source: "core" | "system";
}) {
  const values = points.map((p) => p[source]);
  const peak = Math.max(
    1,
    ...values.flatMap((p) => [p.download ?? 0, p.upload ?? 0]),
  );
  const first = points[0]?.time ?? 0;
  const span = Math.max(4000, (points.at(-1)?.time ?? first) - first);
  const line = (k: keyof Traffic) => {
    let path = "",
      last: number | null = null;
    values.forEach((v, i) => {
      const value = v[k];
      if (value !== null)
        path +=
          (last === null ? "M" : "L") +
          ((points[i].time - first) * 400) / span +
          " " +
          (52 - (50 * value) / peak) +
          " ";
      last = value;
    });
    return path;
  };
  return (
    <svg
      className={s.chart}
      role="img"
      aria-label="Скорость загрузки и отдачи за последние замеры"
      viewBox="0 0 400 55"
      preserveAspectRatio="none"
    >
      <path d="M0 52 H400" stroke="var(--line)" />
      <path d={line("download")} stroke="var(--good)" />
      <path d={line("upload")} stroke="var(--pink-ink)" />
    </svg>
  );
}
export function TrafficStats({
  data,
  days,
  setDays,
}: {
  data: MonitorSummary;
  days: number;
  setDays: (days: number) => void;
}) {
  return (
    <>
      <div className={s.cards}>
        {(["core", "system"] as const).map((source) => (
          <Panel key={source}>
            <h2>{source === "core" ? "Трафик ядра" : "Трафик системы"}</h2>
            <small>
              {source === "core"
                ? data.settings.enabled
                  ? (data.engine ?? "Нет активного ядра")
                  : "Мониторинг выключен"
                : "Счётчики интерфейсов ОС, включая сетевые накладные расходы"}
            </small>
            <div className={s.rates}>
              {(["download", "upload"] as const).map((k) => (
                <div key={k}>
                  <small>{k === "download" ? "↓ Загрузка" : "↑ Отдача"}</small>
                  <strong>
                    {bytes(data.rate[source][k])}
                    {data.rate[source][k] !== null && "/с"}
                  </strong>
                </div>
              ))}
            </div>
            <SpeedChart points={data.chart} source={source} />
            <table className={s.totals}>
              <thead>
                <tr>
                  <th>Период</th>
                  <th>Загружено</th>
                  <th>Отправлено</th>
                </tr>
              </thead>
              <tbody>
                {[
                  {
                    label:
                      source === "core" ? "Сессия ядра" : "С начала наблюдения",
                    value: data.session[source],
                  },
                  ...data.periods.map((p) => ({
                    label: p.days === 1 ? "Сегодня" : "За " + p.days + " дней",
                    value: p[source],
                  })),
                ].map(({ label, value }) => (
                  <tr key={label}>
                    <td>{label}</td>
                    <td>{bytes(value.download)}</td>
                    <td>{bytes(value.upload)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        ))}
      </div>
      <Panel>
        <div className={s.heading}>
          <h2>Распределение трафика ядра</h2>
          <select
            aria-label="Период распределения"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            <option value={1}>Сегодня</option>
            <option value={7}>7 дней</option>
            <option value={30}>30 дней</option>
          </select>
        </div>
        <small>
          Для sing-box учтены соединения, попавшие в замер. Короткие соединения
          могут попасть только в общий счётчик. Для Xray используются счётчики
          выходов. Если мониторинг включён во время сессии Xray,
          переподключитесь для их активации.
        </small>
        <small>
          Показаны до 50 крупнейших групп. Итоги включают сохранённые интервалы
          наблюдения за выбранные дни.
        </small>
        <div className={s.groups}>
          {(["app", "server", "route"] as const).map((category) => (
            <div key={category}>
              <h3>
                {
                  {
                    app: "Приложения",
                    server: "Серверы",
                    route: "VPN и напрямую",
                  }[category]
                }
              </h3>
              {data.groups.some((r) => r.category === category) ? (
                <table className={s.totals}>
                  <thead>
                    <tr>
                      <th>Название</th>
                      <th>↓</th>
                      <th>↑</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.groups
                      .filter((r) => r.category === category)
                      .map((r) => (
                        <tr key={r.name}>
                          <td>{r.name}</td>
                          <td>{bytes(r.traffic.download)}</td>
                          <td>{bytes(r.traffic.upload)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              ) : (
                <small>Нет данных за период</small>
              )}
            </div>
          ))}
        </div>
      </Panel>
    </>
  );
}
