import type { Snapshot } from "../src/shared/api/contracts";
import type { StoredProfile } from "./types";
type StoreData = Pick<
  Snapshot,
  | "url"
  | "warnings"
  | "info"
  | "selectedId"
  | "mode"
  | "apps"
  | "autoRefresh"
  | "interval"
  | "lastUpdate"
  | "corePath"
  | "closeToTray"
  | "theme"
> & { format: string; profiles: StoredProfile[] };
interface Encryption {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}
import fs from "node:fs/promises";
import path from "node:path";
const defaults: StoreData = {
  url: "",
  profiles: [],
  warnings: [],
  format: "",
  info: {},
  selectedId: "",
  mode: "all",
  apps: [],
  autoRefresh: true,
  interval: 360,
  lastUpdate: null,
  corePath: "",
  closeToTray: true,
  theme: "light",
};
class Store {
  file: string;
  data: StoreData;
  safe: Encryption;
  secure: boolean;
  constructor(dir: string, safeStorage: Encryption) {
    this.file = path.join(dir, "settings.json");
    this.safe = safeStorage;
    this.data = { ...defaults };
    this.secure = false;
  }
  async load() {
    this.secure = this.safe.isEncryptionAvailable();
    if (
      process.platform === "linux" &&
      this.safe.getSelectedStorageBackend?.() === "basic_text"
    )
      this.secure = false;
    try {
      const data = JSON.parse(await fs.readFile(this.file, "utf8"));
      let privateData = {};
      if (data.encrypted) {
        if (!this.secure)
          throw Error("Не удалось открыть хранилище ключей ОС.");
        privateData = JSON.parse(
          this.safe.decryptString(Buffer.from(data.encrypted, "base64")),
        );
      } else if (data.private) privateData = data.private;
      this.data = { ...defaults, ...data.settings, ...privateData };
    } catch (e) {
      if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) throw e;
    }
    return this.data;
  }
  async save() {
    const { url, profiles, ...settings } = this.data;
    const privateData = { url, profiles };
    const data = this.secure
      ? {
          settings,
          encrypted: this.safe
            .encryptString(JSON.stringify(privateData))
            .toString("base64"),
        }
      : { settings, private: privateData };
    const temp = this.file + ".tmp";
    await fs.writeFile(temp, JSON.stringify(data), { mode: 0o600 });
    await fs.rename(temp, this.file);
    await fs.chmod(this.file, 0o600).catch(() => {});
  }
}
export { Store };
