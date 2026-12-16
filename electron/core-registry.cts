import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  CoreKind,
  CoreChoice,
  SettingsChange,
} from "../src/shared/api/contracts";
import type { CoreAdapter } from "./core-adapter.cjs";
import type { ConnectionConfig } from "./core.cjs";
import { NetworkError, errorMessage } from "./errors";
import { requiredSets } from "./rule-set-manager.cjs";
import { legacyProfile, serverIds } from "./profile-routing.cjs";
import type { ConfigOptions } from "./types";

export const coreKind = (binary: string): CoreKind =>
  /^xray(?:\.exe)?$/i.test(path.basename(binary)) ? "xray" : "sing-box";
export function candidateOrder(
  o: ConfigOptions,
  choice: CoreChoice,
): CoreKind[] {
  const chosen = o.profiles.find((p) => p.id === o.selectedId);
  const geo = [...requiredSets(o.routing)].some((s) =>
    /^(geosite|geoip):/.test(s),
  );
  const preferXray =
    !!chosen?.nativeXray || (geo && chosen?.sourceFormat !== "sing");
  return choice === "auto"
    ? preferXray
      ? ["xray", "sing-box"]
      : ["sing-box", "xray"]
    : [choice];
}
export class CoreRegistry implements CoreAdapter {
  constructor(
    private sing: CoreAdapter,
    private xray: CoreAdapter,
  ) {}
  private adapter(binary: string) {
    return coreKind(binary) === "xray" ? this.xray : this.sing;
  }
  inspect(binary: string, signal?: AbortSignal) {
    return this.adapter(binary).inspect(binary, signal);
  }
  check(
    binary: string,
    o: ConfigOptions,
    signal = new AbortController().signal,
  ) {
    return this.adapter(binary).check!(binary, o, signal);
  }
  launch(binary: string, o: ConfigOptions, tun: boolean, signal: AbortSignal) {
    return this.adapter(binary).launch(binary, o, tun, signal);
  }
  get guardReplacement() {
    return this.sing.guardReplacement?.bind(this.sing);
  }
  classifyChange(
    previous: ConnectionConfig,
    next: ConnectionConfig,
  ): SettingsChange {
    if (previous.binary !== next.binary) return "core-restart";
    if (coreKind(next.binary) === "sing-box")
      return this.sing.classifyChange?.(previous, next) ?? "config";
    return isDeepStrictEqual(previous.options, next.options)
      ? "none"
      : "config";
  }
  async resolve(
    c: ConnectionConfig,
    choice: CoreChoice,
    paths: Record<CoreKind, string>,
    signal: AbortSignal,
    prepareSing?: () => Promise<ConfigOptions>,
    verifyHost = false,
  ) {
    const o = c.options;
    const kinds = candidateOrder(o, choice);
    const reasons: string[] = [];
    for (const kind of kinds) {
      signal.throwIfAborted();
      const binary = paths[kind];
      if (!binary) {
        reasons.push(kind + " — выберите исполняемый файл");
        continue;
      }
      try {
        let options = o;
        if (kind === "sing-box") {
          const needed = serverIds(
            o.routing ?? legacyProfile(o, false),
            o.selectedId,
          );
          if (o.profiles.some((p) => needed.has(p.id) && p.nativeXray))
            throw new NetworkError(
              "incompatible",
              "нативный документ Xray требует Xray",
            );
          options = (await prepareSing?.()) ?? o;
          options = {
            ...options,
            profiles: options.profiles.filter((p) => !p.nativeXray),
            switchCandidates: options.switchCandidates?.filter((id) =>
              options.profiles.some((p) => p.id === id && !p.nativeXray),
            ),
          };
        }
        await this.check(binary, options, signal);
        if (verifyHost) await this.adapter(binary).preflight?.(binary, signal);
        return { binary, options };
      } catch (e) {
        signal.throwIfAborted();
        reasons.push(kind + " — " + errorMessage(e));
      }
    }
    throw new NetworkError("incompatible", reasons.join(". "));
  }
}
