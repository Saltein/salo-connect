import { useState } from "react";
import { useBusy, useCommands } from "@/entities/client";
import {
  modes,
  qualityDefaults,
  type QualitySettings as Settings,
  type Weights,
} from "@/shared/api/quality";
import type { Snapshot } from "@/shared/api/contracts";
import { Button } from "@/shared/ui/Button";
import s from "./Quality.module.scss";

export function QualitySettings({ data }: { data: Snapshot }) {
  const saved = data.quality ?? qualityDefaults;
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const q = { ...saved, ...draft };
  const { act } = useCommands(),
    busy = useBusy();
  function field<K extends keyof Settings>(key: K, value: Settings[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }
  const numeric = (
    key: "intervalMinutes" | "cooldownMinutes" | "hysteresisPercent",
    label: string,
    min: number,
    max: number,
  ) => (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        value={q[key]}
        onChange={(e) => field(key, e.target.valueAsNumber)}
      />
    </label>
  );
  return (
    <details className={s.settings}>
      <summary>Автовыбор и параметры проверки</summary>
      <fieldset disabled={!!busy || data.probing}>
        <label>
          Режим
          <select
            value={q.mode}
            onChange={(e) => field("mode", e.target.value as Settings["mode"])}
          >
            {modes.map((m) => (
              <option key={m} value={m}>
                {m === "Off" ? "Выключен" : m}
              </option>
            ))}
          </select>
        </label>
        <label>
          Серверы для автовыбора
          <select
            value={q.group}
            onChange={(e) => field("group", e.target.value)}
          >
            <option value="">Все доступные</option>
            {q.groups.map((g) => (
              <option key={g.name}>{g.name}</option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={q.background || q.mode !== "Off"}
            disabled={q.mode !== "Off"}
            onChange={(e) => field("background", e.target.checked)}
          />{" "}
          Фоновые проверки
        </label>
        {numeric("intervalMinutes", "Интервал проверок, мин", 5, 1440)}
        {numeric("cooldownMinutes", "Пауза после переключения, мин", 1, 1440)}
        {numeric("hysteresisPercent", "Минимальное улучшение оценки, %", 1, 90)}
        {q.mode === "Custom" && (
          <fieldset>
            <legend>Веса метрик</legend>
            {(
              Object.entries({
                latency: q.delayMethod === "tcp" ? "TCP ping" : "HTTPS GET",
                connect: "Подтверждение CONNECT",
                http: "HTTP GET",
                warm: "HTTPS Keep-Alive",
                jitter: "Джиттер GET",
                failures: "Ошибки запросов",
                services: "Доступность сервисов",
                throughput: "Загрузка",
              }) as [keyof Weights, string][]
            ).map(([k, label]) => (
              <label key={k}>
                {label}
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={q.weights[k]}
                  onChange={(e) =>
                    field("weights", {
                      ...q.weights,
                      [k]: e.target.valueAsNumber,
                    })
                  }
                />
              </label>
            ))}
          </fieldset>
        )}
        <details>
          <summary>Тестовые ресурсы</summary>
          {(["httpsUrl", "httpUrl", "downloadUrl"] as const).map((key, i) => (
            <label key={key}>
              {["HTTPS GET", "HTTP GET", "HTTPS для ручной загрузки"][i]}
              <input
                type="url"
                value={q[key]}
                onChange={(e) => field(key, e.target.value)}
              />
            </label>
          ))}
          <label>
            Сервисы, до 6 URL по одному на строку
            <textarea
              value={q.services.join("\n")}
              onChange={(e) => field("services", e.target.value.split("\n"))}
            />
          </label>
        </details>

        <Button
          disabled={!Object.keys(draft).length}
          onClick={async () => {
            const ok = await act(
              "quality-settings",
              async () => {
                await window.vpn.qualitySettings({
                  ...q,
                  services: q.services.map((x) => x.trim()).filter(Boolean),
                });
                return true;
              },
              "Параметры проверки сохранены",
            );
            if (ok) setDraft({});
          }}
        >
          Сохранить параметры
        </Button>
      </fieldset>
    </details>
  );
}
