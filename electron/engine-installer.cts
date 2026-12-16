import { installWindows, installWindowsXray } from "./platform/windows.cjs";
import { installLinux, installLinuxXray } from "./platform/linux.cjs";
import { createHash } from "node:crypto";
import { fetchBytes } from "./net.cjs";

const lxHashes = {
  linux: {
    x64: "bc6a6eb694d9235eca85ac54078e345b04cbd2a9515a9e8357fcdf5a5f88b167",
    arm64: "5fa8a9040bd7432ef8f9913e6f326c2e14021e3b25d69e333a359ae358a71ae3",
  },
  win32: {
    x64: "f63024fda569d159a1f41e9eb4de3afaaa465823cb76fc9fd9845319ccf74dcb",
    arm64: "39718e8e651ea6936964e88f5cd5ba7304fec79deed2355edfee236bd2fbc8e9",
  },
};
const hashes = {
  linux: {
    x64: "6e8f1df4be5a483351e55a2e6ab24e21b7a2c804d2d787a7899c7a969ee9f9b7",
    arm64: "26f6c5b2d0b5aa6d7397e55dfe594bdcd4cdb2a40e196bbe01c2acacd111fd70",
  },
  win32: {
    x64: "2d92eebbfe43cba7830eabac506309a97bf7ba6b2e8ba54543dc49baf3fb84f6",
    arm64: "20dbd31f7e016162159dc2028fb23ca48ac083ad71b7b99d881283093b5b3e9a",
  },
};

export function releaseAsset(platform: string, arch: string, awg = false) {
  if (
    (platform !== "linux" && platform !== "win32") ||
    (arch !== "arm64" && arch !== "x64")
  )
    throw Error("Для этой системы выберите sing-box вручную");
  const release = awg ? "1.14.7-lx.50" : "1.14.8";
  const repo = awg ? "Leadaxe/sing-box-lx" : "SagerNet/sing-box";
  const folder = `sing-box-${release}-${platform === "win32" ? "windows" : "linux"}-${arch === "x64" ? "amd64" : arch}`;
  const name = folder + (platform === "win32" ? ".zip" : ".tar.gz");
  return {
    folder,
    hash: (awg ? lxHashes : hashes)[platform][arch],
    url: `https://github.com/${repo}/releases/download/v${release}/${name}`,
  };
}

export function verifyArchive(
  bytes: Buffer,
  expected: string,
  engine = "sing-box",
) {
  if (createHash("sha256").update(bytes).digest("hex") !== expected)
    throw Error("Контрольная сумма архива " + engine + " не совпадает");
}

export async function installEngine(awg = false) {
  const asset = releaseAsset(process.platform, process.arch, awg);
  const { body } = await fetchBytes(asset.url, {
    max: 128 * 1024 * 1024,
    timeout: 120000,
  });
  verifyArchive(body, asset.hash);
  return process.platform === "win32"
    ? installWindows(body, asset.folder)
    : installLinux(body, asset);
}

const xrayHashes = {
  linux: {
    x64: "b651f7e1d9966ee2c1b1ee1bf8b52c72771824d3065dce96bbc8bcc19ed95f82",
    arm64: "64ed6858982a7f5eb85d88b811089063bd4f17561f4c8f44e0f1dc8e6f6430be",
  },
  win32: {
    x64: "1262522266337b824f07beb8e1375786b437683b3890105469088f8e17e0a69d",
    arm64: "9fdd48ff890e54ffdc37f92df9037c940fe4d4f914755b70cc644b97e9678a83",
  },
};

export function xrayReleaseAsset(platform: string, arch: string) {
  if (
    (platform !== "linux" && platform !== "win32") ||
    (arch !== "arm64" && arch !== "x64")
  )
    throw Error("Для этой системы выберите Xray вручную");
  const release = "26.11.9";
  const suffix =
    (platform === "win32" ? "windows" : "linux") +
    "-" +
    (arch === "x64" ? "64" : "arm64-v8a");
  return {
    folder: "xray-" + release + "-" + suffix,
    hash: xrayHashes[platform][arch],
    url: `https://github.com/XTLS/Xray-core/releases/download/v${release}/Xray-${suffix}.zip`,
  };
}

export async function installXray() {
  const asset = xrayReleaseAsset(process.platform, process.arch);
  const { body } = await fetchBytes(asset.url, {
    max: 128 * 1024 * 1024,
    timeout: 120000,
  });
  verifyArchive(body, asset.hash, "Xray");
  return process.platform === "win32"
    ? installWindowsXray(body, asset.folder)
    : installLinuxXray(body, asset);
}
