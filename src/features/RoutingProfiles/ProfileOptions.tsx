import {
  manualTestProfiles,
  presets,
  type RoutingProfile,
} from "@/shared/api/routing";

export function ProfileOptions({ profiles }: { profiles: RoutingProfile[] }) {
  return (
    <>
      <optgroup label="Встроенные">
        {presets.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.name}
          </option>
        ))}
      </optgroup>
      <optgroup label="Ручная проверка">
        {manualTestProfiles.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.name}
          </option>
        ))}
      </optgroup>
      {profiles.map((profile) => (
        <option key={profile.id} value={profile.id}>
          {profile.name}
        </option>
      ))}
    </>
  );
}
