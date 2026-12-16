import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Store } from "../electron/store.cjs";
test("safeStorage round-trip and fallback warning flag", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "quattro-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const safe = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "test",
    encryptString: (s: string) =>
      Buffer.from(Buffer.from(s).map((b) => b ^ 0x55)),
    decryptString: (b: Buffer) =>
      Buffer.from(b.map((n) => n ^ 0x55)).toString(),
  };
  const s = new Store(dir, safe);
  await s.load();
  s.data.url = "https://example.test/secret";
  s.data.selectedId = "node";
  await s.save();
  const raw = await fs.readFile(path.join(dir, "settings.json"), "utf8");
  assert(!raw.includes("https://example.test/secret"));
  const next = new Store(dir, safe);
  await next.load();
  assert.equal(next.data.url, s.data.url);
  assert.equal(next.data.selectedId, "node");
  const disabled = new Store(dir, {
    encryptString: () => {
      throw Error();
    },
    decryptString: () => {
      throw Error();
    },
    isEncryptionAvailable: () => false,
  });
  await assert.rejects(disabled.load());
});
test("Linux basic_text backend is explicitly treated as unencrypted", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "quattro-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const s = new Store(dir, {
    encryptString: () => {
      throw Error();
    },
    decryptString: () => {
      throw Error();
    },
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "basic_text",
  });
  await s.load();
  assert.equal(s.secure, false);
  s.data.url = "https://example.test/secret";
  await s.save();
  assert(
    JSON.parse(await fs.readFile(path.join(dir, "settings.json"), "utf8"))
      .private.url,
  );
});
