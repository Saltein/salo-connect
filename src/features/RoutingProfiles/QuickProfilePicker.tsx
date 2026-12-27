import { useState } from "react";
import { modes, useBusy, useCommands } from "@/entities/client";
import type { Snapshot } from "@/shared/api/contracts";
import { Button } from "@/shared/ui/Button";
import { ProfileOptions } from "./ProfileOptions";
import s from "./QuickProfilePicker.module.scss";

export function QuickProfilePicker({ data }: { data: Snapshot }) {
  const [draft, setDraft] = useState<string>();
  const busy = useBusy();
  const { act } = useCommands();
  const active = data.appliedRouting;
  const selected = draft ?? active?.id ?? "";
  const phase = data.state.phase;
  const blocked =
    !!busy ||
    data.updating ||
    !!data.loadingError ||
    !["disconnected", "connected", "error"].includes(phase);
  const simpleMode = modes.find(([id]) => id === data.mode)?.[1];

  return (
    <div className={s.picker}>
      <div role="status" className={s.active}>
        Применено ·{" "}
        <strong>{active?.name ?? `Простой режим · ${simpleMode}`}</strong>
      </div>
      <select
        aria-label="Выбрать профиль"
        value={selected}
        disabled={blocked}
        onChange={(e) => setDraft(e.target.value)}
      >
        <option value="">Простой режим</option>
        <ProfileOptions profiles={data.routingProfiles} applied={active} />
      </select>
      <Button
        aria-label="Применить профиль"
        disabled={
          blocked ||
          selected === (active?.id ?? "") ||
          ((!!selected || phase === "connected") &&
            (!data.coreVersion || !data.selectedId))
        }
        onClick={async () => {
          await act("apply-routing", () =>
            window.vpn.applyRouting(selected || null),
          );
          setDraft(undefined);
        }}
      >
        Применить
      </Button>
    </div>
  );
}
