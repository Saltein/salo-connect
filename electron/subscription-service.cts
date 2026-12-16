import { randomUUID } from "node:crypto";
import type { StoreData } from "./store.cjs";
import { downloadSubscription } from "./net.cjs";
export { downloadSubscription };
export function replaceSubscription(
  d: StoreData,
  url: string,
  result: Awaited<ReturnType<typeof downloadSubscription>>,
) {
  const address = url.trim();
  const existing = d.subscriptions.find((s) => s.url === address);
  const id = existing?.id ?? randomUUID();
  const source = {
    id,
    url: address,
    info: result.info,
    warnings: result.advisory
      ? [...result.warnings, result.advisory]
      : result.warnings,
    lastUpdate: Date.now(),
  };
  d.subscriptions = existing
    ? d.subscriptions.map((s) => (s.id === id ? source : s))
    : [...d.subscriptions, source];
  if (result.original)
    (d.originals ??= {})[result.original.id] = result.original.text;
  d.url = address;
  d.profiles = [
    ...d.profiles.filter((p) => p.sourceId !== id),
    ...result.profiles.map((p) => ({
      ...p,
      sourceId: id,
      id: id + ":" + p.id,
    })),
  ];
  d.warnings = source.warnings;
  d.format = result.format;
  d.info = result.info;
  d.lastUpdate = Date.now();
  if (!d.profiles.some((p) => p.id === d.selectedId))
    d.selectedId = d.profiles[0].id;
}
