import { Switch } from "@/shared/ui/Switch";
import { Panel } from "@/shared/ui/Panel";
import { useBusy, useCommands } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";

import s from "./TraySettings.module.scss";
export function TraySettings({ data }: { data: Snapshot }) {
  const busy = useBusy();
  const { patch } = useCommands();

  return (
    <Panel>
      <div className={s["setting-row"]}>
        <div>
          <b id="close-to-tray-label">Сворачивать в трей при закрытии</b>
          <small id="close-to-tray-hint">
            VPN продолжит работать. Для выхода выберите «Выйти» в меню значка.
          </small>
        </div>
        <Switch
          aria-labelledby="close-to-tray-label"
          aria-describedby="close-to-tray-hint"
          checked={data.closeToTray === true}
          disabled={busy === "settings" || !!data.loadingError}
          onChange={(e) => patch({ closeToTray: e.target.checked })}
        />
      </div>
    </Panel>
  );
}
