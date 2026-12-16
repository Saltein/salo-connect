import { NetworkError } from "./errors";
export interface Encryption {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

export class SecureStorageService {
  private needsKeyring = false;
  constructor(private backend: Encryption) {}
  get available() {
    return (
      this.backend.isEncryptionAvailable() &&
      !(
        process.platform === "linux" &&
        this.backend.getSelectedStorageBackend?.() === "basic_text"
      )
    );
  }
  encode(value: object) {
    if (this.available) {
      const encrypted = this.backend
        .encryptString(JSON.stringify(value))
        .toString("base64");
      this.needsKeyring = true;
      return { encrypted };
    }
    if (this.needsKeyring)
      throw new NetworkError("storage", "Хранилище ключей ОС недоступно");
    return { private: value };
  }
  decode(envelope: { encrypted?: unknown; private?: unknown }) {
    if (typeof envelope.encrypted === "string") {
      try {
        if (!this.available) throw Error();
        this.needsKeyring = true;
        return JSON.parse(
          this.backend.decryptString(Buffer.from(envelope.encrypted, "base64")),
        );
      } catch {
        throw new NetworkError(
          "storage",
          "Не удалось открыть хранилище ключей ОС",
        );
      }
    }
    if (
      !envelope.private ||
      typeof envelope.private !== "object" ||
      Array.isArray(envelope.private)
    )
      throw Error("Повреждены приватные настройки");
    return envelope.private;
  }
}
