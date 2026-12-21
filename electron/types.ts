import type { Profile, Preferences } from "../src/shared/api/contracts";
export interface StoredProfile extends Profile {
  groupNodes?: (Record<string, unknown> & { tag: string })[];
  nativeXray?: string;
  sourceDocument?: string;
  sourceFormat?: "sing";
  singPolicy?: boolean;
  awg?: { dns?: string[]; allowed: string[] };
  outbound: Record<string, unknown> & {
    tls?: {
      server_name?: string;
      reality?: { public_key?: string; short_id?: string };
    };
    transport?: {
      type?: string;
      headers?: { Host?: string };
      service_name?: string;
      path?: string;
    };
    obfs?: { password?: string };
  };
}
export interface ConfigOptions {
  routing?: import("../src/shared/api/routing").RoutingProfile;
  ruleSetFiles?: Record<string, string>;
  profiles: StoredProfile[];
  selectedId: string;
  switchCandidates?: string[];
  mode?: Preferences["mode"];
  destinations?: string[];
  apps?: Preferences["apps"];
}
