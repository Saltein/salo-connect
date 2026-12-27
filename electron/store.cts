import { defaultRustSettings, defaultZapretFilters, readZapretFilters } from "../src/shared/api/zapret";
import { readZapretEngine, readZapretMode, validateRustSettings } from "./zapret-routing.cjs";
import { qualityDefaults } from "../src/shared/api/quality";
import { readQuality } from "./smart-server-selector.cjs";
import { legacyProfile, readProfile } from "./profile-routing.cjs";
import {
  SecureStorageService,
  type Encryption,
} from "./secure-storage-service.cjs";
import { NetworkError } from "./errors";
import { randomUUID } from "node:crypto";
import type { Snapshot } from "../src/shared/api/contracts";
import { isDeepStrictEqual } from "node:util";
import type { ConnectionConfig } from "./core.cjs";
import type { StoredProfile } from "./types";
export type StoreData = Pick<
  Snapshot,
  | "quality"
  | "qualityHistory"
  | "routingProfiles"
  | "appliedRouting"
  | "ruleSetInterval"
  | "ruleSets"
  | "subscriptions"
  | "url"
  | "warnings"
  | "info"
  | "selectedId"
  | "routingEditor"
  | "mode"
  | "destinations"
  | "apps"
  | "autoRefresh"
  | "interval"
  | "lastUpdate"
  | "zapretMode"
  | "zapretServices"
  | "zapretEngine"
  | "zapretAutoUpdate"
  | "zapretRustSettings"
  | "zapretFilters"
  | "coreChoice"
  | "xrayPath"
  | "corePath"
  | "showFolderTags"
  | "startAtLogin"
  | "vpnAtLogin"
  | "showQualityDetails"
  | "closeToTray"
  | "theme"
> & {
  originals?: Record<string, string>;
  format: string;
  profiles: StoredProfile[];
  lastWorking?: ConnectionConfig;
};
import fs from "node:fs/promises";
import path from "node:path";
const defaults: StoreData = {
  zapretMode: "off",
  zapretEngine: process.platform === "win32" ? "flowseal" : "rust",
  zapretAutoUpdate: true,
  zapretServices: "both",
  zapretRustSettings: defaultRustSettings,
  zapretFilters: defaultZapretFilters,
  quality: qualityDefaults,
  qualityHistory: {},
  routingProfiles: [],
  appliedRouting: null,
  ruleSets: [],
  subscriptions: [],
  url: "",
  profiles: [],
  warnings: [],
  format: "",
  info: {},
  selectedId: "",
  routingEditor: "simple",
  mode: "all",
  destinations: [],
  apps: [],
  autoRefresh: true,
  interval: 360,
  lastUpdate: null,
  corePath: "",
  xrayPath: "",
  coreChoice: "auto",
  showFolderTags: true,
  startAtLogin: false,
  vpnAtLogin: false,
  showQualityDetails: false,
  closeToTray: true,
  theme: "light",
};
function missing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
export class SettingsService {
  readonly file: string;
  data = structuredClone(defaults);
  private committed?: StoreData;
  private vault: SecureStorageService;
  get secure() {
    return this.vault.available;
  }
  constructor(dir: string, backend: Encryption) {
    this.file = path.join(dir, "settings.json");
    this.vault = new SecureStorageService(backend);
  }
  private async read(file: string): Promise<StoreData> {
    const envelope = JSON.parse(await fs.readFile(file, "utf8"));
    if (!envelope || typeof envelope !== "object")
      throw Error("Повреждены настройки");
    if (
      envelope.schemaVersion !== undefined &&
      envelope.schemaVersion !== 1 &&
      envelope.schemaVersion !== 2
    )
      throw new NetworkError("storage", "Версия настроек не поддерживается");
    if (
      !envelope.settings ||
      typeof envelope.settings !== "object" ||
      Array.isArray(envelope.settings)
    )
      throw Error("Повреждены настройки");
    const privateData = this.vault.decode(envelope);
    if (
      !privateData ||
      typeof privateData !== "object" ||
      Array.isArray(privateData)
    )
      throw Error("Повреждены приватные настройки");
    const d: StoreData = {
      ...structuredClone(defaults),
      ...envelope.settings,
      ...privateData,
      qualityHistory: {},
    };
    d.zapretRustSettings = validateRustSettings(d.zapretRustSettings);
    d.zapretFilters = readZapretFilters(d.zapretFilters);
    d.zapretMode = readZapretMode(d.zapretMode);
    if (process.platform === "win32" || process.platform === "linux")
      d.zapretEngine = process.platform === "linux" ? "rust" : readZapretEngine(d.zapretEngine);
    if (typeof d.zapretAutoUpdate !== "boolean") throw Error("Неверная настройка обновления Zapret");
    const services = readZapretMode(d.zapretMode === "off" ? d.zapretServices : d.zapretMode);
    d.zapretServices = services === "off" ? "both" : services;
    if (!("coreChoice" in envelope.settings) && d.corePath)
      d.coreChoice = "sing-box";
    if (
      !["auto", "xray", "sing-box"].includes(d.coreChoice ?? "") ||
      typeof d.xrayPath !== "string"
    )
      throw Error("Повреждены настройки ядер");
    if (
      !Array.isArray(d.profiles) ||
      !Array.isArray(d.subscriptions) ||
      !Array.isArray(d.apps) ||
      !Array.isArray(d.destinations)
    )
      throw Error("Повреждены списки настроек");
    if (
      d.lastWorking &&
      (typeof d.lastWorking.binary !== "string" ||
        typeof d.lastWorking.options?.selectedId !== "string" ||
        !Array.isArray(d.lastWorking.options.profiles))
    )
      throw Error("Повреждена последняя рабочая конфигурация");
    // Keep existing VPS connections available as manually managed profiles.
    for (const profile of d.profiles) {
      if (profile.sourceId === "self-hosted") delete profile.sourceId;
    }
    if (d.url && !("subscriptions" in privateData)) {
      const id = "legacy";
      d.subscriptions = [
        {
          id,
          url: d.url,
          warnings: d.warnings,
          info: d.info,
          lastUpdate: d.lastUpdate,
        },
      ];
      d.profiles = d.profiles.map((p) => ({
        ...p,
        sourceId: id,
        id: id + ":" + p.id,
      }));
      if (d.selectedId) d.selectedId = id + ":" + d.selectedId;
    }

    if (
      envelope.schemaVersion !== 2 &&
      !("routingProfiles" in envelope.settings)
    ) {
      d.routingProfiles = [
        {
          ...legacyProfile(
            d,
            !!d.profiles.find((p) => p.id === d.selectedId)?.awg,
          ),
          id: "migrated",
          modifiedAt: new Date().toISOString(),
        },
      ];
    } else {
      if (!Array.isArray(d.routingProfiles) || !Array.isArray(d.ruleSets))
        throw Error("Повреждены профили маршрутизации");
      d.routingProfiles = d.routingProfiles.map(readProfile);
      if (d.appliedRouting !== null)
        d.appliedRouting = readProfile(d.appliedRouting);
    }
    d.routingEditor =
      d.appliedRouting || d.routingEditor === "advanced"
        ? "advanced"
        : "simple";
    d.quality = readQuality(
      d.quality ?? qualityDefaults,
      new Set(d.profiles.map((p) => p.id)),
      d.quality?.groups.map((g) => g.name),
    );
    return d;
  }
  private encode(data: StoreData) {
    const {
      url,
      subscriptions,
      profiles,
      quality,
      qualityHistory: _sessionHistory,
      originals,
      ruleSets,
      lastWorking,
      ...settings
    } = data;
    return JSON.stringify({
      schemaVersion: 2,
      settings,
      ...this.vault.encode({
        url,
        subscriptions,
        profiles,
        quality,
        originals,
        ruleSets,
        lastWorking,
      }),
    });
  }
  private async atomic(file: string, contents: string) {
    const tmp = file + "." + randomUUID() + ".tmp";
    try {
      await fs.writeFile(tmp, contents, {
        mode: 0o600,
        flag: "wx",
        flush: true,
      });
      await fs.rename(tmp, file);
    } finally {
      await fs.rm(tmp, { force: true });
    }
  }
  async load() {
    try {
      this.data = await this.read(this.file);
    } catch (error) {
      // An inaccessible keyring or a newer schema must never be downgraded.
      if (
        error instanceof NetworkError ||
        (!(error instanceof SyntaxError) &&
          error instanceof Error &&
          "code" in error &&
          !missing(error))
      )
        throw error;
      let backup: StoreData;
      try {
        backup = await this.read(this.file + ".bak");
      } catch (backupError) {
        if (missing(error) && missing(backupError)) return this.data;
        throw missing(backupError) ? error : backupError;
      }
      await this.atomic(this.file, this.encode(backup));
      this.data = backup;
    }
    this.committed = structuredClone(this.data);
    return this.data;
  }
  // The caller serializes transactions using the connection operation queue.
  save(candidate = this.data) {
    return this.commit(candidate, this.committed);
  }
  restore(previous: StoreData) {
    // The attempted configuration must not become the recovery backup.
    return this.commit(previous);
  }
  private async commit(candidate: StoreData, backup?: StoreData) {
    const next = structuredClone(candidate);
    if (next.originals) {
      const used = new Set(next.profiles.map((p) => p.sourceDocument));
      next.originals = Object.fromEntries(
        Object.entries(next.originals).filter(([id]) => used.has(id)),
      );
    }
    const catalog = new Set(next.profiles.map((p) => p.id));
    if (next.quality) {
      next.quality.favorites = next.quality.favorites.filter((id) =>
        catalog.has(id),
      );
      next.quality.groups.forEach(
        (group) => (group.ids = group.ids.filter((id) => catalog.has(id))),
      );
    }
    if (next.qualityHistory)
      for (const id of Object.keys(next.qualityHistory))
        if (!catalog.has(id)) delete next.qualityHistory[id];
    const previous = next.lastWorking;
    if (
      previous &&
      !previous.options.profiles.every((old) =>
        next.profiles.some((profile) => isDeepStrictEqual(profile, old)),
      )
    )
      delete next.lastWorking;
    try {
      const encoded = this.encode(next);
      if (backup) await this.atomic(this.file + ".bak", this.encode(backup));
      await this.atomic(this.file, encoded);
    } catch {
      throw new NetworkError("storage", "Не удалось сохранить настройки");
    }
    this.data = next;
    this.committed = structuredClone(next);
  }
}
export { SettingsService as Store };
