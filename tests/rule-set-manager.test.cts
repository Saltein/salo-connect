import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  bundledCatalog,
  parseIndex,
  type Download,
} from "../electron/rule-set-catalog.cjs";
import { RuleSetManager, cachePath } from "../electron/rule-set-manager.cjs";
import { readProfile, compilePolicy } from "../electron/profile-routing.cjs";
import { blankProfile, type SetResource } from "../src/shared/api/routing";

const revision = "1".repeat(40),
  published = "2026-01-01T00:00:00Z";
const bytes = Buffer.from("category-test-data");
const blob = createHash("sha1")
  .update("blob " + bytes.length + "\0")
  .update(bytes)
  .digest("hex");
const tree = {
  sha: revision,
  truncated: false,
  tree: [
    {
      type: "blob",
      path: "geosite-example.srs",
      sha: blob,
      size: bytes.length,
    },
    { type: "blob", path: "not-a-category.txt" },
  ],
};
function profile(id: string) {
  return readProfile({
    ...blankProfile,
    rules: [
      {
        id: "1",
        name: "deny",
        enabled: true,
        condition: {
          operator: "not",
          children: [{ field: "ruleSet", value: id }],
        },
        action: { type: "block" },
      },
    ],
  });
}
async function fixture(t: test.TestContext, fetch: Download) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "salo-rules-"));
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  const items = new Map<string, SetResource>(),
    warnings: string[] = [];
  const manager = () =>
    new RuleSetManager(
      dir,
      () => [...items.values()],
      async (s) => {
        items.set(s.id, s);
      },
      () => "test",
      (s) => warnings.push(s),
      fetch,
      async (_bin, _dir, content) => {
        if (!content.length) throw Error("invalid file");
      },
    );
  const m = manager();
  await m.init();
  return { dir, items, warnings, m, manager };
}
test("catalog contains real service IDs, ignores unrelated files and rejects truncated indices", () => {
  const built = bundledCatalog();
  for (const id of [
    "geosite:youtube",
    "geosite:google-gemini",
    "geoip:google",
    "geoip:ru",
    "geosite:category-ru",
    "geosite:category-ads-all",
  ])
    assert(built.has(id));
  const [e] = parseIndex("geosite", { revision, published, tree });
  assert.equal(e.id, "geosite:example");
  assert(e.url.includes(revision));
  assert.equal(e.size, bytes.length);
  assert.throws(() => parseIndex("geoip", { revision, published, tree }));
  assert.throws(() =>
    parseIndex("geosite", {
      revision,
      published,
      tree: { ...tree, truncated: true },
    }),
  );
});
test("index refresh downloads metadata only, fetches dependency once and reopens offline", async (t) => {
  let offline = false,
    reads = 0,
    broken = false;
  const f = await fixture(t, async (url) => {
    if (offline) throw Error("offline");
    if (url.includes("/commits/"))
      return Buffer.from(
        JSON.stringify({
          sha: revision,
          commit: { tree: { sha: revision }, committer: { date: published } },
        }),
      );
    if (url.includes("/git/trees/")) return Buffer.from(JSON.stringify(tree));
    reads++;
    return broken ? Buffer.from("corrupt") : bytes;
  });
  await f.m.refreshIndex("geosite");
  assert.equal(reads, 0);
  const p = profile("geosite:example");
  const disabled = {
    ...p,
    rules: p.rules.map((r) => ({ ...r, enabled: false })),
  };
  await f.m.ensure(disabled);
  assert.equal(reads, 0);
  broken = true;
  await assert.rejects(f.m.ensure(p), /каталоге/);
  assert.equal(f.items.size, 0);
  broken = false;
  await f.m.ensure(p);
  const count = reads;
  offline = true;
  const m = f.manager();
  await m.init();
  await m.ensure(p);
  assert.equal(reads, count);
  assert(!m.catalog().some((c) => c.id === "geosite:youtube"));
  const file = cachePath(f.dir, f.items.get("geosite:example")!);
  assert.equal(
    compilePolicy(p, "current", { "geosite:example": file }, "linux").sets[0]
      .format,
    "binary",
  );
  await fs.writeFile(file, "damaged");
  await assert.rejects(m.ensure(p));
  assert.equal(reads, count);
});
test("remote update retains working files and rolls back offline after cache corruption", async (t) => {
  let content = Buffer.from("v1"),
    reads = 0;
  const { m, items, dir, warnings } = await fixture(t, async () => {
    reads++;
    return content;
  });
  const source = {
    url: "https://example.test/sets.json",
    name: "My rules",
    format: "json" as const,
  };
  await assert.rejects(
    m.add({ ...source, checksum: "0".repeat(64) }),
    /SHA-256/,
  );
  assert.equal(items.size, 0);
  const first = await m.add(source);
  content = Buffer.from("v2");
  await m.update(first.id);
  const second = items.get(first.id)!;
  assert.deepEqual(second.previous, first.current);
  assert.equal(await fs.readFile(cachePath(dir, first), "utf8"), "v1");
  assert.equal(
    compilePolicy(
      profile(first.id),
      "a",
      { [first.id]: cachePath(dir, second) },
      "linux",
    ).sets[0].format,
    "source",
  );
  content = Buffer.alloc(0);
  await assert.rejects(m.update(first.id));
  assert.deepEqual(items.get(first.id), second);
  await fs.writeFile(cachePath(dir, second), "broken");
  const before = reads;
  await m.ensure(profile(first.id));
  assert.equal(reads, before);
  assert.equal(items.get(first.id)?.current?.digest, first.current?.digest);
  assert(warnings.length);
});
test("scheduled updates respect interval, refresh only installed sets and back off after failure", async (t) => {
  let reads = 0,
    fail = false;
  const { m, items } = await fixture(t, async () => {
    reads++;
    if (fail) throw Error("offline");
    return bytes;
  });
  await m.due(24);
  assert.equal(reads, 0);
  const s = await m.add({
    url: "https://example.test/a.srs",
    name: "local",
    format: "srs",
  });
  await m.due(1);
  assert.equal(reads, 1);
  items.set(s.id, { ...s, checkedAt: 0 });
  await m.due(0);
  assert.equal(reads, 1);
  fail = true;
  await m.due(1);
  await m.due(1);
  assert.equal(reads, 2);
});
