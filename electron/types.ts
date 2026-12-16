import type { Profile, Preferences } from "../src/shared/api/contracts";
export interface StoredProfile extends Profile {
  outbound: Record<string, unknown> & {
    tls?: {
      server_name?: string;
      reality?: { public_key?: string; short_id?: string };
    };
    transport?: {
      headers?: { Host?: string };
      service_name?: string;
      path?: string;
    };
    obfs?: { password?: string };
  };
}
export interface ConfigOptions {
  profiles: StoredProfile[];
  selectedId: string;
  mode?: Preferences["mode"];
  apps?: Preferences["apps"];
}
