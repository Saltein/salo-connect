import { ZapretSettings } from "@/features/ZapretSettings";
import { qualityDefaults, type QualitySettings } from "@/shared/api/quality";
import { UpdateSettings } from "@/features/AppUpdate/AppUpdate";
import { useCommands, useBusy } from "@/entities/client";
import { Panel } from "@/shared/ui/Panel";
import { Switch } from "@/shared/ui/Switch";
import controls from "@/shared/styles/controls.module.scss";
import { Snapshot } from "@/shared/api/contracts";
import { Appearance } from "@/features/Appearance";
import { EngineSettings } from "@/features/EngineSettings";
import { RefreshSettings } from "@/features/RefreshSettings";
import { TraySettings } from "@/features/TraySettings";
import { StorageSettings } from "@/features/StorageSettings";

import s from "./SettingsPage.module.scss";
export function SettingsPage({ data }: { data: Snapshot }) {
  const quality = data.quality ?? qualityDefaults;
  const { patch, act } = useCommands();
  const busy = useBusy();
  return (
    <div className={s.sections}>
      <UpdateSettings
        appUpdate={data.appUpdate}
        canInstallAppUpdate={data.canInstallAppUpdate}
      />
      <Appearance data={data} />
      <Panel>
        <label className={controls["setting-row"]}>
          <div>
            <b>Метод проверки задержки</b>
            <small>
              TCP ping измеряет подключение к порту при отключённом VPN. Real
              delay проверяет HTTPS через выбранный выход, включая
              UDP-протоколы.
            </small>
          </div>
          <select
            value={quality.delayMethod}
            disabled={!!busy || data.probing || !!data.loadingError}
            onChange={(e) => {
              const delayMethod = e.target
                .value as QualitySettings["delayMethod"];
              void act(
                "quality-settings",
                () => window.vpn.qualitySettings({ ...quality, delayMethod }),
                "Метод проверки сохранён",
              );
            }}
          >
            <option value="real">Real delay</option>
            <option value="tcp">TCP ping</option>
          </select>
        </label>
      </Panel>
      <Panel>
        <div className={controls["setting-row"]}>
          <div>
            <b id="quality-details-label">Подробности проверки серверов</b>
            <small>
              Показывать время последней проверки, метрики и графики в списке
              серверов.
            </small>
          </div>
          <Switch
            aria-labelledby="quality-details-label"
            checked={data.showQualityDetails === true}
            disabled={busy === "settings" || !!data.loadingError}
            onChange={(e) => patch({ showQualityDetails: e.target.checked })}
          />
        </div>
      </Panel>
      {(
        [
          ["showFolderTags", "Показывать теги папок в разделе «Все»"],
          ["startAtLogin", "Запускать вместе с системой"],
          ...(data.startAtLogin
            ? [["vpnAtLogin", "Включать VPN вместе с системой"]]
            : []),
        ] as ["showFolderTags" | "startAtLogin" | "vpnAtLogin", string][]
      ).map(([key, label]) => (
        <Panel key={key}>
          <div className={controls["setting-row"]}>
            {label}
            <Switch
              aria-label={label}
              checked={data[key] ?? key === "showFolderTags"}
              disabled={!!busy || !!data.loadingError}
              onChange={(e) => patch({ [key]: e.target.checked })}
            />
          </div>
        </Panel>
      ))}
      <ZapretSettings data={data} />
      <EngineSettings data={data} />
      <RefreshSettings data={data} />
      <TraySettings data={data} />
      <StorageSettings data={data} />
    </div>
  );
}
