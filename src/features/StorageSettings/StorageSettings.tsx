import { isConnectionActive } from "@/entities/client";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { useBusy, useCommands } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";

import s from "./StorageSettings.module.scss";
export function StorageSettings({ data }: { data: Snapshot }) {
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
          disabled={blocked || data.updating}
          onClick={() => {
            if (confirm("Удалить подписку и список серверов?"))
              act("clear", () => window.vpn.clear(), "Подписка удалена");
          }}
        >
          Удалить подписку
        </Button>
      </div>
    </Panel>
  );
}
