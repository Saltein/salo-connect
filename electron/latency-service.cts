import type { Ping } from "../src/shared/api/contracts";
import type { StoredProfile } from "./types";
import type { CoreSession } from "./core-adapter.cjs";
import { errorMessage } from "./errors";
import { scrub } from "./diagnostics-service.cjs";

import { emptySample } from "./quality-probe.cjs";
import type { QualitySettings, QualitySample } from "../src/shared/api/quality";
import { tcpPing } from "./tcp-ping.cjs";

async function workers(
  group: StoredProfile[],
  signal: AbortSignal,
  run: (profile: StoredProfile) => Promise<void>,
) {
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, group.length) }, async () => {
      while (!signal.aborted && index < group.length) await run(group[index++]);
    }),
  );
}

export interface ProbePlan {
  settings: QualitySettings;
  speed: boolean;
  delayOnly?: boolean;
  onSample(result: QualitySample): void;
}
export class LatencyService {
  static async measure(
    profiles: StoredProfile[],
    signal: AbortSignal,
    launch: (group: StoredProfile[]) => Promise<CoreSession>,
    release: () => Promise<void>,
    onResult: (result: Ping) => void,
    plan?: ProbePlan,
    binaryFor?: (profiles: StoredProfile[]) => string,
  ) {
    const results: Ping[] = [];
    function report(result: Ping | QualitySample) {
      if (signal.aborted) return;
      if ("attempts" in result) plan?.onSample(result);
      results.push(result);
      onResult(result);
    }
    if (plan?.settings.delayMethod === "tcp") {
      await workers(profiles, signal, async (profile) => {
        try {
          report(await tcpPing(profile, signal));
        } catch (error) {
          if (!signal.aborted)
            report(emptySample(profile.id, scrub(errorMessage(error))));
        }
      });
      return results;
    }
    async function batch(group: StoredProfile[]): Promise<void> {
      if (signal.aborted) return;
      let session: CoreSession;
      try {
        session = await launch(group);
      } catch (error) {
        if (signal.aborted) return;
        if (group.length > 1) {
          for (const profile of group) await batch([profile]);
        } else {
          report(emptySample(group[0].id, scrub(errorMessage(error))));
        }
        return;
      }
      try {
        await workers(group, signal, async ({ id }) => {
          try {
            if (plan) {
              if (!session.quality?.ids.includes(id))
                throw Error("Выход отсутствует в сессии");
              report(
                await session.quality.run(
                  id,
                  plan.settings,
                  plan.speed,
                  signal,
                  plan.delayOnly,
                ),
              );
            } else report(await session.measure(id, signal));
          } catch (error) {
            if (!signal.aborted)
              report(emptySample(id, scrub(errorMessage(error))));
          }
        });
      } finally {
        await release();
      }
    }
    const byEngine = new Map<string, StoredProfile[]>();
    for (const profile of profiles) {
      let key = "";
      try {
        key = binaryFor?.([profile]) ?? "";
      } catch {
        /* Report missing engines at launch. */
      }
      const group = byEngine.get(key) ?? [];
      group.push(profile);
      byEngine.set(key, group);
    }
    for (const group of byEngine.values())
      for (let i = 0; i < group.length && !signal.aborted; i += 12)
        await batch(group.slice(i, i + 12));
    return results;
  }
}
