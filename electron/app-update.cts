import type { AppUpdate } from "../src/shared/api/contracts";

const endpoint =
  "https://api.github.com/repos/Saltein/salo-connect/releases/latest";
const stableTag = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;

export function readRelease(data: unknown, current: string) {
  if (
    !data ||
    typeof data !== "object" ||
    !("tag_name" in data) ||
    typeof data.tag_name !== "string" ||
    !("draft" in data) ||
    !("prerelease" in data)
  )
    throw Error("Некорректный ответ GitHub");
  if (data.draft === true || data.prerelease === true) return null;
  if (data.draft !== false || data.prerelease !== false)
    throw Error("Некорректный релиз");
  const version = stableTag.exec(data.tag_name)?.[1];
  if (!version || !stableTag.test(current))
    throw Error("Неизвестный формат версии");
  const parts = version.split(".").map(BigInt);
  const local = current.replace(/^v/, "").split(".").map(BigInt);
  const first = parts.findIndex((n, i) => n !== local[i]);
  return first >= 0 && parts[first] > local[first] ? version : null;
}

export async function latestRelease(current: string) {
  const response = await fetch(endpoint, {
    signal: AbortSignal.timeout(15000),
    redirect: "error",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw Error("GitHub недоступен");
  return readRelease(await response.json(), current);
}

export class AppUpdateService {
  state: AppUpdate;
  constructor(
    current: string,
    private readonly changed: () => void,
    private readonly lookup = latestRelease,
  ) {
    this.state = { current, version: null, phase: "idle", message: "" };
  }
  private set(patch: Partial<AppUpdate>) {
    this.state = { ...this.state, ...patch };
    this.changed();
  }
  async check() {
    if (["checking", "installing"].includes(this.state.phase)) return;
    this.set({ phase: "checking", message: "" });
    try {
      const version = await this.lookup(this.state.current);
      this.set({
        phase: version ? "available" : "current",
        version,
        message: "",
      });
    } catch {
      this.set({
        phase: "error",
        message:
          "Не удалось проверить обновления. Проверьте соединение и повторите попытку.",
      });
    }
  }
  async install(version: string, prepare: () => Promise<void>) {
    if (
      !version ||
      version !== this.state.version ||
      ["checking", "installing"].includes(this.state.phase)
    )
      throw Error("Сначала проверьте доступную версию");
    this.set({ phase: "installing", message: "" });
    try {
      await prepare();
    } catch {
      this.failInstall();
    }
  }
  failInstall() {
    this.set({
      phase: "error",
      message:
        "Не удалось установить обновление. Проверьте соединение и наличие пакета для вашей системы в релизе.",
    });
  }
}
