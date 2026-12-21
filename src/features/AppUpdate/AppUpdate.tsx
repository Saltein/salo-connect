import { useCommands } from "@/entities/client";
import type { Snapshot } from "@/shared/api/contracts";
import { Button } from "@/shared/ui/Button";
import { Panel } from "@/shared/ui/Panel";
import { Toast } from "@/shared/ui/Toast";
import controls from "@/shared/styles/controls.module.scss";

type Props = Pick<Snapshot, "appUpdate" | "canInstallAppUpdate">;

function InstallButton({ appUpdate, canInstallAppUpdate }: Props) {
  const { act } = useCommands();
  const version = appUpdate.version;
  if (!version || !canInstallAppUpdate) return null;
  return (
    <Button
      variant="primary"
      disabled={["checking", "installing"].includes(appUpdate.phase)}
      onClick={() =>
        act("installAppUpdate", () => window.vpn.installAppUpdate(version))
      }
    >
      Установить
    </Button>
  );
}

function status({ appUpdate, canInstallAppUpdate }: Props) {
  switch (appUpdate.phase) {
    case "checking":
      return "Проверяем GitHub…";
    case "current":
      return "Установлена актуальная версия.";
    case "installing":
      return "Подготовка обновления. Перед установкой VPN отключится.";
    case "error":
      return appUpdate.message;
    case "available":
      return canInstallAppUpdate
        ? `Доступна версия ${appUpdate.version}.`
        : `Доступна версия ${appUpdate.version}. Для установки требуется сборка NSIS, AppImage или deb.`;
    default:
      return "";
  }
}

export function UpdateNotice(props: Props) {
  if (!props.appUpdate.version) return null;
  return (
    <Toast
      text={status(props)}
      error={props.appUpdate.phase === "error"}
      action={<InstallButton {...props} />}
    />
  );
}

export function UpdateSettings(props: Props) {
  const { act } = useCommands();
  return (
    <Panel>
      <div className={controls["setting-row"]}>
        <div>
          <h2>Обновления приложения</h2>
          <small aria-live="polite">
            salo.connect {props.appUpdate.current}. {status(props)}
          </small>
        </div>
        <div className={controls["button-row"]}>
          <Button
            disabled={["checking", "installing"].includes(
              props.appUpdate.phase,
            )}
            onClick={() =>
              act("checkAppUpdate", () => window.vpn.checkAppUpdate())
            }
          >
            Проверить обновления
          </Button>
          <InstallButton {...props} />
        </div>
      </div>
    </Panel>
  );
}
