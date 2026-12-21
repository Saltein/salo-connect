import type { QualitySample, QualitySettings } from "@/shared/api/quality";
import s from "./Quality.module.scss";
const duration = (ms: number | null) =>
  ms === null ? "—" : Math.round(ms) + " мс";
function chart(rows: QualitySample[], availability: boolean) {
  const values = rows.map((r) =>
    availability
      ? r.attempts
        ? (1 - r.failed / r.attempts) * 100
        : null
      : r.ms,
  );
  const max = availability ? 100 : Math.max(1, ...values.map((v) => v ?? 0));
  const label = availability ? "Успешные запросы" : "Задержка";
  return (
    <figure>
      <figcaption>
        {label} · 0–{Math.ceil(max)} {availability ? "%" : "мс"}
      </figcaption>
      <svg viewBox="0 0 240 40" role="img" aria-label={label}>
        {values.map((v, i) =>
          v === null ? null : (
            <rect
              key={i}
              x={(i * 240) / values.length}
              width={Math.min(16, 220 / values.length)}
              height={Math.max(1, (38 * v) / max)}
              y={40 - Math.max(1, (38 * v) / max)}
              fill="currentColor"
            >
              <title>
                {new Date(rows[i].at).toLocaleString()} · {Math.round(v)}{" "}
                {availability ? "%" : "мс"}
              </title>
            </rect>
          ),
        )}
      </svg>
    </figure>
  );
}
export function QualityHistory({
  rows,
  q,
}: {
  rows: QualitySample[];
  q: QualitySettings;
}) {
  const last = rows.at(-1);
  if (!last) return null;
  return (
    <details className={s.history}>
      <summary>
        Последняя проверка · {new Date(last.at).toLocaleString()}
      </summary>
      {last.error && <p>{last.error}</p>}
      <dl>
        {[
          ["Подтверждение TCP CONNECT ядром", duration(last.connectMs)],
          ["HTTP GET", duration(last.httpMs)],
          [
            q.delayMethod === "tcp" ? "TCP ping" : "Real delay · HTTPS GET",
            duration(last.ms),
          ],
          ["HTTPS GET с Keep-Alive", duration(last.warmMs)],
          ["Джиттер HTTPS GET", duration(last.jitterMs)],
          [
            "Неудачные запросы",
            last.attempts
              ? last.failed +
                "/" +
                last.attempts +
                " · " +
                Math.round((last.failed * 100) / last.attempts) +
                "%"
              : "—",
          ],
          [
            "Загрузка",
            last.mbps === null ? "—" : last.mbps.toFixed(2) + " Мбит/с",
          ],
          ...last.services.map((r) => [
            q.services[r.index],
            r.ms === null ? "Нет ответа" : duration(r.ms),
          ]),
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {chart(rows, false)}
      {chart(rows, true)}
    </details>
  );
}
