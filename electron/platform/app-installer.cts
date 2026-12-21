import { readFileSync } from "node:fs";
import path from "node:path";
import {
  AppImageUpdater,
  DebUpdater,
  NsisUpdater,
  type AppUpdater,
} from "electron-updater";

export class AppInstaller {
  private constructor(
    private readonly updater: AppUpdater,
    private readonly extension: string,
  ) {
    updater.logger = null;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
  }

  static detect(packaged: boolean) {
    if (!packaged) return null;
    if (process.platform === "win32")
      return new AppInstaller(new NsisUpdater(), ".exe");
    if (process.platform !== "linux") return null;
    if (process.env.APPIMAGE)
      return new AppInstaller(new AppImageUpdater(), ".appimage");
    try {
      if (
        readFileSync(
          path.join(process.resourcesPath, "package-type"),
          "utf8",
        ).trim() === "deb"
      )
        return new AppInstaller(new DebUpdater(), ".deb");
    } catch {
      /* An unpacked directory has no package marker. */
    }
    return null;
  }

  async download(version: string) {
    const result = await this.updater.checkForUpdates();
    if (
      !result?.isUpdateAvailable ||
      result.updateInfo.version !== version ||
      !result.updateInfo.files.some(
        (file) =>
          file.url.toLowerCase().endsWith(this.extension) && file.sha512,
      )
    )
      throw Error("Нет совместимого пакета для этой версии");
    await this.updater.downloadUpdate();
  }

  launch() {
    // BaseUpdater reports synchronous installation failures through an event.
    let failed = false;
    const onError = () => {
      failed = true;
    };
    this.updater.on("error", onError);
    try {
      this.updater.quitAndInstall();
      if (failed) throw Error("Не удалось запустить установщик");
    } finally {
      this.updater.removeListener("error", onError);
    }
  }
}
