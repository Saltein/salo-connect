import { isConnectionActive } from "@/entities/client";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { useDispatch } from "react-redux";
import { session, useSession, useBusy, useCommands } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";

import s from "./StorageSettings.module.scss";
export function StorageSettings({ data }: { data: Snapshot }) {
  const dispatch = useDispatch();
  const count =
    data.subscriptions.length + useSession((state) => state.demoIds.length);
  const busy = useBusy();
  const blocked = isConnectionActive(data.state.phase) || !!busy;
  const { act } = useCommands();

  return (
    <Panel>
      <div className={s["section-title"]}>
        <div>
          <h2>Хранение данных</h2>
        </div>
      </div>
      <p className={s.muted}>
        {data.secure
          ? "Ссылка и параметры узлов зашифрованы с помощью хранилища ключей ОС."
          : "Хранилище ключей ОС недоступно. Подписка сохраняется локально без шифрования; не делитесь папкой данных."}
      </p>
      <div className={s["button-row"]}>
        <Button variant="secondary" onClick={() => window.vpn.openData()}>
          <Icon name="folder" />
          Папка данных
        </Button>
        <Button
          variant="danger"
          disabled={blocked || data.updating || !count}
          onClick={() => {
            if (
              confirm(
                `Удалить все подписки (${count}) вместе с их серверами? Кастомные конфиги сохранятся.`,
              )
            )
              act(
                "clear",
                async () => {
                  await window.vpn.clear();
                  dispatch(session.actions.clearDemos());
                },
                "Все подписки удалены",
              );
          }}
        >
          Удалить все подписки
        </Button>
      </div>
    </Panel>
  );
}
