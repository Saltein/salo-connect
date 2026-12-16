import test from "node:test";
import assert from "node:assert/strict";
import {
  releaseAsset,
  verifyArchive,
  xrayReleaseAsset,
} from "../electron/engine-installer.cjs";

test("selects the pinned platform archive and digest", () => {
  for (const [platform, os, extension] of [
    ["linux", "linux", ".tar.gz"],
    ["win32", "windows", ".zip"],
  ]) {
    for (const [arch, suffix] of [
      ["x64", "amd64"],
      ["arm64", "arm64"],
    ]) {
      const asset = releaseAsset(platform, arch);
      assert.equal(asset.folder, `sing-box-1.14.8-${os}-${suffix}`);
      assert.ok(asset.url.endsWith(asset.folder + extension));
      assert.match(asset.hash, /^[a-f0-9]{64}$/);
    }
  }
  assert.throws(() => releaseAsset("linux", "ia32"));
});

test("rejects altered archive contents", () => {
  const digest =
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  verifyArchive(Buffer.from("abc"), digest);
  assert.throws(() => verifyArchive(Buffer.from("abd"), digest), /сумма/);
});

test("Xray resolves the fixed upstream ZIP for each supported target", () => {
  for (const [platform, os] of [
    ["linux", "linux"],
    ["win32", "windows"],
  ]) {
    for (const [arch, suffix] of [
      ["x64", "64"],
      ["arm64", "arm64-v8a"],
    ]) {
      const asset = xrayReleaseAsset(platform, arch);
      assert.equal(asset.folder, `xray-26.11.9-${os}-${suffix}`);
      assert.equal(
        asset.url,
        `https://github.com/XTLS/Xray-core/releases/download/v26.11.9/Xray-${os}-${suffix}.zip`,
      );
      assert.match(asset.hash, /^[a-f0-9]{64}$/);
    }
  }
  assert.throws(() => xrayReleaseAsset("linux", "ia32"), /Xray вручную/);
  assert.throws(
    () =>
      verifyArchive(
        Buffer.from("invalid"),
        xrayReleaseAsset("linux", "x64").hash,
        "Xray",
      ),
    /архива Xray/,
  );
});
