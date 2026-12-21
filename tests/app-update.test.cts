import { test } from "node:test";
import assert from "node:assert/strict";
import { AppUpdateService, readRelease } from "../electron/app-update.cjs";

test("only newer stable GitHub releases are offered", () => {
  const release = { tag_name: "v1.10.0", draft: false, prerelease: false };
  assert.equal(readRelease(release, "1.9.9"), "1.10.0");
  assert.equal(readRelease(release, "1.10.0"), null);
  assert.equal(readRelease(release, "2.0.0"), null);
  assert.equal(readRelease({ ...release, prerelease: true }, "1.9.9"), null);
  assert.equal(readRelease({ ...release, draft: true }, "1.9.9"), null);
  assert.throws(() => readRelease({ tag_name: "latest" }, "1.0.0"));
});

test("concurrent checks share state, stale offers cannot install, failed installs can retry", async () => {
  let finish!: (version: string) => void;
  let calls = 0;
  const updates = new AppUpdateService(
    "1.0.0",
    () => {},
    () => {
      calls++;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  );
  const first = updates.check();
  await updates.check();
  assert.equal(calls, 1);
  finish("1.1.0");
  await first;
  await assert.rejects(updates.install("1.0.0", async () => assert.fail()));
  await updates.install("1.1.0", async () => {
    throw Error();
  });
  assert.equal(updates.state.phase, "error");
  await updates.install("1.1.0", async () => {
    await assert.rejects(updates.install("1.1.0", async () => assert.fail()));
    await updates.check();
    assert.equal(calls, 1);
  });
  assert.equal(updates.state.phase, "installing");
});
