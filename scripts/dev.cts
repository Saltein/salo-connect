import { spawn } from "node:child_process";
import path from "node:path";
const vite = path.join(process.cwd(), "node_modules/vite/bin/vite.js");
const electron = require("electron");
const builder = spawn(process.execPath, [vite, "build"], { stdio: "inherit" });
builder.on("exit", (code) => {
  if (code !== 0) {
    process.exitCode = code || 1;
    return;
  }
  const watcher = spawn(process.execPath, [vite, "build", "--watch"], {
    stdio: "inherit",
  });
  const gui = spawn(electron, ["."], { stdio: "inherit" });
  gui.on("exit", (code) => {
    watcher.kill();
    process.exitCode = code || 0;
  });
  gui.on("error", () => {
    watcher.kill();
    process.exitCode = 1;
  });
  for (const sig of ["SIGINT", "SIGTERM"])
    process.on(sig, () => {
      gui.kill();
      watcher.kill();
    });
});
