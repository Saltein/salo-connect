import type { CSSProperties } from "react";
import { folderPalette, type FolderColor } from "@/shared/api/quality";
import type { Ping, Profile } from "@/shared/api/contracts";
import { HorizontalScroll } from "@/shared/ui/HorizontalScroll";
import { Icon } from "@/shared/ui/Icon";
import s from "./ServerRow.module.scss";

interface Props {
  profile: Profile;
  folders: { name: string; color?: FolderColor }[];
  result?: Ping;
  probing: boolean;
  folderOpen: boolean;
  onFolder(): void;
  favorite: boolean;
  canFavorite: boolean;
  onFavorite(): void;
  selected: boolean;
  canSelect: boolean;
  reconnect?: boolean;
  canProbe: boolean;
  onSelect(id: string): void;
  onProbe(id: string): void;
}
export function ServerRow({
  profile,
  folders,
  folderOpen,
  onFolder,
  favorite,
  canFavorite,
  onFavorite,
  result,
  probing,
  selected,
  canSelect,
  reconnect,
  canProbe,
  onSelect,
  onProbe,
}: Props) {
  const ms = result?.ms;
  const latency =
    ms != null
      ? `${ms} мс`
      : result?.unavailable
        ? "Неприменимо"
        : result
          ? "Нет ответа"
          : "—";
  const latencyStyle = ms == null ? "" : ms < 180 ? s.good : s.slow;
  const endpoint =
    (reconnect ? "Нужно переподключение · " : "") +
    profile.type.toUpperCase() +
    (profile.server ? " · " + profile.server + ":" + profile.port : "");
  return (
    <div className={[s.server, selected && s.chosen].filter(Boolean).join(" ")}>
      <div className={s["server-select"]}>
        <button
          className={s.selectButton}
          disabled={!canSelect}
          title={`${profile.name} · ${endpoint}`}
          aria-label={`${profile.name} · ${endpoint}`}
          aria-pressed={selected}
          onClick={() => onSelect(profile.id)}
        />
        <span className={s.radio} aria-hidden="true" />
        <span className={s["server-name"]}>
          <b aria-hidden="true">{profile.name}</b>
          <span className={s.details}>
            <small aria-hidden="true">{endpoint}</small>
            {folders.length > 0 && (
              <HorizontalScroll
                className={s.tags}
                label={`Папки сервера ${profile.name}`}
                keyboardScroll
              >
                {folders.map((g) => (
                  <span
                    key={g.name}
                    className={s.tag}
                    title={g.name}
                    style={
                      {
                        "--folder-color": folderPalette[g.color ?? "mint"],
                      } as CSSProperties
                    }
                  >
                    {g.name}
                  </span>
                ))}
              </HorizontalScroll>
            )}
          </span>
        </span>
      </div>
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
      <span className={[s.ping, latencyStyle].join(" ")}>
        {probing ? (
          <span
            className={s.pingLoading}
            role="status"
            aria-label="Проверка задержки"
          />
        ) : (
          latency
        )}
      </span>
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
