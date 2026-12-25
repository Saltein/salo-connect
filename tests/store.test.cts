import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Store } from "../electron/store.cjs";
test("safeStorage round-trip and fallback warning flag", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo.connect-test-"));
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
test("stores private data with a warning when secure storage is unavailable", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo.connect-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const s = new Store(dir, {
    encryptString: () => {
      throw Error();
    },
    decryptString: () => {
      throw Error();
    },
    // Linux may report encryption available even with the basic_text backend.
    isEncryptionAvailable: () => process.platform === "linux",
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
test("legacy subscription retains its selected server after migration and restart", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-migration-"));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const safe = { isEncryptionAvailable: () => false, encryptString: Buffer.from, decryptString: (b: Buffer) => b.toString() };
  const store = new Store(dir, safe);
  await fs.writeFile(store.file, JSON.stringify({
    settings: {selectedId: "node"},
    private: {url: "https://example.test/secret", profiles: [{id: "node"}]}
  }));
  await store.load();
  assert.equal(store.data.profiles[0].sourceId, store.data.subscriptions[0].id);
  assert.equal(store.data.selectedId, store.data.profiles[0].id);
  await store.save();
  const next = new Store(dir, safe);
  await next.load();
  assert.deepEqual(next.data, store.data);
});

test("settings v2 retains the explicitly configured sing-box and privately archives original provider JSON",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"salo-xr-migration-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const safe={isEncryptionAvailable:()=>false,encryptString:Buffer.from,decryptString:(v:Buffer)=>v.toString()};
  const store=new Store(dir,safe);
  await fs.writeFile(store.file,JSON.stringify({schemaVersion:2,settings:{corePath:"/trusted/sing-box",mode:"exclude",destinations:["example.org"]},private:{}}));
  await store.load();
  assert.equal(store.data.zapretMode,"off");
  assert.equal(store.data.zapretFilters?.ipset,"none");
  assert.equal(store.data.coreChoice,"sing-box");
  assert.deepEqual(store.data.destinations,["example.org"]);
  const {parseSubscription}=require("../electron/subscription.cjs") as typeof import("../electron/subscription.cjs");
  const source='  { "outbounds":[{"type":"trojan","server":"127.0.0.1","server_port":80,"password":"TEST_PRIVATE"}]}\n';
  const imported=parseSubscription(source);
  const original=imported.original!;
  await store.save({...store.data,profiles:imported.profiles,originals:{[original.id]:original.text},coreChoice:"auto",xrayPath:"/trusted/xray"});
  const envelope=JSON.parse(await fs.readFile(store.file,"utf8"));
  assert(!JSON.stringify(envelope.settings).includes("TEST_PRIVATE"));
  const restored=new Store(dir,safe);await restored.load();
  assert.equal(restored.data.originals?.[original.id],source);
  assert.equal(restored.data.corePath,"/trusted/sing-box");
  assert.equal(restored.data.xrayPath,"/trusted/xray");
});
