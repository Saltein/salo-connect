import { availablePresets, type RoutingProfile } from "@/shared/api/routing";

export function ProfileOptions({
  profiles,
  applied,
}: {
  profiles: RoutingProfile[];
  applied: RoutingProfile | null;
}) {
  return (
    <>
      <optgroup label="Встроенные">
        {availablePresets(applied).map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.name}
          </option>
        ))}
      </optgroup>
      {!!profiles.length && (
        <optgroup label="Мои профили">
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );
}
