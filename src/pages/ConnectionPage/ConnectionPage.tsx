import { Snapshot } from "@/shared/api/contracts";
import { ConnectionPanel } from "@/widgets/ConnectionPanel";
import { ServerList } from "@/widgets/ServerList";
import { ZapretPanel } from "@/features/ZapretPanel";
import { Subscription } from "@/features/Subscription";

import { useSession } from "@/entities/client";
import { withDemoSubscriptions, showDemoButton } from "./demoSubscriptions";
import s from "./ConnectionPage.module.scss";
export function ConnectionPage({
  data,
  setTab,
}: {
  data: Snapshot;
  setTab: (tab: string) => void;
}) {
  const ids = useSession((state) => state.demoIds);
  const preview = showDemoButton ? withDemoSubscriptions(data, ids) : data;
  return (
    <div className={s.dashboard}>
      <div className={s["dashboard-side"]}>
        <ConnectionPanel data={data} setTab={setTab} />
        <ZapretPanel
          data={data}
          onSettings={() => {
            setTab("settings");
            requestAnimationFrame(() =>
              document.getElementById("zapret-settings")?.scrollIntoView({ block: "center" }),
            );
          }}
        />
        <Subscription data={preview} showDemoButton={showDemoButton} />
      </div>
      <div className={s["dashboard-side"] + " " + s.servers}>
        <ServerList data={preview} />
      </div>
    </div>
  );
}
