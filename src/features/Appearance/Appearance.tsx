import { Panel } from "@/shared/ui/Panel";
import { useBusy, useCommands } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";

import s from "./Appearance.module.scss";
export function Appearance({ data }: { data: Snapshot }) {
  const busy = useBusy();
  const { patch } = useCommands();

  return (
    <Panel className={s.appearance}>
      <div className={s["setting-row"]}>
        <label htmlFor="theme">
          <b>Тема оформления</b>
        </label>
        <select
          id="theme"
          value={data.theme === "dark" ? "dark" : "light"}
          disabled={busy === "settings" || !!data.loadingError}
          onChange={(e) =>
            patch({ theme: e.target.value === "dark" ? "dark" : "light" })
          }
        >
          <option value="light">Светлая</option>
          <option value="dark">Тёмная</option>
        </select>
      </div>
    </Panel>
  );
}
