import { useEffect, useRef, useState } from "react";
import type { MonitorConnection, MonitorPage } from "@/shared/api/monitor";
import type { Snapshot } from "@/shared/api/contracts";
import {
  presets,
  type RoutingCondition,
  type RoutingAction,
} from "@/shared/api/routing";
import { useCommands } from "@/entities/client";
import { ActionEditor } from "@/features/RoutingProfiles/Editors";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { bytes } from "./TrafficStats";
import s from "./Monitor.module.scss";

const filters = {
  app: "Приложение",
  domain: "Домен",
  server: "Сервер",
  route: "Маршрут или правило",
};
const columns = [
  "Приложение",
  "PID",
  "Домен",
  "IP назначения",
  "Порт",
  "Протокол",
  "Outbound",
  "VPN-сервер",
  "Правило",
  "Начало",
  "Загружено",
  "Отправлено",
];
const height = 30;
type RuleKind = "domain" | "process" | "both";
function RuleDialog({
  row,
  kind,
  data,
  close,
}: {
  row: MonitorConnection;
  kind: RuleKind;
  data: Snapshot;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [profile, setProfile] = useState(
    data.routingProfiles.find((p) => p.id === data.appliedRouting?.id)?.id ??
      "",
  );
  const [action, setAction] = useState<RoutingAction>({ type: "current" });
  const [saving, setSaving] = useState(false);
  const { act } = useCommands();
  const domain = { field: "domain", value: row.domain } as const;
  const process = { field: "processName", value: row.process } as const;
  const condition: RoutingCondition =
    kind === "domain"
      ? domain
      : kind === "process"
        ? process
        : { operator: "and", children: [domain, process] };
  const name = (
    kind === "both"
      ? row.process + " · " + row.domain
      : kind === "process"
        ? row.process
        : row.domain
  ).slice(0, 160);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  async function save() {
    setSaving(true);
    const saved = await act(
      "monitor-rule",
      async () => {
        const existing = data.routingProfiles.find((p) => p.id === profile);
        if (profile && !existing) throw Error("Профиль больше недоступен");
        const base = existing ?? {
          ...(data.appliedRouting ?? presets[0]),
          id: crypto.randomUUID(),
          name: ("Network Monitor · " + name).slice(0, 160),
        };
        return window.vpn.saveRouting({
          ...base,
          rules: [
            { id: crypto.randomUUID(), name, enabled: true, condition, action },
            ...base.rules,
          ],
        });
      },
      (p) =>
        "Правило сохранено в «" +
        p.name +
        "». Примените профиль в разделе маршрутизации.",
    );
    if (saved) close();
    else setSaving(false);
  }
  return (
    <dialog ref={dialog} onCancel={close} className={s.dialog}>
      <h2>Правило маршрутизации</h2>
      <p>{name}</p>
      <label>
        Профиль{" "}
        <select value={profile} onChange={(e) => setProfile(e.target.value)}>
          <option value="">
            Новая копия · {data.appliedRouting?.name ?? presets[0].name}
          </option>
          {data.routingProfiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <ActionEditor data={data} value={action} onChange={setAction} />
      <small>
        Правило будет первым в профиле. Применение доступно в разделе
        маршрутизации.
      </small>
      <div className={s.heading}>
        <Button onClick={close}>Отмена</Button>
        <Button disabled={saving} variant="primary" onClick={save}>
          Сохранить правило
        </Button>
      </div>
    </dialog>
  );
}
export function ConnectionTable({
  revision,
  engine,
  data,
}: {
  revision: number;
  engine: string | null;
  data: Snapshot;
}) {
  const [query, setQuery] = useState({
    app: "",
    domain: "",
    server: "",
    route: "",
  });
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<MonitorPage | null>(null);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    row: MonitorConnection;
  } | null>(null);
  const [rule, setRule] = useState<{
    row: MonitorConnection;
    kind: RuleKind;
  } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const { act } = useCommands();
  useEffect(() => {
    let active = true;
    if (engine !== "sing-box") {
      setPage(null);
      return;
    }
    const timer = setTimeout(
      () =>
        window.vpn
          .monitorRows({ ...query, offset })
          .then((p) => {
            if (active) {
              setPage(p);
              setError("");
            }
          })
          .catch(() => {
            if (active) {
              setPage(null);
              setError("Не удалось прочитать список соединений.");
            }
          }),
      40,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, offset, revision, engine, data.state.phase, data.state.startedAt]);
  useEffect(() => {
    if (!menu) return;
    const dismiss = () => setMenu(null);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    window.addEventListener("click", dismiss);
    window.addEventListener("keydown", key);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      window.removeEventListener("click", dismiss);
      window.removeEventListener("keydown", key);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [menu]);
  function open(row: MonitorConnection, x: number, y: number) {
    setMenu({
      row,
      x: Math.max(4, Math.min(x, innerWidth - 280)),
      y: Math.max(4, Math.min(y, innerHeight - 218)),
    });
  }
  const r = menu?.row;
  return (
    <Panel>
      <div className={s.heading}>
        <h2>Активные соединения</h2>
        {page?.count != null && <span>{page.count}</span>}
      </div>
      {engine === "sing-box" ? (
        <>
          <div className={s.filters}>
            {(Object.keys(filters) as (keyof typeof filters)[]).map((k) => (
              <input
                key={k}
                aria-label={filters[k]}
                placeholder={filters[k]}
                maxLength={256}
                value={query[k]}
                onChange={(e) => {
                  setQuery({ ...query, [k]: e.target.value });
                  setOffset(0);
                  if (viewport.current) viewport.current.scrollTop = 0;
                }}
              />
            ))}
          </div>
          {error && <p role="alert">{error}</p>}
          <div
            className={s.viewport}
            ref={viewport}
            onScroll={(e) =>
              setOffset(
                Math.floor(e.currentTarget.scrollTop / height / 24) * 24,
              )
            }
          >
            <div
              role="table"
              aria-label="Соединения"
              aria-rowcount={(page?.count ?? 0) + 1}
              className={s.grid}
            >
              <div role="row" className={s.columns} style={{ height }}>
                {columns.map((c) => (
                  <b role="columnheader" key={c}>
                    {c}
                  </b>
                ))}
              </div>
              <div
                className={s.body}
                style={{ height: (page?.count ?? 0) * height }}
              >
                {page?.rows.map((row, i) => (
                  <div
                    role="row"
                    aria-rowindex={page.offset + i + 2}
                    key={row.id}
                    className={s.row}
                    style={{ height, top: (page.offset + i) * height }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      open(row, e.clientX, e.clientY);
                    }}
                  >
                    <span role="cell">
                      <button
                        aria-label={
                          "Действия соединения " +
                          (row.domain || row.ip || row.id)
                        }
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          open(row, rect.left, rect.bottom);
                        }}
                      >
                        ⋮
                      </button>
                      {page.icons[row.id] && (
                        <img alt="" src={page.icons[row.id]} />
                      )}{" "}
                      {row.process || "—"}
                    </span>
                    {[
                      row.pid,
                      row.domain,
                      row.ip,
                      row.port,
                      row.protocol,
                      row.outbound,
                      row.server,
                      row.rule,
                      row.start === null
                        ? null
                        : new Date(row.start).toLocaleString(),
                      bytes(row.download),
                      bytes(row.upload),
                    ].map((v, i) => (
                      <span key={i} role="cell" title={String(v ?? "")}>
                        {v || "—"}
                      </span>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>
          {!page?.count && (
            <small>
              {page?.count === 0
                ? "Соединений по этим фильтрам нет."
                : "Ожидание снимка соединений…"}
            </small>
          )}
        </>
      ) : (
        <small>
          {engine === "xray"
            ? "StatsService Xray предоставляет счётчики трафика. Список активных соединений недоступен."
            : "Подключите VPN для просмотра соединений."}
        </small>
      )}
      {menu && r && (
        <div
          role="group"
          aria-label="Действия соединения"
          className={s.menu}
          style={{ left: menu.x, top: menu.y }}
        >
          {(["domain", "process", "both"] as const).map((k) => (
            <button
              key={k}
              disabled={
                (k !== "process" && !r.domain) || (k !== "domain" && !r.process)
              }
              onClick={() => setRule({ row: r, kind: k })}
            >
              {
                {
                  domain: "Создать правило для домена",
                  process: "Создать правило для приложения",
                  both: "Создать комбинированное правило",
                }[k]
              }
            </button>
          ))}
          <button
            disabled={!r.domain && !r.ip}
            onClick={() =>
              act(
                "copy-address",
                () => {
                  const host = r.domain || r.ip;
                  return navigator.clipboard.writeText(
                    r.port
                      ? (host.includes(":") ? "[" + host + "]" : host) +
                          ":" +
                          r.port
                      : host,
                  );
                },
                "Адрес скопирован",
              )
            }
          >
            Скопировать адрес
          </button>
          <button
            onClick={() =>
              act(
                "close-connection",
                () => window.vpn.monitorClose(r.id),
                "Запрос на закрытие отправлен",
              )
            }
          >
            Закрыть соединение
          </button>
        </div>
      )}
      {rule && <RuleDialog data={data} {...rule} close={() => setRule(null)} />}
    </Panel>
  );
}
