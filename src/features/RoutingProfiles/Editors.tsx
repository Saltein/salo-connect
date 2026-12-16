import { SetPicker } from "./RuleSetLibrary";
import { useState } from "react";
import type { Snapshot } from "@/shared/api/contracts";
import {
  conditionLabels,
  type Field,
  type RoutingAction,
  type RoutingCondition,
} from "@/shared/api/routing";
import { Button } from "@/shared/ui/Button";
import { useCommands } from "@/entities/client";
import s from "./Profiles.module.scss";
export const newCondition = (): RoutingCondition => ({
  field: "suffix",
  value: "",
});
export const actions = {
  current: "Текущий VPN-сервер",
  direct: "Напрямую",
  server: "Конкретный сервер",
  group: "Группа серверов",
  auto: "Автовыбор по задержке",
  block: "Блокировать",
};
export function ActionEditor({
  value,
  onChange,
  data,
}: {
  value: RoutingAction;
  onChange: (a: RoutingAction) => void;
  data: Snapshot;
}) {
  const pool = value.type === "group" || value.type === "auto" ? value : null;
  return (
    <div className={s.line}>
      <select
        aria-label="Действие"
        value={value.type}
        onChange={(e) => {
          const type = e.target.value as RoutingAction["type"];
          if (type === "server") onChange({ type, id: data.selectedId });
          else if (type === "group" || type === "auto")
            onChange({ type, ids: data.selectedId ? [data.selectedId] : [] });
          else onChange({ type });
        }}
      >
        {Object.entries(actions).map(([v, n]) => (
          <option key={v} value={v}>
            {n}
          </option>
        ))}
      </select>
      {value.type === "server" && (
        <select
          aria-label="Целевой сервер"
          value={value.id}
          onChange={(e) => onChange({ type: "server", id: e.target.value })}
        >
          <option value="">Выберите сервер</option>
          {!data.profiles.some((p) => p.id === value.id) && value.id && (
            <option value={value.id}>Недоступный сервер</option>
          )}
          {data.profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.server}
            </option>
          ))}
        </select>
      )}
      {pool && (
        <>
          <select
            multiple
            aria-label="Состав группы"
            value={pool.ids}
            onChange={(e) => {
              const ids = Array.from(e.target.selectedOptions, (o) => o.value);
              const selected = pool.ids[0];
              onChange({
                ...pool,
                ids:
                  pool.type === "group" && ids.includes(selected)
                    ? [selected, ...ids.filter((id) => id !== selected)]
                    : ids,
              });
            }}
          >
            {data.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.server}
              </option>
            ))}
          </select>
          {pool.type === "group" && (
            <label>
              Сервер группы{" "}
              <select
                value={pool.ids[0] ?? ""}
                onChange={(e) =>
                  onChange({
                    ...pool,
                    ids: [
                      e.target.value,
                      ...pool.ids.filter((id) => id !== e.target.value),
                    ],
                  })
                }
              >
                {pool.ids.map((id) => (
                  <option key={id} value={id}>
                    {data.profiles.find((p) => p.id === id)?.name ??
                      "Недоступен"}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
    </div>
  );
}
const values: Partial<Record<Field, string[]>> = {
  network: ["tcp", "udp"],
  ipVersion: ["4", "6"],
  protocol: [
    "http",
    "tls",
    "quic",
    "stun",
    "bittorrent",
    "dtls",
    "ssh",
    "rdp",
    "ntp",
  ],
};
const hint: Partial<Record<Field, string>> = {
  portRange: "443-445",
  cidr: "192.0.2.0/24",
  ip: "192.0.2.1",
  domain: "example.org",
  suffix: "example.org",
  port: "443",
};
export function ConditionEditor({
  value,
  onChange,
  data,
  depth = 0,
}: {
  value: RoutingCondition;
  onChange: (v: RoutingCondition) => void;
  data: Snapshot;
  depth?: number;
}) {
  const { act } = useCommands();
  const [processes, setProcesses] = useState<string[]>([]);
  function changeKind(kind: string) {
    if (kind === "and" || kind === "or" || kind === "not") {
      const children = "operator" in value ? value.children : [value];
      onChange({
        operator: kind,
        children: kind === "not" && children.length > 1 ? [value] : children,
      });
      return;
    }
    const field = kind as Field;
    onChange({ field, value: values[field]?.[0] ?? "" });
  }
  const group = "operator" in value ? value : null;
  const field = "field" in value ? value.field : null;
  const setField = (v: string) => {
    if (field) onChange({ field, value: v });
  };
  return (
    <div className={s.condition}>
      <div className={s.line}>
        <select
          aria-label="Тип условия"
          value={group?.operator ?? field ?? ""}
          onChange={(e) => changeKind(e.target.value)}
        >
          {Object.entries(conditionLabels).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
          {["and", "or", "not"].map((op) => (
            <option key={op} disabled={depth >= 12} value={op}>
              {op.toUpperCase()}
            </option>
          ))}
        </select>
        {field &&
          "value" in value &&
          (field === "lan" ? null : ["geoSite", "geoIP", "ruleSet"].includes(
              field,
            ) ? (
            <>
              <SetPicker
                field={field}
                value={value.value}
                onChange={setField}
              />
              <Button
                onClick={async () => {
                  const r = await act("ruleset", () =>
                    window.vpn.importRuleSet(),
                  );
                  if (r) setField(r.id);
                }}
              >
                Импорт JSON / SRS
              </Button>
            </>
          ) : values[field] ? (
            <select
              aria-label="Значение"
              value={value.value}
              onChange={(e) => setField(e.target.value)}
            >
              {field === "protocol" && value.value === "dns" && (
                <option value="dns" disabled>
                  DNS обрабатывается отдельно
                </option>
              )}
              {values[field]?.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          ) : (
            <input
              aria-label="Значение условия"
              value={value.value}
              placeholder={hint[field]}
              onChange={(e) => setField(e.target.value)}
            />
          ))}
        {(field === "processName" || field === "processPath") && (
          <>
            <Button
              onClick={async () => {
                const paths = await act("pick", () => window.vpn.pickApps());
                if (paths?.length)
                  onChange({ field: "processPath", value: paths[0].value });
              }}
            >
              Исполняемый файл
            </Button>
            <Button
              onClick={async () =>
                setProcesses(
                  (await act("processes", () => window.vpn.processes())) ?? [],
                )
              }
            >
              Запущенные процессы
            </Button>
            <Button
              onClick={async () =>
                setProcesses(
                  (await act("installed", () =>
                    window.vpn.installedApplications(),
                  )) ?? [],
                )
              }
            >
              Установленные приложения
            </Button>
            {!!processes.length && (
              <select
                aria-label="Выберите процесс"
                value=""
                onChange={(e) => {
                  onChange({ field: "processPath", value: e.target.value });
                  setProcesses([]);
                }}
              >
                <option value="">Выберите процесс</option>
                {processes.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            )}
          </>
        )}
      </div>
      {group &&
        group.children.map((c, i) => (
          <div className={s.branch} key={i}>
            <ConditionEditor
              data={data}
              depth={depth + 1}
              value={c}
              onChange={(next) =>
                onChange({
                  ...group,
                  children: group.children.map((x, j) => (j === i ? next : x)),
                })
              }
            />
            {group.children.length > 1 && (
              <Button
                aria-label="Удалить условие"
                onClick={() =>
                  onChange({
                    ...group,
                    children: group.children.filter((_, j) => i !== j),
                  })
                }
              >
                ×
              </Button>
            )}
          </div>
        ))}
      {group && group.operator !== "not" && (
        <Button
          onClick={() =>
            onChange({
              ...group,
              children: [...group.children, newCondition()],
            })
          }
        >
          Добавить условие
        </Button>
      )}
    </div>
  );
}
