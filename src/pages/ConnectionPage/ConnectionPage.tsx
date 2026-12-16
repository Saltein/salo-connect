import { Snapshot } from "@/shared/api/contracts";
import { ConnectionPanel } from "@/widgets/ConnectionPanel";
import { ServerList } from "@/widgets/ServerList";
import { Subscription } from "@/features/Subscription";

import s from "./ConnectionPage.module.scss";
export function ConnectionPage({
  data,
  setTab,
}: {
  data: Snapshot;
  setTab: (tab: string) => void;
}) {
  return (
    <div className={s.dashboard}>
      <ConnectionPanel data={data} setTab={setTab} />
      <div className={s["dashboard-side"]}>
        <ServerList data={data} />
        <Subscription data={data} />
      </div>
    </div>
  );
}
