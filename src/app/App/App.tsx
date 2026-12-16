import { useState, useEffect } from "react";
import { useDispatch } from "react-redux";
import { clientApi, useSession, session } from "@/entities/client";
import { Icon } from "@/shared/ui/Icon";
import { Brand } from "@/shared/ui/Brand";
import { SettingsPage } from "@/pages/SettingsPage";
import { RoutingPage } from "@/pages/RoutingPage";
import { LogPage } from "@/pages/LogPage";
import { ConnectionPage } from "@/pages/ConnectionPage";
import { Navigation } from "@/widgets/Navigation";

import s from "./App.module.scss";
export function App() {
  const [tab, setTab] = useState("home");
  const { data, error } = clientApi.useSnapshotQuery();
  const dispatch = useDispatch(),
    notice = useSession((state) => state.notice);
  useEffect(() => {
    const cleanups = [
      window.vpn.onPing((value) => dispatch(session.actions.ping(value))),
      window.vpn.onLog((value) => dispatch(session.actions.log(value))),
      window.vpn.onNotice((value) => dispatch(session.actions.notice(value))),
    ];
    return () => cleanups.forEach((clean) => clean());
  }, [dispatch]);
  if (!data)
    return (
      <div className={s.loading}>
        <Brand />
        <p>{error ? String(error) : "Загрузка настроек…"}</p>
      </div>
    );
  return (
    <div>
      <Navigation tab={tab} setTab={setTab} />
      <main>
        {" "}
        {tab !== "home" && (
          <h1 className={s["page-title"]}>
            {
              { apps: "Маршрутизация", settings: "Настройки", logs: "Журнал" }[
                tab
              ]
            }
          </h1>
        )}
        {data.loadingError && (
          <div className={s.notice + " " + s.error}>{data.loadingError}</div>
        )}
        {data.state.message && (
          <div className={s.notice + " " + s.error}>{data.state.message}</div>
        )}
        {notice && (
          <div className={s.notice + " " + (s[notice.type] ?? "")}>
            <span>{notice.text}</span>
            <button
              aria-label="Закрыть уведомление"
              onClick={() => dispatch(session.actions.notice(null))}
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        )}
        <div hidden={tab !== "home"}>
          <ConnectionPage data={data} setTab={setTab} />
        </div>
        <div hidden={tab !== "apps"}>
          <RoutingPage data={data} />
        </div>
        {tab === "settings" && <SettingsPage data={data} />}
        {tab === "logs" && <LogPage />}
      </main>
    </div>
  );
}
