import { useMemo, useState } from "react";
import type { Snapshot } from "@/shared/api/contracts";
import {
  builtin,
  manualTestProfiles,
  presets,
  type RoutingProfile,
  type RoutingRule,
  type RoutingAction,
} from "@/shared/api/routing";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { Icon } from "@/shared/ui/Icon";
import { useCommands, useBusy } from "@/entities/client";
import {
  ActionEditor,
  ConditionEditor,
  actions,
  newCondition,
} from "./Editors";
import { warnings } from "./warnings";
import { ProfileOptions } from "./ProfileOptions";
import s from "./Profiles.module.scss";
const fresh = () => crypto.randomUUID();
export function RoutingProfiles({ data }: { data: Snapshot }) {
  const all = [...presets, ...manualTestProfiles, ...data.routingProfiles];
  const [draft, setDraft] = useState<RoutingProfile>(() =>
    structuredClone(
      all.find((p) => p.id === data.appliedRouting?.id) ?? all[0],
    ),
  );
  const [marked, setMarked] = useState<string[]>([]),
    [query, setQuery] = useState(""),
    [preview, setPreview] = useState("");
  const [bulk, setBulk] = useState<RoutingAction>({ type: "current" });
  const [expanded, expand] = useState<string | null>(null);
  const { act } = useCommands(),
    busy = !!useBusy();
  const saved = all.find((p) => p.id === draft.id);
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const locked = builtin(draft.id);
  const notes = useMemo(() => warnings(draft, data), [draft, data]);
  const visible = draft.rules.filter((r) =>
    (r.name + " " + JSON.stringify(r.condition) + " " + actions[r.action.type])
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  function load(p: RoutingProfile) {
    setDraft(structuredClone(p));
    setMarked([]);
    setQuery("");
    expand(null);
    setPreview("");
  }
  function leave() {
    return !dirty || window.confirm("Отбросить несохранённые изменения?");
  }
  function edit(p: Partial<RoutingProfile>) {
    setDraft({ ...draft, ...p });
    setPreview("");
  }
  function updateRule(id: string, patch: Partial<RoutingRule>) {
    edit({
      rules: draft.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    });
  }
  function move(id: string, dest: number) {
    const rows = [...draft.rules],
      i = rows.findIndex((r) => r.id === id);
    if (i < 0 || dest < 0 || dest >= rows.length) return;
    rows.splice(dest, 0, rows.splice(i, 1)[0]);
    edit({ rules: rows });
  }
  function copy(p: RoutingProfile, name: string) {
    load({
      ...structuredClone(p),
      name,
      id: fresh(),
      modifiedAt: new Date().toISOString(),
    });
  }
  async function save() {
    const p = await act(
      "save-routing",
      () => window.vpn.saveRouting(draft),
      "Профиль сохранён",
    );
    if (p) load(p);
  }
  return (
    <Panel className={s.editor}>
      <fieldset disabled={busy} className={s.operations}>
        <header className={s.line}>
          <Icon name={draft.icon} />
          <h2>Профили маршрутизации</h2>
        </header>
        <div className={s.line}>
          <label>
            Профиль{" "}
            <select
              value={draft.id}
              onChange={(e) => {
                if (leave()) load(all.find((p) => p.id === e.target.value)!);
              }}
            >
              {!saved && (
                <option value={draft.id}>{draft.name} · черновик</option>
              )}
              <ProfileOptions profiles={data.routingProfiles} />
            </select>
          </label>
          <Button
            onClick={() => {
              if (leave()) copy(presets[presets.length - 1], "Новый профиль");
            }}
          >
            Создать
          </Button>
          <Button onClick={() => copy(draft, draft.name + " — копия")}>
            Дублировать
          </Button>
          <Button
            disabled={
              busy || locked || !saved || data.appliedRouting?.id === draft.id
            }
            onClick={async () => {
              if (
                window.confirm("Удалить профиль «" + draft.name + "»?") &&
                (await act("delete-routing", () =>
                  window.vpn.deleteRouting(draft.id),
                )) !== null
              )
                load(presets[0]);
            }}
          >
            Удалить
          </Button>
        </div>
        <div className={s.line}>
          <label className={s.file}>
            Импорт JSON
            <input
              type="file"
              accept=".json,application/json"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f || !leave()) return;
                const p = await act(
                  "import-routing",
                  async () => {
                    if (f.size > 2_000_000) throw Error("Максимум 2 МБ");
                    const raw = JSON.parse(await f.text());
                    return window.vpn.saveRouting({
                      ...raw,
                      id: fresh(),
                      modifiedAt: new Date().toISOString(),
                    });
                  },
                  "Импортирован отдельный профиль",
                );
                if (p) load(p);
              }}
            />
          </label>
          <Button
            onClick={() =>
              act("export-routing", () => window.vpn.exportRouting(draft))
            }
          >
            Экспорт JSON
          </Button>
        </div>
        <p>
          Применён:{" "}
          <strong>{data.appliedRouting?.name ?? "Простой режим"}</strong>
        </p>
        <fieldset disabled={locked || busy} className={s.fields}>
          <label>
            Название
            <input
              value={draft.name}
              maxLength={160}
              onChange={(e) => edit({ name: e.target.value })}
            />
          </label>
          <label>
            Описание
            <input
              value={draft.description}
              onChange={(e) => edit({ description: e.target.value })}
            />
          </label>
          <label>
            Иконка
            <select
              value={draft.icon}
              onChange={(e) => edit({ icon: e.target.value })}
            >
              {["globe", "apps", "shield", "settings", "pulse", "terminal"].map(
                (k, i) => (
                  <option key={k} value={k}>
                    {
                      [
                        "Глобус",
                        "Приложения",
                        "Щит",
                        "Настройки",
                        "Пульс",
                        "Терминал",
                      ][i]
                    }
                  </option>
                ),
              )}
            </select>
          </label>
        </fieldset>
        <h3>Правила</h3>
        <div className={s.line}>
          <input
            aria-label="Поиск по правилам"
            placeholder="Поиск по правилам"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button
            disabled={locked || busy}
            onClick={() => {
              const id = fresh();
              edit({
                rules: [
                  ...draft.rules,
                  {
                    id,
                    name: "Новое правило",
                    enabled: true,
                    condition: newCondition(),
                    action: { type: "current" },
                  },
                ],
              });
              setQuery("");
              expand(id);
            }}
          >
            Добавить правило
          </Button>
        </div>
        {!locked && !!visible.length && (
          <div className={s.line}>
            <label>
              <input
                type="checkbox"
                checked={visible.every((r) => marked.includes(r.id))}
                onChange={(e) =>
                  setMarked(e.target.checked ? visible.map((r) => r.id) : [])
                }
              />{" "}
              Выбрать найденные
            </label>
          </div>
        )}
        {!!marked.length && !locked && (
          <div className={s.bulk}>
            <div className={s.line}>
              <b>Выбрано: {marked.length}</b>
              {[true, false].map((v) => (
                <Button
                  key={String(v)}
                  onClick={() =>
                    edit({
                      rules: draft.rules.map((r) =>
                        marked.includes(r.id) ? { ...r, enabled: v } : r,
                      ),
                    })
                  }
                >
                  {v ? "Включить" : "Выключить"}
                </Button>
              ))}
              <Button
                onClick={() => {
                  edit({
                    rules: draft.rules.filter((r) => !marked.includes(r.id)),
                  });
                  setMarked([]);
                }}
              >
                Удалить выбранные
              </Button>
            </div>
            <ActionEditor value={bulk} onChange={setBulk} data={data} />
            <Button
              onClick={() =>
                edit({
                  rules: draft.rules.map((r) =>
                    marked.includes(r.id) ? { ...r, action: bulk } : r,
                  ),
                })
              }
            >
              Назначить действие выбранным
            </Button>
          </div>
        )}
        {visible.map((r) => {
          const idx = draft.rules.indexOf(r);
          return (
            <article
              key={r.id}
              className={s.row}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!locked && !busy)
                  move(e.dataTransfer.getData("application/x-salo-rule"), idx);
              }}
            >
              <div className={s.line}>
                {!locked && (
                  <>
                    <span
                      className={s.handle}
                      draggable={!busy}
                      onDragStart={(e) =>
                        e.dataTransfer.setData("application/x-salo-rule", r.id)
                      }
                      title="Перетащите для изменения порядка"
                    >
                      ⠿
                    </span>
                    <input
                      aria-label={"Выбрать " + r.name}
                      type="checkbox"
                      checked={marked.includes(r.id)}
                      onChange={(e) =>
                        setMarked(
                          e.target.checked
                            ? [...marked, r.id]
                            : marked.filter((id) => id !== r.id),
                        )
                      }
                    />
                  </>
                )}
                <Button
                  aria-expanded={expanded === r.id}
                  onClick={() => expand(expanded === r.id ? null : r.id)}
                >
                  {idx + 1}. {r.name}
                </Button>
                <span>{actions[r.action.type]}</span>
                <label>
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={r.enabled}
                    onChange={(e) =>
                      updateRule(r.id, { enabled: e.target.checked })
                    }
                  />{" "}
                  Включено
                </label>
                {!locked && (
                  <>
                    <Button
                      aria-label="Выше"
                      disabled={!idx}
                      onClick={() => move(r.id, idx - 1)}
                    >
                      ↑
                    </Button>
                    <Button
                      aria-label="Ниже"
                      disabled={idx === draft.rules.length - 1}
                      onClick={() => move(r.id, idx + 1)}
                    >
                      ↓
                    </Button>
                  </>
                )}
              </div>
              {expanded === r.id && (
                <fieldset disabled={locked} className={s.details}>
                  <label>
                    Название правила
                    <input
                      value={r.name}
                      onChange={(e) =>
                        updateRule(r.id, { name: e.target.value })
                      }
                    />
                  </label>
                  <ConditionEditor
                    data={data}
                    value={r.condition}
                    onChange={(condition) => updateRule(r.id, { condition })}
                  />
                  <ActionEditor
                    data={data}
                    value={r.action}
                    onChange={(action) => updateRule(r.id, { action })}
                  />
                </fieldset>
              )}
            </article>
          );
        })}
        <fieldset disabled={locked} className={s.details}>
          <legend>Остальной трафик</legend>
          <ActionEditor
            data={data}
            value={draft.fallback}
            onChange={(fallback) => edit({ fallback })}
          />
        </fieldset>
        {notes.length > 0 && (
          <ul className={s.notes}>
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
        <div className={s.line}>
          <Button
            disabled={busy}
            onClick={async () =>
              setPreview(
                (await act("preview-routing", () =>
                  window.vpn.previewRouting(draft),
                )) ?? "",
              )
            }
          >
            Предпросмотр конфигурации
          </Button>
          <Button disabled={busy || locked || !dirty} onClick={save}>
            Сохранить
          </Button>
          <Button
            variant="primary"
            disabled={
              busy || dirty || !saved || !data.coreVersion || !data.selectedId
            }
            onClick={() =>
              act(
                "apply-routing",
                () => window.vpn.applyRouting(draft.id),
                "Профиль применён",
              )
            }
          >
            Применить
          </Button>
        </div>
      </fieldset>
      {preview && <pre className={s.preview}>{preview}</pre>}
    </Panel>
  );
}
