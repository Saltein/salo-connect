import { useState } from "react";
import { useCommands } from "@/entities/client";
import {
  folderPalette,
  maxFolders,
  type FolderColor,
  type QualitySettings,
} from "@/shared/api/quality";
import { Icon } from "@/shared/ui/Icon";
import { Button } from "@/shared/ui/Button";
import s from "./ServerList.module.scss";

export function FolderBar({
  q,
  scope,
  select,
  disabled,
}: {
  q: QualitySettings;
  scope: string;
  select: (scope: string) => void;
  disabled: boolean;
}) {
  const [editor, setEditor] = useState<"new" | "edit" | null>(null),
    [name, setName] = useState(""),
    [color, setColor] = useState<FolderColor>("mint");
  const { act } = useCommands();
  const selected = q.groups.find((g) => "user:" + g.name === scope);
  const current = editor === "edit" ? selected : undefined;
  function open(mode: "new" | "edit") {
    const current = mode === "edit" ? selected : undefined;
    setName(current?.name ?? "");
    setColor(current?.color ?? "mint");
    setEditor(editor === mode ? null : mode);
  }
  const buttons = [
    { key: "", label: "Все" },
    { key: "favorites", label: "Избранное" },
    ...q.groups.map((g) => ({
      key: "user:" + g.name,
      label: g.name,
      color: g.color ?? "mint",
    })),
  ];
  const clean = name.trim();
  const valid =
    clean &&
    !q.groups.some((g) => g !== current && g.name === clean) &&
    !["все", "избранное"].includes(clean.toLowerCase());
  async function save(remove: boolean) {
    const groups = current
      ? remove
        ? q.groups.filter((g) => g !== current)
        : q.groups.map((g) =>
            g === current ? { ...g, name: clean, color } : g,
          )
      : [...q.groups, { name: clean, color, ids: [] }];
    const success = await act("folders", async () => {
      await window.vpn.qualitySettings({
        ...q,
        groups,
        group:
          current && q.group === current.name ? (remove ? "" : clean) : q.group,
      });
      return true;
    });
    if (success) {
      select(remove ? "" : "user:" + clean);
      setEditor(null);
    }
  }
  return (
    <div>
      <div className={s.bubbles} role="group" aria-label="Папки серверов">
        {buttons.map((b) => (
          <button
            key={b.key}
            aria-pressed={scope === b.key}
            className={s.bubble}
            style={
              "color" in b
                ? { backgroundColor: folderPalette[b.color as FolderColor] }
                : undefined
            }
            onClick={() => {
              select(b.key);
              setEditor(null);
            }}
          >
            {b.label}
          </button>
        ))}
        <button
          className={s.bubble}
          disabled={disabled || q.groups.length >= maxFolders}
          title="Создать папку"
          aria-label="Создать папку"
          aria-expanded={editor === "new"}
          onClick={() => open("new")}
        >
          <Icon name="plus" size={16} />
        </button>
        {selected && (
          <button
            className={s.bubble}
            disabled={disabled}
            title="Изменить папку"
            aria-label="Изменить папку"
            aria-expanded={editor === "edit"}
            onClick={() => open("edit")}
          >
            <Icon name="settings" size={16} />
          </button>
        )}
      </div>
      {editor && (
        <fieldset className={s.folderEditor} disabled={disabled}>
          <legend>{current ? "Изменить папку" : "Новая папка"}</legend>
          <input
            aria-label="Название папки"
            placeholder="Название папки"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {Object.entries(folderPalette).map(([k, v], i) => (
            <button
              key={k}
              className={s.swatch}
              style={{ backgroundColor: v }}
              aria-label={
                [
                  "Мятный",
                  "Голубой",
                  "Сиреневый",
                  "Розовый",
                  "Персиковый",
                  "Песочный",
                ][i]
              }
              aria-pressed={color === k}
              onClick={() => setColor(k as FolderColor)}
            >
              {color === k ? "✓" : ""}
            </button>
          ))}
          <Button disabled={!valid} onClick={() => save(false)}>
            {current ? "Сохранить" : "Создать"}
          </Button>
          {current && <Button onClick={() => save(true)}>Удалить папку</Button>}
        </fieldset>
      )}
    </div>
  );
}
