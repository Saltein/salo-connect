import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { registerLoginStart } from "../electron/platform/login-start.cjs";

test(
  "Linux login entry uses the login marker and can be removed twice",
  { skip: process.platform !== "linux" },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-login-test-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const runtime = {
      getPath: () => dir,
      getAppPath: () => "/test/Example Project 10%",
      isPackaged: false,
    };
    const entry = path.join(dir, "autostart", "salo.connect.desktop");
    await registerLoginStart(true, runtime);
    assert(
      (await fs.readFile(entry, "utf8")).includes(
        '"/test/Example Project 10%%" "--salo-login"',
      ),
    );
    await registerLoginStart(false, runtime);
    await registerLoginStart(false, runtime);
    await assert.rejects(fs.stat(entry), { code: "ENOENT" });
  },
);
