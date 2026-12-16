import { Snapshot } from "@/shared/api/contracts";
import { RoutingMode } from "@/features/RoutingMode";
import { ApplicationRules } from "@/features/ApplicationRules";

import s from "./RoutingPage.module.scss";
export function RoutingPage({ data }: { data: Snapshot }) {
  return (
    <div className={s.sections}>
      <RoutingMode data={data} />
      <ApplicationRules data={data} />
    </div>
  );
}
