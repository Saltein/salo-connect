import {
  listLinuxApplications,
  listLinuxProcesses,
} from "./platform/linux.cjs";
import {
  listWindowsApplications,
  listWindowsProcesses,
} from "./platform/windows.cjs";
import type { CoreInstallVariant } from "../src/shared/api/contracts";
import { installEngine, installXray } from "./engine-installer.cjs";

// The future privileged installer accepts only a pinned variant, never a command or path.
export interface PrivilegedNetworkService {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  installCore(variant?: CoreInstallVariant): Promise<string>;
}
// This local implementation can be replaced by an authenticated OS service.
export class PlatformNetworkService implements PrivilegedNetworkService {
  constructor(
    readonly connect: () => Promise<void>,
    readonly disconnect: () => Promise<void>,
  ) {}
  installCore(variant?: CoreInstallVariant) {
    return variant === "xray"
      ? installXray()
      : installEngine(variant === "awg");
  }
}
export async function listProcesses() {
  if (process.platform === "win32") return listWindowsProcesses();
  if (process.platform === "linux") return listLinuxProcesses();
  return [];
}

export async function installedApplications() {
  return process.platform === "win32"
    ? listWindowsApplications()
    : process.platform === "linux"
      ? listLinuxApplications()
      : [];
}
