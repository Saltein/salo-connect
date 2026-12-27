import { canEditSimpleRouting } from "@/entities/client";
import { Panel } from "@/shared/ui/Panel";
import { useBusy, useCommands } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";
import { modes } from "@/entities/client";

import s from "./RoutingMode.module.scss";
export function RoutingMode({ data }: { data: Snapshot }) {
  const busy = useBusy();
  const blocked = !canEditSimpleRouting(data) || !!busy;
  const { patch } = useCommands();

  return (
    <Panel>
      <div className={s["section-title"]}>
        <div>
          <h2>Режим маршрутизации</h2>
        </div>
      </div>
      <div className={s["mode-grid"]}>
        {modes.map(([id, label, description]) => (
          <button
            disabled={blocked}
            key={id}
            aria-pressed={data.mode === id}
            className={s.mode + " " + (data.mode === id ? s.selected : "")}
            onClick={() => patch({ mode: id })}
          >
            <span className={s.radio} />
            <b>{label}</b>
            <small>{description}</small>
          </button>
        ))}
      </div>
      <div className={s.hint}>
        {data.state.guardedReconnect
          ? "Изменение действующих правил может потребовать защищённого переподключения."
          : "Изменения применяются при следующем подключении."}
        {
          " DNS системный и общий для процессов. Изоляция DNS по приложениям не гарантируется."
        }
      </div>
    </Panel>
  );
}
