import type { Ping } from "../src/shared/api/contracts";
import type { StoredProfile } from "./types";
import type { CoreSession } from "./core-adapter.cjs";
import { errorMessage } from "./errors";
import { scrub } from "./diagnostics-service.cjs";

export async function measureLatency(
  profiles: StoredProfile[],
  signal: AbortSignal,
  launch: (group: StoredProfile[]) => Promise<CoreSession>,
  release: () => Promise<void>,
  onResult: (result: Ping) => void,
) {
  const results: Ping[] = [];
  function report(result: Ping) {
    if (signal.aborted) return;
    results.push(result);
    onResult(result);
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
        report({
          id: group[0].id,
          ms: null,
          error: scrub(errorMessage(error)),
        });
      }
      return;
    }
    try {
      let index = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, group.length) }, async () => {
          while (!signal.aborted && index < group.length)
            report(await session.measure(group[index++].id, signal));
        }),
      );
    } finally {
      await release();
    }
  }
  for (let i = 0; i < profiles.length && !signal.aborted; i += 12)
    await batch(profiles.slice(i, i + 12));
  return results;
}
