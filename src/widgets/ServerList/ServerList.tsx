import { isConnectionActive } from "@/entities/client";
import { ServerRow } from "@/entities/server";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { useState, useMemo } from "react";
import { useDispatch } from "react-redux";
import { useBusy, useCommands, useSession, session } from "@/entities/client";
import type { Snapshot, SwitchMode } from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";

import s from "./ServerList.module.scss";
export function ServerList({ data }: { data: Snapshot }) {
  const busy = useBusy();
  const pings = useSession((state) => state.pings);
  const running = data.state.tunnelRunning === true;
  const blocked =
    running ||
    data.state.trafficBlocked ||
    isConnectionActive(data.state.phase) ||
    !!busy;
  const { serverSwitch } = data.state;
  const { act } = useCommands();
  const dispatch = useDispatch();
  const [query, setQuery] = useState(""),
    [sort, setSort] = useState("original");
  const [switchMode, setSwitchMode] = useState<SwitchMode>("preserve");
  const canSwitch =
    (running || !!data.state.trafficBlocked) &&
    (!busy || busy === "select") &&
    (data.state.phase === "connected" || data.state.phase === "switching");
  const visible = useMemo(() => {
    const profiles = data.profiles.filter((p) =>
      `${p.name} ${p.server} ${p.type}`
        .toLowerCase()
        .includes(query.toLowerCase()),
    );
    if (sort === "ping")
      profiles.sort(
        (x, y) => (pings[x.id]?.ms ?? Infinity) - (pings[y.id]?.ms ?? Infinity),
      );
    else if (sort === "name")
      profiles.sort((x, y) => x.name.localeCompare(y.name, "ru"));
    return profiles;
  }, [data.profiles, query, sort, pings]);
  function ping(id?: string) {
    dispatch(session.actions.clearPings(id));
    return act(
      "ping",
      () => window.vpn.ping(id),
      (r) => "Проверено серверов: " + r.length,
    );
  }
  return (
    <Panel className={s.panel}>
      <div className={s["section-title"]}>
        <h2>Серверы</h2>
        {busy === "ping" ? (
          <Button
            className={s["pingButton"]}
            variant="secondary"
            onClick={() =>
              window.vpn
                .cancelPing()
                .catch((e) =>
                  dispatch(
                    session.actions.notice({ type: "error", text: String(e) }),
                  ),
                )
            }
          >
            Отменить проверку
          </Button>
        ) : (
          <Button
            className={s["pingButton"]}
            variant="secondary"
            disabled={
              blocked ||
              data.updating ||
              !data.coreVersion ||
              !data.profiles.some((p) => !p.sourceId?.startsWith("demo:"))
            }
            onClick={() => ping()}
          >
            <Icon name="pulse" />
            Проверить все
          </Button>
        )}
      </div>
      <div className={s.filters}>
        <div className={s.search}>
          <Icon name="search" size={16} />
          <input
            aria-label="Поиск сервера"
            placeholder="Поиск сервера"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <select
          aria-label="Сортировка"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="original">Порядок подписки</option>
          <option value="ping">По задержке</option>
          <option value="name">По названию</option>
        </select>
      </div>
      {running && (
        <div className={s.switchMode}>
          <label htmlFor="server-switch-mode">Смена сервера</label>
          <select
            id="server-switch-mode"
            value={switchMode}
            onChange={(e) => setSwitchMode(e.target.value as SwitchMode)}
          >
            <option value="preserve">
              Сохранить соединения по возможности
            </option>
            <option value="new-connections">
              Сразу переключить новые соединения
            </option>
            <option value="force">
              Закрыть прежние соединения после проверки
            </option>
          </select>
        </div>
      )}
      {serverSwitch && (
        <div className={s.hint} role="status">
          {data.profiles.find((p) => p.id === serverSwitch.targetId)?.name}
          {" · "}
          {
            {
              queued: "В очереди",
              checking: "Подготовка переключения",
              selecting: "Выполняется команда Selector",
              restarting: "Защищённое переподключение",
              verifying: "Проверяется HTTPS через новый маршрут",
              closing: "Закрываются прежние соединения",
              "rolling-back": "Восстанавливается прежний сервер",
              done: "Переключение завершено",
              unchanged: "Этот сервер уже выбран",
              failed: data.state.message ?? "Переключение не удалось",
            }[serverSwitch.stage]
          }
        </div>
      )}
      <div className={s["server-list"]}>
        {visible.length ? (
          [
            ...data.subscriptions.map((source, index) => ({
              id: source.id,
              label: index + 1 + ". " + new URL(source.url).hostname,
            })),
            { id: undefined, label: "Кастомные конфиги" },
          ].map((group) => {
            const rows = visible.filter((p) => p.sourceId === group.id);
            return rows.length ? (
              <details key={group.id ?? "custom"} open>
                <summary className={s.groupTitle}>
                  {group.label} ({rows.length})
                </summary>
                {rows.map((profile) => (
                  <ServerRow
                    key={profile.id}
                    profile={profile}
                    selected={profile.id === data.selectedId}
                    result={pings[profile.id]}
                    canSelect={
                      !group.id?.startsWith("demo:") &&
                      (!blocked ||
                        (canSwitch &&
                          (!!data.state.guardedReconnect ||
                            !!data.state.switchableIds?.includes(
                              profile.id,
                            )))) &&
                      !data.updating
                    }
                    canProbe={
                      !group.id?.startsWith("demo:") &&
                      !blocked &&
                      !data.updating &&
                      !!data.coreVersion
                    }
                    onSelect={(id) =>
                      act("select", () => window.vpn.select(id, switchMode))
                    }
                    onProbe={ping}
                  />
                ))}
              </details>
            ) : null;
          })
        ) : (
          <div className={s.empty}>
            <Icon name="globe" size={30} />
            <p>
              {data.profiles.length
                ? "Ничего не найдено"
                : "Список серверов пока пуст"}
            </p>
            <span>Вставьте ссылку и обновите подписку</span>
          </div>
        )}
      </div>
      <div className={s.hint}>
        Задержка измеряется HTTPS-запросом через каждый сервер. Проверка
        доступна при выключенном TUN.
        {running && " TCP-сессия может завершиться при смене выходного IP."}
        {running &&
          data.state.guardedReconnect &&
          " Сервер вне текущего Selector требует защищённого перезапуска и закрытия соединений."}
      </div>
    </Panel>
  );
}
