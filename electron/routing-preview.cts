import { candidateOrder } from "./core-registry.cjs";
import { compileXray, runtimeRouting } from "./xray-config.cjs";
import type { CoreKind, CoreChoice } from "../src/shared/api/contracts";
import { NetworkError, errorMessage } from "./errors";
import { ConfigCompiler } from "./config.cjs";
import type { ConfigOptions } from "./types";
// Allowlist the public fields of every server. Provider-specific options can
// contain credentials at any depth, including transport headers and AWG peers.
export function routingPreview(options: ConfigOptions, corePath: string) {
  const cfg = ConfigCompiler.compile({
    ...options,
    corePath,
    controller: "127.0.0.1:<порт>",
    secret: "[скрыто]",
  });
  function summary(node: { tag: string }) {
    if (node.tag.startsWith("node-") || node.tag.startsWith("member-"))
      return {
        tag: node.tag,
        type:
          "type" in node
            ? node.type
            : options.profiles.find((p) => "node-" + p.id === node.tag)
                ?.outbound.type,
      };
    return node;
  }
  return JSON.stringify(
    {
      ...cfg,
      outbounds: cfg.outbounds.map(summary),
      endpoints: cfg.endpoints.map(summary),
      route: {
        ...cfg.route,
        rule_set: cfg.route.rule_set?.map((set) => ({
          ...set,
          path: set.tag + (set.format === "source" ? ".json" : ".srs"),
        })),
      },
    },
    null,
    2,
  );
}

// A draft can reference catalog entries that have not been downloaded yet.
// Preview only translates the draft; apply checks the real files and binary.
export function previewForCore(
  options: ConfigOptions,
  choice: CoreChoice,
  paths: Record<CoreKind, string>,
) {
  const errors: string[] = [];
  for (const kind of candidateOrder(options, choice)) {
    if (choice === "auto" && (paths.xray || paths["sing-box"]) && !paths[kind])
      continue;
    try {
      if (kind === "sing-box") return routingPreview(options, paths[kind]);
      const cfg = compileXray(options, "[локальный сокет]");
      return JSON.stringify(
        {
          inbounds: cfg.inbounds.map(({ tag, protocol }) => ({
            tag,
            protocol,
          })),
          routing: runtimeRouting(cfg),
          outbounds: cfg.outbounds.map(({ tag, protocol }) => ({
            tag,
            protocol,
          })),
        },
        null,
        2,
      );
    } catch (e) {
      errors.push(kind + " — " + errorMessage(e));
    }
  }
  throw new NetworkError("incompatible", errors.join(". "));
}
