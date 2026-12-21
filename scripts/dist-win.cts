import fs from "node:fs/promises";
import path from "node:path";
import { build, Platform } from "electron-builder";
import { WineVmManager } from "app-builder-lib/out/vm/WineVm";
import { UninstallerReader } from "app-builder-lib/out/targets/nsis/nsisUtil";

// NSIS gives its temporary bootstrapper the final Setup.exe name. Publish
// artifacts only after both passes and electron-builder's size check succeed.
async function main() {
  const release = path.resolve("release");
  await fs.mkdir(release, { recursive: true });
  const staging = await fs.mkdtemp(path.join(release, ".windows-"));
  const original = WineVmManager.prototype.exec;
  try {
    if (process.platform === "linux") {
      // Use the builder's own NSIS reader (also used on macOS) for the
      // uninstaller-generation pass. Leave all other tool invocations alone.
      WineVmManager.prototype.exec = async function(file, args, options, log) {
        if (path.dirname(file) === staging && file.endsWith(".exe") &&
            args.length === 0 && options?.env?.__COMPAT_LAYER === "RunAsInvoker") {
          await UninstallerReader.exec(file, file.slice(0, -3) + "__uninstaller.exe");
          return "";
        }
        return original.call(this, file, args, options, log);
      };
    }
    const files = await build({
      targets: Platform.WINDOWS.createTarget("nsis"),
      config: { directories: { output: staging } },
      publish: "never",
    });
    if (!files.some(f => f.endsWith(".exe"))) throw Error("Сборка не создала установщик");
    // Channel metadata is written after the builder collects artifactPaths.
    const manifest = path.join(staging, "latest.yml");
    await fs.access(manifest);
    for (const file of new Set([...files, manifest])) {
      const target = path.join(release, path.basename(file));
      await fs.rename(file, target);
      console.log(target);
    }
  } finally {
    WineVmManager.prototype.exec = original;
    await fs.rm(staging, {recursive: true, force: true});
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
