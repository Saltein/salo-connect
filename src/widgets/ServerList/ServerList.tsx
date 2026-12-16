import { isConnectionActive } from "@/entities/client";
import { ServerRow } from "@/entities/server";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { useState, useMemo } from "react";
import { useDispatch } from "react-redux";
import { useBusy, useCommands, useSession, session } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";

import s from "./ServerList.module.scss";
export function ServerList({ data }: { data: Snapshot }) {
  const busy = useBusy();
  const pings = useSession((state) => state.pings);
  const blocked = isConnectionActive(data.state.phase) || !!busy;
  const { act } = useCommands();
  const dispatch = useDispatch();
  const [query, setQuery] = useState(""),
    [sort, setSort] = useState("name");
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
    <Panel>
      <div className={s["section-title"]}>
        <h2>Серверы</h2>
        {busy === "ping" ? (
          <Button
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
            variant="secondary"
            disabled={
              blocked ||
              data.updating ||
              !data.coreVersion ||
              !data.profiles.length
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
          <option value="name">По названию</option>
          <option value="ping">По задержке</option>
          <option value="original">Порядок подписки</option>
        </select>
      </div>
      <div className={s["server-list"]}>
        {visible.length ? (
          visible.map((profile) => (
            <ServerRow
              key={profile.id}
              profile={profile}
              selected={profile.id === data.selectedId}
              result={pings[profile.id]}
              canSelect={!blocked && !data.updating}
              canProbe={!blocked && !data.updating && !!data.coreVersion}
              onSelect={(id) => act("select", () => window.vpn.select(id))}
              onProbe={ping}
            />
          ))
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
      </div>
    </Panel>
  );
}
