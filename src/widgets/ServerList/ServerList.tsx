import { FolderBar } from "./FolderBar";
import { folderMembers, qualityDefaults } from "@/shared/api/quality";
import { QualitySettings } from "@/features/ServerQuality/QualitySettings";
import { QualityHistory } from "@/features/ServerQuality/QualityHistory";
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
  const previews = useSession((state) => state.pings);
  const q = data.quality ?? qualityDefaults;
  const [picker, setPicker] = useState("");
  const [scope, setScope] = useState("");
  const pings = useMemo(
    () =>
      Object.fromEntries(
        data.profiles.map((p) => [
          p.id,
          (data.probing && previews[p.id]) ||
            data.qualityHistory?.[p.id]?.at(-1),
        ]),
      ),
    [data.profiles, data.probing, data.qualityHistory, previews],
  );
  const running = data.state.tunnelRunning === true;
  const blocked =
    running ||
    data.state.trafficBlocked ||
    isConnectionActive(data.state.phase) ||
    !!busy;
  const { serverSwitch } = data.state;
  const targetName = serverSwitch
    ? data.profiles.find((p) => p.id === serverSwitch.targetId)?.name
    : undefined;
  const { act } = useCommands();
  const dispatch = useDispatch();
  const [query, setQuery] = useState(""),
    [sort, setSort] = useState("original");
  const [switchMode, setSwitchMode] = useState<SwitchMode>("preserve");
  const xray = data.state.engine === "xray";
  const canForce = !xray || !!data.state.guardedReconnect;
  const mode = !canForce && switchMode === "force" ? "preserve" : switchMode;
  const canSwitch =
    (running || !!data.state.trafficBlocked) &&
    (!busy || busy === "select") &&
    (data.state.phase === "connected" || data.state.phase === "switching");
  const canTest = (id: string) =>
    !busy &&
    !data.probing &&
    !data.updating &&
    (q.delayMethod === "tcp" ? !running : !!data.coreVersion) &&
    !data.state.trafficBlocked &&
    (running
      ? data.state.phase === "connected" && !!data.probeIds?.includes(id)
      : !isConnectionActive(data.state.phase));
  const visible = useMemo(() => {
    const profiles = data.profiles.filter((p) =>
      `${p.name} ${p.server} ${p.type}`
        .toLowerCase()
        .includes(query.toLowerCase()),
    );
    const members = folderMembers(scope, q);
    const filtered = profiles.filter((p) => !members || members.has(p.id));
    if (sort === "ping")
      filtered.sort(
        (x, y) => (pings[x.id]?.ms ?? Infinity) - (pings[y.id]?.ms ?? Infinity),
      );
    else if (sort === "name")
      filtered.sort((x, y) => x.name.localeCompare(y.name, "ru"));
    return filtered;
  }, [data.profiles, query, sort, pings, scope, q]);
  const testIds = visible
    .filter((p) => !p.sourceId?.startsWith("demo:") && canTest(p.id))
    .map((p) => p.id);
  function ping(id: string | string[] = testIds, speed = false) {
    dispatch(
      session.actions.clearPings(typeof id === "string" ? id : undefined),
    );
    return act(
      "ping",
      () => window.vpn.ping(id, speed),
      (r) => "Проверено серверов: " + r.length,
    );
  }
  return (
    <Panel className={s.panel}>
      <div className={s.toolbar}>
        <h2>
          Серверы <span>{visible.length}</span>
        </h2>
        <div className={s.search}>
          <Icon name="search" size={16} />
          <input
            type="search"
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
        {busy === "ping" || data.probing ? (
          <Button
            className={s.pingButton}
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
            className={s.pingButton}
            variant="secondary"
            disabled={!testIds.length}
            onClick={() => ping()}
          >
            <Icon name="pulse" />
            {scope || query ? "Проверить список" : "Проверить все"}
          </Button>
        )}
      </div>
      <FolderBar
        q={q}
        scope={scope}
        select={(value) => {
          setScope(value);
          setPicker("");
        }}
        disabled={!!busy || !!data.probing}
      />
      <QualitySettings data={data} />
      {running && (
        <div className={s.switchMode}>
          <label htmlFor="server-switch-mode">Смена сервера</label>
          <select
            id="server-switch-mode"
            value={mode}
            onChange={(e) => setSwitchMode(e.target.value as SwitchMode)}
          >
            <option value="preserve">
              Сохранить соединения по возможности
            </option>
            <option value="new-connections">
              Сразу переключить новые соединения
            </option>
            {canForce && (
              <option value="force">
                {xray
                  ? "Переподключиться и закрыть соединения"
                  : "Закрыть прежние соединения после проверки"}
              </option>
            )}
          </select>
        </div>
      )}
      {serverSwitch && (
        <div className={s.switchStatus} role="status">
          {targetName && <span title={targetName}>{targetName}</span>}
          {
            {
              queued: "В очереди",
              checking: "Подготовка переключения",
              selecting: "Выбирается новый выход",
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
          visible.map((profile) => (
            <div key={profile.id}>
              <ServerRow
                favorite={q.favorites.includes(profile.id)}
                canFavorite={
                  !busy &&
                  !data.probing &&
                  !profile.sourceId?.startsWith("demo:")
                }
                onFavorite={() =>
                  act("favorites", () =>
                    window.vpn.qualitySettings({
                      ...q,
                      favorites: q.favorites.includes(profile.id)
                        ? q.favorites.filter((id) => id !== profile.id)
                        : [...q.favorites, profile.id],
                    }),
                  )
                }
                reconnect={
                  running &&
                  xray &&
                  profile.id !== data.selectedId &&
                  (mode === "force" ||
                    !data.state.switchableIds?.includes(profile.id))
                }
                profile={profile}
                folders={
                  !scope && data.showFolderTags !== false
                    ? q.groups.filter((g) => g.ids.includes(profile.id))
                    : []
                }
                selected={profile.id === data.selectedId}
                result={pings[profile.id]}
                probing={
                  !!data.testingIds?.includes(profile.id) &&
                  !previews[profile.id]
                }
                canSelect={
                  !profile.sourceId?.startsWith("demo:") &&
                  (!blocked ||
                    (canSwitch &&
                      (!!data.state.guardedReconnect ||
                        !!data.state.switchableIds?.includes(profile.id)))) &&
                  !data.updating
                }
                canProbe={
                  !profile.sourceId?.startsWith("demo:") && canTest(profile.id)
                }
                onSelect={(id) =>
                  act("select", () => window.vpn.select(id, mode))
                }
                onFolder={() =>
                  setPicker(picker === profile.id ? "" : profile.id)
                }
                folderOpen={picker === profile.id}
                onProbe={ping}
              />
              {picker === profile.id && (
                <fieldset
                  className={s.folderEditor}
                  disabled={!!busy || data.probing}
                >
                  <legend>Папки сервера</legend>
                  {!q.groups.length &&
                    "Создайте папку кнопкой + рядом с «Избранным»."}
                  {q.groups.map((g) => (
                    <label key={g.name}>
                      <input
                        type="checkbox"
                        checked={g.ids.includes(profile.id)}
                        onChange={(e) => {
                          const add = e.target.checked;
                          void act("folders", () =>
                            window.vpn.qualitySettings({
                              ...q,
                              groups: q.groups.map((item) =>
                                item === g
                                  ? {
                                      ...g,
                                      ids: add
                                        ? [...g.ids, profile.id]
                                        : g.ids.filter(
                                            (id) => id !== profile.id,
                                          ),
                                    }
                                  : item,
                              ),
                            }),
                          );
                        }}
                      />
                      {g.name}
                    </label>
                  ))}
                </fieldset>
              )}
              {data.showQualityDetails === true && (
                <QualityHistory
                  q={q}
                  rows={data.qualityHistory?.[profile.id] ?? []}
                />
              )}
              {q.delayMethod === "real" &&
                q.downloadUrl &&
                !profile.sourceId?.startsWith("demo:") && (
                  <Button
                    disabled={!canTest(profile.id)}
                    onClick={() => ping(profile.id, true)}
                  >
                    Тест загрузки · до 1 МиБ
                  </Button>
                )}
            </div>
          ))
        ) : (
          <div className={s.empty}>
            <Icon name="globe" size={30} />
            <p>
              {data.profiles.length
                ? "Ничего не найдено"
                : "Список серверов пока пуст"}
            </p>
            {!data.profiles.length && (
              <span>Вставьте ссылку и обновите подписку</span>
            )}
          </div>
        )}
      </div>
      <div className={s.hint}>
        {q.delayMethod === "tcp"
          ? "TCP ping измеряет подключение к порту после DNS. Для проверки отключите VPN."
          : "Real delay измеряет время до заголовков HTTPS через сервер."}
        {running &&
          q.delayMethod === "real" &&
          " Доступны выходы текущей сессии."}
        {running &&
          xray &&
          !!data.state.switchableIds?.length &&
          " При смене без переподключения новые соединения идут через выбранный сервер, открытые остаются на прежнем."}
        {running &&
          !xray &&
          " TCP-сессия может завершиться при смене выходного IP."}
        {running &&
          data.state.guardedReconnect &&
          (xray
            ? " При переподключении прежние соединения закрываются."
            : " Сервер вне текущего Selector требует защищённого перезапуска и закрытия соединений.")}
      </div>
    </Panel>
  );
}
