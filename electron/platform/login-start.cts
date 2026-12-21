import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { app, shell } from "electron";
export const loginFlag = "--salo-login";
export async function registerLoginStart(
  enabled: boolean,
  runtime: Pick<typeof app, "getPath" | "getAppPath" | "isPackaged"> = app,
) {
  const linux = process.platform === "linux";
  if (!linux && process.platform !== "win32")
    throw Error("Автозапуск недоступен на этой платформе");
  const dir = linux
    ? path.join(runtime.getPath("appData"), "autostart")
    : path.join(
        runtime.getPath("appData"),
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
        "Startup",
      );
  const extension = linux ? ".desktop" : ".lnk";
  const file = path.join(dir, "salo.connect" + extension);
  if (!enabled) {
    await fs.rm(file, { force: true });
    return;
  }
  const binary =
    linux && runtime.isPackaged && process.env.APPIMAGE
      ? process.env.APPIMAGE
      : process.execPath;
  const args = runtime.isPackaged
    ? [loginFlag]
    : [runtime.getAppPath(), loginFlag];
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, ".salo-" + randomUUID() + extension);
  try {
    if (linux) {
      const quote = (arg: string) => {
        if (/[\r\n]/.test(arg))
          throw Error("Неподдерживаемый путь для автозапуска");
        return (
          '"' +
          arg
            .replace(/%/g, "%%")
            .replace(/["`$\\]/g, (c) => "\\" + c)
            .replace(/\\/g, "\\\\") +
          '"'
        );
      };
      await fs.writeFile(
        tmp,
        [
          "[Desktop Entry]",
          "Type=Application",
          "Name=salo.connect",
          "Exec=" + [binary, ...args].map(quote).join(" "),
          "Terminal=false",
          "",
        ].join("\n"),
        { mode: 0o600, flag: "wx" },
      );
    } else if (
      !shell.writeShortcutLink(tmp, "create", {
        target: binary,
        args: args.map((a) => '"' + a + '"').join(" "),
      })
    )
      throw Error("Не удалось создать ярлык автозапуска");
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
