import { Snapshot } from "@/shared/api/contracts";
import { Appearance } from "@/features/Appearance";
import { EngineSettings } from "@/features/EngineSettings";
import { RefreshSettings } from "@/features/RefreshSettings";
import { TraySettings } from "@/features/TraySettings";
import { StorageSettings } from "@/features/StorageSettings";

import s from "./SettingsPage.module.scss";
export function SettingsPage({ data }: { data: Snapshot }) {
  return (
    <div className={s.sections}>
      <Appearance data={data} />
      <EngineSettings data={data} />
      <RefreshSettings data={data} />
      <TraySettings data={data} />
      <StorageSettings data={data} />
    </div>
  );
}
