import { isConnectionActive } from "@/entities/client";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { useBusy, useCommands } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";

import s from "./EngineSettings.module.scss";
export function EngineSettings({ data }: { data: Snapshot }) {
  const busy = useBusy();
  const blocked = isConnectionActive(data.state.phase) || !!busy;
  const { act } = useCommands();

  return (
    <Panel>
      <div className={s["section-title"]}>
        <div>
          <h2>VPN-ядро sing-box</h2>
        </div>
        <span className={s.status + " " + (data.coreVersion ? s.online : "")}>
          {data.coreVersion ? "Найдено" : "Не настроено"}
        </span>
      </div>
      <p className={s.muted}>
        Поддерживаются официальные версии 1.13.x и 1.14.x. Скачайте архив для
        своей ОС, распакуйте в постоянную папку, затем выберите бинарник.
      </p>
      <div className={s["button-row"]}>
        <Button variant="secondary" onClick={() => window.vpn.openReleases()}>
          <Icon name="link" />
          Официальные релизы
        </Button>
        <Button
          variant="primary"
          disabled={blocked}
          onClick={() =>
            act(
              "core",
              () => window.vpn.chooseCore(),
              (r) => r || "Выбор отменён",
            )
          }
        >
          <Icon name="folder" />
          Выбрать ядро
        </Button>
      </div>
      <div className={s["path-block"]}>
        {data.corePath || "Путь не выбран"}
        <small>{data.coreVersion || ""}</small>
      </div>
      <div className={s.hint}>
        Windows: запустите клиент от администратора. Linux: настройте capability
        CAP_NET_ADMIN для sing-box (см. README). Не запускайте Electron от root.
      </div>
    </Panel>
  );
}
