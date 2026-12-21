import type { Ping, Profile } from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";
import s from "./ServerRow.module.scss";

interface Props {
  profile: Profile;
  result?: Ping;
  folderOpen: boolean;
  onFolder(): void;
  favorite: boolean;
  canFavorite: boolean;
  onFavorite(): void;
  selected: boolean;
  canSelect: boolean;
  canProbe: boolean;
  onSelect(id: string): void;
  onProbe(id: string): void;
}
export function ServerRow({
  profile,
  folderOpen,
  onFolder,
  favorite,
  canFavorite,
  onFavorite,
  result,
  selected,
  canSelect,
  canProbe,
  onSelect,
  onProbe,
}: Props) {
  const ms = result?.ms;
  const latency = ms != null ? `${ms} мс` : result ? "Нет ответа" : "—";
  const latencyStyle = ms == null ? "" : ms < 180 ? s.good : s.slow;
  return (
    <div className={[s.server, selected && s.chosen].filter(Boolean).join(" ")}>
      <button
        className={s["server-select"]}
        disabled={!canSelect}
        aria-pressed={selected}
        onClick={() => onSelect(profile.id)}
      >
        <span className={s["server-icon"]}>
          <Icon name="globe" />
        </span>
        <span className={s["server-name"]}>
          <b>{profile.name}</b>
          <small>
            {profile.type.toUpperCase()}
            {profile.server && " · " + profile.server + ":" + profile.port}
          </small>
        </span>
        <span className={s.radio} />
      </button>
      <button
        className={s["icon-btn"]}
        disabled={!canFavorite}
        aria-label="Избранное"
        aria-pressed={favorite}
        onClick={onFavorite}
      >
        {favorite ? "★" : "☆"}
      </button>
      <button
        className={s["icon-btn"]}
        disabled={!canFavorite}
        aria-expanded={folderOpen}
        aria-label={"Выбрать папки для " + profile.name}
        title="Выбрать папки"
        onClick={onFolder}
      >
        <Icon name="folder" size={17} />
      </button>
      <span className={[s.ping, latencyStyle].join(" ")}>{latency}</span>
      <button
        className={s["icon-btn"]}
        title={result?.error || "Проверить сервер"}
        disabled={!canProbe}
        onClick={() => onProbe(profile.id)}
      >
        <Icon name="pulse" size={17} />
      </button>
    </div>
  );
}
