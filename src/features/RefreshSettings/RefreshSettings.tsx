import { Switch } from "@/shared/ui/Switch";
import { Panel } from "@/shared/ui/Panel";
import { useBusy, useCommands } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";

import s from "./RefreshSettings.module.scss";
export function RefreshSettings({ data }: { data: Snapshot }) {
  const busy = useBusy();
  const { patch } = useCommands();

  return (
    <Panel>
      <div className={s["section-title"]}>
        <div>
          <h2>Автообновление подписки</h2>
        </div>
        <Switch
          aria-label="Автообновление подписки"
          checked={data.autoRefresh}
          onChange={(e) => patch({ autoRefresh: e.target.checked })}
        />
      </div>
      <div className={s["setting-row"]}>
        <div>
          <b>Интервал обновления</b>
          <small>При запуске и в фоне, пока VPN отключён</small>
        </div>
        <select
          value={data.interval}
          disabled={!data.autoRefresh || !!busy}
          onChange={(e) => patch({ interval: Number(e.target.value) })}
        >
          {[60, 180, 360, 720, 1440].map((n) => (
            <option key={n} value={n}>
              {n / 60} ч
            </option>
          ))}
        </select>
      </div>
    </Panel>
  );
}
