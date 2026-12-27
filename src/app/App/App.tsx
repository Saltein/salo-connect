import { UpdateNotice } from "@/features/AppUpdate/AppUpdate";
import { useState, useEffect } from "react";
import { useDispatch } from "react-redux";
import { clientApi, useSession, session } from "@/entities/client";
import { Toast } from "@/shared/ui/Toast";
import { Brand } from "@/shared/ui/Brand";
import { SettingsPage } from "@/pages/SettingsPage";
import { RoutingPage } from "@/pages/RoutingPage";
import { LogPage } from "@/pages/LogPage";
import { ConnectionPage } from "@/pages/ConnectionPage";
import { NetworkMonitor } from "@/pages/NetworkMonitor/NetworkMonitor";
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
  useEffect(() => {
    if (!data?.probing) dispatch(session.actions.clearPings(undefined));
  }, [data?.probing, dispatch]);
  if (!data)
    return (
      <div className={s.shell}>
        <Navigation tab={tab} setTab={setTab} />
        <div className={s.loading}>
          <Brand />
          <p>{error ? String(error) : "Загрузка настроек…"}</p>
        </div>
      </div>
    );
  return (
    <div className={s.shell}>
      <Navigation tab={tab} setTab={setTab} />
      <main
        className={
          tab === "home" ? s.home : tab === "logs" ? s.logs : undefined
        }
      >
        {tab !== "home" && tab !== "apps" && (
          <h1 className={s["page-title"]}>
            {
              {
                monitor: "Монитор сети",
                settings: "Настройки",
                logs: "Журнал",
              }[tab]
            }
          </h1>
        )}
        <div className={s.dashboard} hidden={tab !== "home"}>
          <ConnectionPage data={data} setTab={setTab} />
        </div>
        <div hidden={tab !== "apps"}>
          <RoutingPage data={data} />
        </div>
        {tab === "settings" && <SettingsPage data={data} />}
        {tab === "monitor" && <NetworkMonitor data={data} />}
        {tab === "logs" && <LogPage />}
      </main>
      <aside className={s.notifications} aria-label="Уведомления">
        <UpdateNotice
          key={data.appUpdate.version}
          appUpdate={data.appUpdate}
          canInstallAppUpdate={data.canInstallAppUpdate}
        />
        {data.loadingError && (
          <Toast
            key={`load-${data.loadingError}`}
            text={data.loadingError}
            error
          />
        )}
        {data.state.message && (
          <Toast
            key={`state-${data.state.message}`}
            text={data.state.message}
            error
          />
        )}
        {notice && (
          <Toast
            text={notice.text}
            error={notice.type === "error"}
            onDismiss={() => dispatch(session.actions.notice(null))}
          />
        )}
      </aside>
    </div>
  );
}
