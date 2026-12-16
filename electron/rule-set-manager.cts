import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInflate } from "node:zlib";
import { Readable } from "node:stream";
import type {
  Category,
  RemoteSource,
  RoutingCondition,
  RoutingProfile,
  SetFormat,
  SetResource,
} from "../src/shared/api/routing";
import {
  bundledCatalog,
  digest,
  download,
  fetchIndex,
  kinds,
  parseIndex,
  type Download,
  type Kind,
} from "./rule-set-catalog.cjs";

const exec = promisify(execFile);
const limit = 64 * 1024 * 1024;
const hash = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
type IndexKey = Kind;
export async function boundedFile(file: string) {
  const handle = await fs.open(file, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit)
      throw Error("Допустим файл набора до 64 МиБ");
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of handle.createReadStream({
      end: limit,
      autoClose: false,
    })) {
      size += chunk.length;
      if (size > limit) throw Error("Набор превышает 64 МиБ");
      parts.push(chunk);
    }
    return Buffer.concat(parts);
  } finally {
    await handle.close();
  }
}
async function atomic(file: string, bytes: Buffer | string) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp, bytes, { mode: 0o600, flag: "wx", flush: true });
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
export function cachePath(dir: string, item: SetResource, previous = false) {
  const revision = previous ? item.previous : item.current;
  const id = revision?.digest ?? (!previous ? item.id : "");
  if (!digest.test(id)) throw Error("Некорректный идентификатор файла набора");
  return path.join(dir, id + (item.format === "json" ? ".json" : ".srs"));
}
export function requiredSets(profile?: RoutingProfile | null) {
  const ids = new Set<string>();
  function visit(c: RoutingCondition) {
    if ("operator" in c) c.children.forEach(visit);
    else if (["geoSite", "geoIP", "ruleSet"].includes(c.field))
      ids.add(c.value);
  }
  for (const r of profile?.rules ?? []) if (r.enabled) visit(r.condition);
  return ids;
}
async function validate(
  binary: string,
  dir: string,
  bytes: Buffer,
  format: SetFormat,
  signal?: AbortSignal,
) {
  if (!binary) throw Error("Для проверки набора выберите sing-box");
  if (format === "json") {
    let raw;
    try {
      raw = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw Error("Некорректный JSON набора правил");
    }
    if (
      !Number.isInteger(raw?.version) ||
      !Array.isArray(raw?.rules) ||
      !raw.rules.length
    )
      throw Error("Требуется непустой sing-box JSON rule-set");
  } else {
    if (bytes.subarray(0, 3).toString() !== "SRS")
      throw Error("Неверный заголовок SRS");
    // The binary payload starts with the unsigned rule count.
    const stream = Readable.from([bytes.subarray(4)]).pipe(createInflate());
    try {
      let total = 0;
      for await (const chunk of stream) {
        if (!total && !chunk[0]) throw Error();
        total += chunk.length;
        if (total > 128 * 1024 * 1024) throw Error();
        signal?.throwIfAborted();
      }
      if (!total) throw Error();
    } catch {
      throw Error("Повреждённый или пустой SRS");
    } finally {
      stream.destroy();
    }
  }
  const temp = await fs.mkdtemp(path.join(dir, "check-"));
  try {
    const file = path.join(temp, "input." + format),
      config = path.join(temp, "check.json");
    await fs.writeFile(file, bytes, { mode: 0o600 });
    await fs.writeFile(
      config,
      JSON.stringify({
        route: {
          rule_set: [
            {
              tag: "candidate",
              type: "local",
              format: format === "json" ? "source" : "binary",
              path: file,
            },
          ],
          rules: [{ rule_set: "candidate", action: "reject" }],
        },
      }),
      { mode: 0o600 },
    );
    await exec(binary, ["check", "-c", config], {
      cwd: temp,
      timeout: 15000,
      windowsHide: true,
      signal,
      maxBuffer: 64000,
    });
  } catch {
    signal?.throwIfAborted();
    throw Error("Установленное ядро отклонило набор правил");
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
export class RuleSetManager {
  private entries = bundledCatalog();
  private problems = new Map<string, string>();
  private legacy = new Map<string, { size: number; updatedAt: number }>();
  private indexTime = new Map<IndexKey, number>();
  constructor(
    private dir: string,
    private items: () => SetResource[],
    private save: (s: SetResource) => Promise<void>,
    private binary: () => string,
    private warn: (s: string) => void,
    private fetch: Download = download,
    private check = validate,
  ) {}
  private key(id: string): IndexKey {
    return id.startsWith("geoip:") ? "geoip" : "geosite";
  }
  private replace(key: IndexKey, rows: ReturnType<typeof parseIndex>) {
    for (const id of this.entries.keys())
      if (this.key(id) === key) this.entries.delete(id);
    for (const row of rows) this.entries.set(row.id, row);
  }
  async init() {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    for (const k of kinds) {
      try {
        const file = path.join(this.dir, k + ".index");
        this.replace(
          k,
          parseIndex(k, JSON.parse((await boundedFile(file)).toString())),
        );
        this.indexTime.set(k, (await fs.stat(file)).mtimeMs);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT")
          this.warn(
            "Повреждён индекс " + k + ". Используется каталог из приложения.",
          );
      }
    }
    for (const s of this.items()) {
      try {
        const stat = await fs.stat(cachePath(this.dir, s));
        if (
          !stat.isFile() ||
          !stat.size ||
          (s.current && stat.size !== s.current.size)
        )
          throw Error();
        if (!s.current)
          this.legacy.set(s.id, { size: stat.size, updatedAt: stat.mtimeMs });
      } catch {
        this.problems.set(s.id, "Файл кэша недоступен");
      }
    }
  }
  async refreshIndex(key: IndexKey, signal?: AbortSignal) {
    const index = await fetchIndex(key, this.fetch, signal);
    const rows = parseIndex(key, index);
    await atomic(path.join(this.dir, key + ".index"), JSON.stringify(index));
    this.replace(key, rows);
    this.indexTime.set(key, Date.now());
  }
  async refreshCatalog(signal?: AbortSignal) {
    const failed: string[] = [];
    for (const k of kinds)
      try {
        await this.refreshIndex(k, signal);
      } catch {
        signal?.throwIfAborted();
        failed.push(k);
      }
    if (failed.length)
      this.warn(
        "Не обновлены индексы: " +
          failed.join(", ") +
          ". Сохранён доступный каталог.",
      );
    return this.catalog();
  }
  catalog(): Category[] {
    const map = new Map<string, Category>();
    for (const e of this.entries.values()) {
      const {
        id,
        name,
        description,
        source,
        format,
        version,
        size,
        status,
        published,
      } = e;
      map.set(id, {
        id,
        name,
        description,
        source,
        format,
        version,
        size,
        status: this.problems.get(id) ?? status,
        published,
      });
    }
    for (const s of this.items()) {
      const e = map.get(s.id);
      map.set(s.id, {
        id: s.id,
        name: s.name,
        description: e?.description ?? s.name,
        source:
          e?.source ??
          (s.remote ? new URL(s.remote.url).hostname : "Локальный файл"),
        published: e?.published,
        format: s.format ?? "srs",
        version: s.current?.digest ?? s.id,
        size: s.current?.size ?? this.legacy.get(s.id)?.size,
        updatedAt: s.current?.updatedAt ?? this.legacy.get(s.id)?.updatedAt,
        status:
          this.problems.get(s.id) ??
          (!e && /^(geoip|geosite):/.test(s.id)
            ? "Удалён из источника · кэш"
            : "В кэше"),
      });
    }
    return [...map.values()];
  }
  async importFile(file: string) {
    const ext = path.extname(file).toLowerCase();
    if (ext !== ".json" && ext !== ".srs")
      throw Error("Выберите .json или .srs");
    const bytes = await boundedFile(file);
    return this.install(
      {
        id: hash(bytes),
        name: path.basename(file),
        format: ext === ".json" ? "json" : "srs",
      },
      bytes,
    );
  }
  async add(source: RemoteSource, signal?: AbortSignal) {
    if (
      !source ||
      typeof source.name !== "string" ||
      !source.name.trim() ||
      source.name.length > 150 ||
      typeof source.url !== "string" ||
      source.url.length > 2048 ||
      !["json", "srs"].includes(source.format)
    )
      throw Error("Проверьте параметры источника");
    const url = new URL(source.url);
    if (url.protocol !== "https:" || url.username || url.password || url.hash)
      throw Error("Укажите HTTPS URL без фрагмента и встроенного логина");
    if (
      source.checksum !== undefined &&
      (typeof source.checksum !== "string" || !digest.test(source.checksum))
    )
      throw Error("Требуется SHA-256 в hex");
    const remote = {
      name: source.name.trim(),
      url: url.href,
      format: source.format,
      checksum: source.checksum,
    };
    const id = "remote:" + hash(url.href + ":" + remote.format);
    return this.retrieve(
      {
        ...this.items().find((s) => s.id === id),
        id,
        name: remote.name,
        format: remote.format,
        remote,
      },
      signal,
    );
  }
  private async install(
    item: SetResource,
    bytes: Buffer,
    signal?: AbortSignal,
  ) {
    const current = {
      digest: hash(bytes),
      size: bytes.length,
      updatedAt: Date.now(),
    };
    const next = {
      ...item,
      current,
      checkedAt: Date.now(),
      previous:
        item.current && item.current.digest !== current.digest
          ? item.current
          : item.previous,
    };
    if (item.current?.digest === current.digest) next.current = item.current;
    await this.check(
      this.binary(),
      this.dir,
      bytes,
      item.format ?? "srs",
      signal,
    );
    await atomic(cachePath(this.dir, next), bytes);
    signal?.throwIfAborted();
    await this.save(next);
    this.problems.delete(next.id);
    return next;
  }
  preview(profile: RoutingProfile) {
    const files: Record<string, string> = {};
    for (const id of requiredSets(profile)) {
      const entry = this.entries.get(id);
      if (entry) files[id] = "category.srs";
    }
    return files;
  }
  private async retrieve(item: SetResource, signal?: AbortSignal) {
    const e = this.entries.get(item.id),
      url = item.remote?.url ?? e?.url;
    if (!url) throw Error("Источник категории недоступен: " + item.id);
    if (e && item.sourceBlob === e.blob && (await this.valid(item))) {
      const next = { ...item, checkedAt: Date.now() };
      await this.save(next);
      this.problems.delete(item.id);
      return next;
    }
    const bytes = await this.fetch(url, limit, signal);
    if (e) {
      const blob = createHash("sha1")
        .update("blob " + bytes.length + "\0")
        .update(bytes)
        .digest("hex");
      if (e.blob !== blob || e.size !== bytes.length)
        throw Error("Файл отличается от записи в каталоге");
      if (e.sidecar) {
        const declared = (await this.fetch(e.url + ".sha256sum", 2048, signal))
          .toString()
          .trim()
          .split(/\s+/)[0];
        if (hash(bytes) !== declared) throw Error("Неверная SHA-256 источника");
      }
    }
    if (item.remote?.checksum && hash(bytes) !== item.remote.checksum)
      throw Error("Неверная SHA-256 источника");
    return this.install({ ...item, sourceBlob: e?.blob }, bytes, signal);
  }
  async update(id: string, signal?: AbortSignal, refresh = true) {
    const e = this.entries.get(id);
    const item =
      this.items().find((s) => s.id === id) ??
      (e ? { id, name: e.name, format: e.format } : undefined);
    if (!item) throw Error("Категория отсутствует в источнике: " + id);
    try {
      if (refresh && /^(geosite|geoip):/.test(id))
        await this.refreshIndex(this.key(id), signal);
      return await this.retrieve(item, signal);
    } catch (e) {
      this.problems.set(id, "Ошибка обновления");
      throw e;
    }
  }
  private async valid(s: SetResource, prev = false) {
    const expected =
      (prev ? s.previous?.digest : s.current?.digest) ?? (!prev ? s.id : "");
    try {
      return hash(await boundedFile(cachePath(this.dir, s, prev))) === expected;
    } catch {
      return false;
    }
  }
  async rollback(id: string) {
    const item = this.items().find((s) => s.id === id);
    if (!item?.previous || !(await this.valid(item, true)))
      throw Error("Рабочая резервная версия недоступна");
    await this.save({
      ...item,
      current: item.previous,
      previous: undefined,
      sourceBlob: undefined,
      checkedAt: Date.now(),
    });
    this.problems.delete(id);
  }
  async ensure(profile: RoutingProfile | null, signal?: AbortSignal) {
    for (const id of requiredSets(profile)) {
      signal?.throwIfAborted();
      const s = this.items().find((x) => x.id === id);
      if (s && (await this.valid(s))) continue;
      if (s?.previous && (await this.valid(s, true))) {
        await this.save({
          ...s,
          current: s.previous,
          previous: undefined,
          sourceBlob: undefined,
        });
        this.warn("Восстановлена предыдущая версия набора " + s.name);
        continue;
      }
      if (!this.entries.has(id) && /^(geosite|geoip):/.test(id)) {
        try {
          await this.refreshIndex(this.key(id), signal);
        } catch {
          signal?.throwIfAborted();
        }
      }
      if (!this.entries.has(id) && !s?.remote) {
        this.problems.set(id, "Недоступен");
        throw Error("Набор недоступен: " + id + ". Подключение отклонено.");
      }
      try {
        await this.update(id, signal, false);
      } catch (e) {
        if (!this.entries.has(id) || signal?.aborted) throw e;
        await this.update(id, signal, true);
      }
    }
  }
  private attempts = new Map<string, number>();
  async due(hours: number, signal?: AbortSignal) {
    if (!hours) return;
    const now = Date.now(),
      interval = hours * 3600000;
    const s = this.items().find(
      (s) =>
        (s.remote || /^(geosite|geoip):/.test(s.id)) &&
        now - (s.checkedAt ?? 0) >= interval &&
        now - (this.attempts.get(s.id) ?? 0) >= Math.min(interval, 3600000),
    );
    if (!s) return;
    this.attempts.set(s.id, now);
    try {
      await this.update(
        s.id,
        signal,
        now - (this.indexTime.get(this.key(s.id)) ?? 0) >=
          Math.min(interval, 3600000),
      );
    } catch {
      if (!signal?.aborted)
        this.warn(
          "Обновление не удалось: " + s.name + ". Сохранена предыдущая версия.",
        );
    }
  }
}
