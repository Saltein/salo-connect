import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { useDispatch } from "react-redux";
import { useSession, session } from "@/entities/client";

import s from "./LogPage.module.scss";
export function LogPage() {
  const logs = useSession((state) => state.logs);
  const dispatch = useDispatch();

  return (
    <Panel className={s.panel}>
      <div className={s["section-title"]}>
        <h2>Журнал ядра</h2>
        <Button
          variant="secondary"
          onClick={() => dispatch(session.actions.clearLogs())}
        >
          Очистить
        </Button>
      </div>
      <pre className={s["log-view"]}>
        {logs.length
          ? logs.join("\n")
          : "Журнал пока пуст. Здесь появятся предупреждения и ошибки ядра."}
      </pre>
      <div className={s.hint}>
        Перед отправкой журнала проверьте его на наличие приватных данных.
      </div>
    </Panel>
  );
}
