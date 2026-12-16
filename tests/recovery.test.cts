import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SettingsService } from "../electron/store.cjs";
import { SettingsConfigHistory } from "../electron/connection-service.cjs";
import { parseUri } from "../electron/subscription.cjs";

const backend = {
  isEncryptionAvailable: () => false,
  encryptString: Buffer.from,
  decryptString: (b: Buffer) => b.toString(),
};
async function setup(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-recovery-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new SettingsService(dir, backend);
  await store.load();
  return { store, dir };
}
test("a corrupt primary recovers the previous generation and repairs the primary", async (t) => {
  const { store, dir } = await setup(t);
  await store.save({ ...store.data, theme: "dark" });
  await store.save({ ...store.data, theme: "light" });
  await fs.writeFile(store.file, "{");
  const recovered = new SettingsService(dir, backend);
  assert.equal((await recovered.load()).theme, "dark");
  assert.equal(
    JSON.parse(await fs.readFile(store.file, "utf8")).schemaVersion,
    2,
  );
  assert.equal((await new SettingsService(dir, backend).load()).theme, "dark");
});
test("future schema is preserved even if an older backup exists", async (t) => {
  const { store, dir } = await setup(t);
  await store.save();
  await store.save();
  const future = JSON.stringify({
    schemaVersion: 25,
    settings: {},
    private: {},
  });
  await fs.writeFile(store.file, future);
  await assert.rejects(new SettingsService(dir, backend).load(), {
    code: "storage",
  });
  assert.equal(await fs.readFile(store.file, "utf8"), future);
});
test("a failed backup write leaves committed settings untouched", async (t) => {
  const { store } = await setup(t);
  await store.save({ ...store.data, theme: "dark" });
  await fs.mkdir(store.file + ".bak");
  await assert.rejects(store.save({ ...store.data, theme: "light" }), {
    code: "storage",
  });
  assert.equal(store.data.theme, "dark");
  assert.equal(
    JSON.parse(await fs.readFile(store.file, "utf8")).settings.theme,
    "dark",
  );
});
test("last ready config survives restart and restores only connection settings", async (t) => {
  const { store, dir } = await setup(t);
  const p = parseUri("trojan://synthetic@vpn.example:443");
  await store.save({
    ...store.data,
    corePath: "test",
    selectedId: p.id,
    profiles: [p],
  });
  await new SettingsConfigHistory(store).remember({
    binary: "test",
    options: { profiles: [p], selectedId: p.id, mode: "all" },
  });
  await store.save({ ...store.data, mode: "include", theme: "dark" });
  const loaded = new SettingsService(dir, backend);
  await loaded.load();
  assert(await new SettingsConfigHistory(loaded).restoreSettings());
  assert.equal(loaded.data.mode, "all");
  assert.equal(loaded.data.theme, "dark");
  await loaded.save({ ...loaded.data, profiles: [] });
  assert.equal(loaded.data.lastWorking, undefined);
});
test("losing the keyring cannot turn encrypted settings or backup into plaintext", async (t) => {
  const { dir } = await setup(t);
  let available = true;
  const store = new SettingsService(dir, {
    ...backend,
    isEncryptionAvailable: () => available,
  });
  await store.load();
  await store.save({ ...store.data, url: "https://example.test/secret" });
  available = false;
  await assert.rejects(store.save({ ...store.data, theme: "dark" }), {
    code: "storage",
  });
  assert.equal(store.data.theme, "light");
  assert(!("private" in JSON.parse(await fs.readFile(store.file, "utf8"))));
});
