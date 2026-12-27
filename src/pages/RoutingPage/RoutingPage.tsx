import { RuleSetLibrary } from "@/features/RoutingProfiles/RuleSetLibrary";
import { RoutingProfiles } from "@/features/RoutingProfiles/RoutingProfiles";
import { Snapshot } from "@/shared/api/contracts";
import { RoutingMode } from "@/features/RoutingMode";
import { DestinationRules } from "@/features/DestinationRules/DestinationRules";
import { ApplicationRules } from "@/features/ApplicationRules";
import { useBusy, useCommands } from "@/entities/client";
import { Button } from "@/shared/ui/Button";

import s from "./RoutingPage.module.scss";
export function RoutingPage({ data }: { data: Snapshot }) {
  const advanced = data.routingEditor === "advanced";
  const busy = useBusy();
  const { act, patch } = useCommands();
  return (
    <div className={s.sections}>
      <header className={s.heading}>
        <h1>Маршрутизация</h1>
        <div
          className={s.modes}
          role="group"
          aria-label="Режим настроек маршрутизации"
        >
          <Button
            aria-pressed={!advanced}
            variant={advanced ? "secondary" : "primary"}
            disabled={!!busy}
            onClick={() =>
              advanced &&
              act("apply-routing", () => window.vpn.applyRouting(null))
            }
          >
            Простой режим
          </Button>
          <Button
            aria-pressed={advanced}
            variant={advanced ? "primary" : "secondary"}
            disabled={!!busy}
            onClick={() => !advanced && patch({ routingEditor: "advanced" })}
          >
            Продвинутый режим
          </Button>
        </div>
      </header>
      <div hidden={!advanced}>
        <RuleSetLibrary data={data} visible={advanced}>
          <RoutingProfiles data={data} />
        </RuleSetLibrary>
      </div>
      {!advanced && (
        <>
          <RoutingMode data={data} />
          <DestinationRules data={data} />
          <ApplicationRules data={data} />
        </>
      )}
    </div>
  );
}
