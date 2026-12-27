import { useEffect, useMemo, useRef, useState } from "react";
import type { Snapshot } from "@/shared/api/contracts";
import {
  builtin,
  availablePresets,
  blankProfile,
  conditionLabels,
  type RoutingCondition,
  presets,
  type RoutingProfile,
  type RoutingRule,
  type RoutingAction,
} from "@/shared/api/routing";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { Switch } from "@/shared/ui/Switch";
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
function describe(condition: RoutingCondition): string {
  if ("field" in condition)
    return [conditionLabels[condition.field], condition.value]
      .filter(Boolean)
      .join(" · ");
  if (condition.operator === "not")
    return "НЕ (" + describe(condition.children[0]) + ")";
  return condition.children
    .map((child) =>
      "operator" in child ? "(" + describe(child) + ")" : describe(child),
    )
    .join(condition.operator === "and" ? " И " : " ИЛИ ");
}
const fresh = () => crypto.randomUUID();
export function RoutingProfiles({ data }: { data: Snapshot }) {
  const all = useMemo(
    () => [...availablePresets(data.appliedRouting), ...data.routingProfiles],
    [data.appliedRouting, data.routingProfiles],
  );
  const [draft, setDraft] = useState<RoutingProfile>(() =>
    structuredClone(
      all.find((p) => p.id === data.appliedRouting?.id) ?? all[0],
    ),
  );
  const [marked, setMarked] = useState<string[]>([]),
    [query, setQuery] = useState(""),
    [preview, setPreview] = useState("");
  const [selecting, setSelecting] = useState(false);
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
    setSelecting(false);
    setQuery("");
    expand(null);
    setPreview("");
  }
  // This editor stays mounted while the home picker applies another profile.
  const activeId = data.appliedRouting?.id;
  const previousActive = useRef(activeId);
  useEffect(() => {
    if (previousActive.current === activeId) return;
    previousActive.current = activeId;
    if ((!dirty || locked) && (activeId || !saved))
      load(all.find((profile) => profile.id === activeId) ?? presets[0]);
  }, [activeId, dirty, locked, saved, all]);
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
          <small className={s.active}>
            Применён ·{" "}
            <strong>{data.appliedRouting?.name ?? "Простой режим"}</strong>
          </small>
        </header>
        <div className={s.line}>
          <select
            className={s.picker}
            aria-label="Профиль"
            value={draft.id}
            onChange={(e) => {
              if (leave()) load(all.find((p) => p.id === e.target.value)!);
            }}
          >
            {!saved && (
              <option value={draft.id}>{draft.name} · черновик</option>
            )}
            <ProfileOptions
              profiles={data.routingProfiles}
              applied={data.appliedRouting}
            />
          </select>
          <Button
            onClick={() => {
              if (leave()) copy(blankProfile, blankProfile.name);
            }}
          >
            Создать
          </Button>
          <Button onClick={() => copy(draft, draft.name + " — копия")}>
            Создать копию
          </Button>
          {!locked && (
            <Button disabled={!dirty} onClick={save}>
              Сохранить
            </Button>
          )}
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
        {locked ? (
          <p className={s.description}>{draft.description}</p>
        ) : (
          <div className={s.line}>
            <label className={s.name}>
              Название
              <input
                value={draft.name}
                maxLength={160}
                onChange={(e) => edit({ name: e.target.value })}
              />
            </label>
            {dirty && <small>Есть несохранённые изменения</small>}
          </div>
        )}
        <details key={draft.id} className={s.more}>
          <summary>
            {locked
              ? "Импорт, экспорт и предпросмотр"
              : "Свойства профиля, файлы и предпросмотр"}
          </summary>
          {!locked && (
            <div className={s.fields}>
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
                  {[
                    "globe",
                    "apps",
                    "shield",
                    "settings",
                    "pulse",
                    "terminal",
                  ].map((k, i) => (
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
                  ))}
                </select>
              </label>
            </div>
          )}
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
            {!locked && saved && (
              <Button
                disabled={data.appliedRouting?.id === draft.id}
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
            )}
          </div>
          {preview && <pre className={s.preview}>{preview}</pre>}
        </details>
        {(!locked || !!draft.rules.length) && (
          <div className={s.line}>
            <h3>Правила · {draft.rules.length}</h3>
            {(draft.rules.length > 4 || !!query) && (
              <input
                aria-label="Поиск по правилам"
                placeholder="Поиск по правилам"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            )}
            {!locked && (
              <>
                {(draft.rules.length > 1 || selecting) && (
                  <Button
                    aria-pressed={selecting}
                    onClick={() => {
                      setSelecting(!selecting);
                      setMarked([]);
                    }}
                  >
                    {selecting ? "Отменить выбор" : "Выбрать"}
                  </Button>
                )}
                <Button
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
                  <Icon name="plus" size={15} /> Добавить правило
                </Button>
              </>
            )}
          </div>
        )}
        {query && !visible.length && <small>Правил по запросу нет</small>}
        {selecting && !!visible.length && (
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
                )}
                {selecting && (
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
                )}
                <button
                  type="button"
                  className={s.ruleName}
                  aria-expanded={expanded === r.id}
                  onClick={() => expand(expanded === r.id ? null : r.id)}
                >
                  {idx + 1}. {r.name}
                </button>
                <span className={s.action}>{actions[r.action.type]}</span>
                {locked ? (
                  !r.enabled && <small>Выключено</small>
                ) : (
                  <Switch
                    aria-label={"Включить правило " + r.name}
                    checked={r.enabled}
                    onChange={(e) =>
                      updateRule(r.id, { enabled: e.target.checked })
                    }
                  />
                )}
              </div>
              {expanded === r.id &&
                (locked ? (
                  <p className={s.description}>{describe(r.condition)}</p>
                ) : (
                  <fieldset className={s.details}>
                    <div className={s.line}>
                      <label>
                        Название правила
                        <input
                          value={r.name}
                          onChange={(e) =>
                            updateRule(r.id, { name: e.target.value })
                          }
                        />
                      </label>
                      {draft.rules.length > 1 && (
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
                      <Button
                        variant="danger"
                        onClick={() => {
                          edit({
                            rules: draft.rules.filter(
                              (item) => item.id !== r.id,
                            ),
                          });
                          setMarked(marked.filter((id) => id !== r.id));
                          expand(null);
                        }}
                      >
                        Удалить правило
                      </Button>
                    </div>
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
                ))}
            </article>
          );
        })}
        <div className={s.fallback}>
          <strong>Остальной трафик</strong>
          {locked ? (
            <span className={s.action}>{actions[draft.fallback.type]}</span>
          ) : (
            <ActionEditor
              data={data}
              value={draft.fallback}
              onChange={(fallback) => edit({ fallback })}
            />
          )}
        </div>
        {notes.length > 0 && (
          <details
            className={s.more}
            key={"warnings-" + draft.id}
            open={!locked}
          >
            <summary>Замечания к профилю · {notes.length}</summary>
            <ul className={s.notes}>
              {notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </details>
        )}
      </fieldset>
    </Panel>
  );
}
