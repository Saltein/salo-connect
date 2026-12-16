import { createHash } from "node:crypto";
import { seed, releases } from "./catalog-seed.cjs";
import { fetchBytes } from "./net.cjs";
import type { Category } from "../src/shared/api/routing";

export const digest = /^[a-f0-9]{64}$/;
export const kinds = ["geosite", "geoip"] as const;
export type Kind = (typeof kinds)[number];
export interface Entry extends Category {
  url: string;
  blob: string;
  sidecar: boolean;
}
export type Download = (
  url: string,
  max: number,
  signal?: AbortSignal,
) => Promise<Buffer>;
export const download: Download = async (url, max, signal) => {
  const { body, headers } = await fetchBytes(url, { max, signal });
  for (const header of ["content-digest", "digest"]) {
    const value = headers
      .get(header)
      ?.split(",")
      .find((s) => /^\s*sha-256=/i.test(s));
    if (
      value &&
      value
        .trim()
        .replace(/^sha-256=/i, "")
        .replace(/^:|:$/g, "") !==
        createHash("sha256").update(body).digest("base64")
    )
      throw Error("Неверная контрольная сумма HTTP");
  }
  return body;
};
const labels: Record<string, string> = {
  youtube: "YouTube",
  discord: "Discord",
  telegram: "Telegram",
  openai: "OpenAI",
  "google-gemini": "Google Gemini",
  google: "Google",
  steam: "Steam",
  twitch: "Twitch",
  netflix: "Netflix",
  microsoft: "Microsoft",
  apple: "Apple",
  github: "GitHub",
  "category-ru": "Российские сайты",
  ru: "Россия",
  "category-ads-all": "Реклама",
};
const repos = {
  geosite: ["SagerNet/sing-geosite", "rule-set"],
  geoip: ["Loyalsoldier/geoip", "release"],
};
type Release = { revision: string; published: string };
function entry(
  kind: Kind,
  slug: string,
  r: Release,
  size: number,
  blob: string,
  sidecar: boolean,
): Entry {
  const name = Object.hasOwn(labels, slug) ? labels[slug] : slug,
    source = repos[kind][0];
  const file = (kind === "geoip" ? "srs/" : "geosite-") + slug + ".srs";
  return {
    id: kind + ":" + slug,
    name,
    description:
      (kind === "geosite" ? "Домены" : "IP-сети") + " категории " + name,
    source,
    version: r.revision,
    published: r.published,
    blob,
    sidecar,
    size,
    format: "srs",
    status: "По запросу",
    url:
      "https://raw.githubusercontent.com/" +
      source +
      "/" +
      r.revision +
      "/" +
      encodeURI(file),
  };
}
export interface TreeIndex extends Release {
  tree: unknown;
}
export function parseIndex(kind: Kind, data: TreeIndex): Entry[] {
  const tree = data.tree;
  if (
    !/^[a-f0-9]{40}$/.test(data.revision) ||
    !Number.isFinite(Date.parse(data.published)) ||
    !tree ||
    typeof tree !== "object" ||
    !("truncated" in tree) ||
    tree.truncated !== false ||
    !("tree" in tree) ||
    !Array.isArray(tree.tree) ||
    tree.tree.length > 50000
  )
    throw Error("Некорректный или неполный индекс категорий");
  const rows: Entry[] = [];
  const paths = new Set(
    tree.tree.filter((f) => f?.type === "blob").map((f) => f.path),
  );
  const pattern = new RegExp(
    "^" +
      (kind === "geoip" ? "srs/" : "geosite-") +
      "([a-z0-9][a-z0-9_@.!-]{0,150})\\.srs$",
  );
  for (const f of tree.tree) {
    const m =
      typeof f?.path === "string" && f.type === "blob" && pattern.exec(f.path);
    if (!m) continue;
    if (
      !/^[a-f0-9]{40}$/.test(f.sha) ||
      !Number.isSafeInteger(f.size) ||
      f.size <= 0
    )
      throw Error("Некорректная запись каталога");
    rows.push(
      entry(kind, m[1], data, f.size, f.sha, paths.has(f.path + ".sha256sum")),
    );
  }
  if (!rows.length) throw Error("Каталог пуст");
  return rows;
}
export async function fetchIndex(
  kind: Kind,
  fetch: Download,
  signal?: AbortSignal,
): Promise<TreeIndex> {
  const [repo, branch] = repos[kind],
    api = "https://api.github.com/repos/" + repo;
  const info = JSON.parse(
    (await fetch(api + "/commits/" + branch, 4_000_000, signal)).toString(),
  );
  const sha = info.commit?.tree?.sha;
  if (!/^[0-9a-f]{40}$/.test(sha)) throw Error("Нет версии дерева источника");
  const tree = JSON.parse(
    (
      await fetch(
        api + "/git/trees/" + sha + (kind === "geoip" ? "?recursive=1" : ""),
        8_000_000,
        signal,
      )
    ).toString(),
  );
  if (tree.sha !== sha) throw Error("Версия дерева не совпала");
  return { revision: info.sha, published: info.commit.committer.date, tree };
}
export function bundledCatalog() {
  const rows = seed.split("\n").map((line) => {
    const [id, size, blob, sidecar] = line.split(" ");
    const [kind, slug] = id.split(":") as [Kind, string];
    return entry(kind, slug, releases[kind], Number(size), blob, !!sidecar);
  });
  return new Map(rows.map((e) => [e.id, e]));
}
