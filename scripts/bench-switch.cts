import { spawnSync } from "node:child_process";
import path from "node:path";

const { status, error } = spawnSync(
  process.execPath,
  ["--test", path.join(__dirname, "../tests/switch-core.integration.cjs")],
  { env: { ...process.env, SALO_SWITCH_BENCH: "1" }, stdio: "inherit" },
);
if (error) throw error;
process.exitCode = status ?? 1;
