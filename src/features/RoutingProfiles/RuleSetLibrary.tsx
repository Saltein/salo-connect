import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { Category, SetFormat } from "@/shared/api/routing";
import type { Snapshot } from "@/shared/api/contracts";
import { useCommands, useBusy } from "@/entities/client";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import s from "./Profiles.module.scss";
const Catalog = createContext<Category[]>([]);
function matches(c: Category, text: string) {
  return (c.id + " " + c.name + " " + c.description)
    .toLowerCase()
    .includes(text.trim().toLowerCase());
}
function Details({ c }: { c: Category }) {
  return (
    <div className={s.details}>
      <strong>{c.name}</strong>
      <span>
        {c.description} · {c.id}
      </span>
      <span>
        {c.source} · {c.format.toUpperCase()} · {c.status}
      </span>
      <span>
        Версия {c.version.slice(0, 12)} ·{" "}
        {c.size === undefined
          ? "Размер неизвестен"
          : c.size.toLocaleString() + " байт"}
      </span>
      {c.published && (
        <span>Выпуск каталога: {new Date(c.published).toLocaleString()}</span>
      )}
      <span>
        Обновление на устройстве:{" "}
        {c.updatedAt ? new Date(c.updatedAt).toLocaleString() : "нет данных"}
      </span>
    </div>
  );
}
export function SetPicker({
  field,
  value,
  onChange,
}: {
  field: string;
  value: string;
  onChange: (s: string) => void;
}) {
  const all = useContext(Catalog),
    [query, search] = useState("");
  const choices = all
    .filter(
      (c) =>
        (field === "ruleSet" ||
          c.id.startsWith(field.toLowerCase() + ":") ||
          /^[a-f0-9]{64}$/.test(c.id)) &&
        matches(c, query),
    )
    .slice(0, 60);
  const selected = all.find((c) => c.id === value);
  return (
    <>
      <input
        aria-label="Поиск сервиса"
        placeholder="Поиск сервиса или категории"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <select
        aria-label="Набор правил"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Выберите категорию</option>
        {value && !choices.some((c) => c.id === value) && (
          <option value={value}>
            {selected?.name ?? "Недоступен"} · {value}
          </option>
        )}
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} · {c.id}
          </option>
        ))}
      </select>
      <input
        aria-label="Идентификатор набора"
        placeholder="geosite:youtube"
        value={value}
        onChange={(e) => onChange(e.target.value.trim())}
      />
      {selected && <Details c={selected} />}
    </>
  );
}
export function RuleSetLibrary({
  data,
  children,
  visible,
}: {
  data: Snapshot;
  children: ReactNode;
  visible: boolean;
}) {
  const [rows, setRows] = useState<Category[]>([]),
    [query, search] = useState(""),
    [id, select] = useState("");
  const [url, setUrl] = useState(""),
    [name, setName] = useState(""),
    [format, setFormat] = useState<SetFormat>("srs"),
    [checksum, setChecksum] = useState("");
  const [cached, onlyCached] = useState(false),
    [error, setError] = useState("");
  const { act } = useCommands(),
    busy = !!useBusy();
  useEffect(() => {
    if (!visible) return;
    let live = true;
    window.vpn.setCatalog().then(
      (r) => {
        if (live) {
          setRows(r);
          setError("");
        }
      },
      () => {
        if (live) setError("Не удалось прочитать каталог");
      },
    );
    return () => {
      live = false;
    };
  }, [visible, data.ruleSets]);
  const installed = new Set(data.ruleSets.map((s) => s.id));
  const filtered = rows.filter(
    (c) => (!cached || installed.has(c.id)) && matches(c, query),
  );
  const selected = filtered.find((c) => c.id === id) ?? filtered[0];
  return (
    <Catalog.Provider value={rows}>
      <Panel className={s.editor}>
        <details>
          <summary>Каталог сервисов и наборов правил</summary>
          <fieldset disabled={busy} className={s.details}>
            <label>
              Поиск{" "}
              <input
                placeholder="YouTube, реклама, geoip:ru…"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={cached}
                onChange={(e) => onlyCached(e.target.checked)}
              />
              Только в кэше
            </label>
            <label>
              Категория ({filtered.length}){" "}
              <select
                value={selected?.id ?? ""}
                onChange={(e) => select(e.target.value)}
              >
                {filtered.slice(0, 200).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.id}
                  </option>
                ))}
              </select>
            </label>
            {filtered.length > 200 && (
              <span>Показаны первые 200. Уточните поиск.</span>
            )}
            {error && <span role="alert">{error}</span>}
            {selected ? (
              <Details c={selected} />
            ) : (
              <p>Подходящие категории отсутствуют.</p>
            )}
            <div className={s.line}>
              <Button
                onClick={async () => {
                  const r = await act("sets-index", () =>
                    window.vpn.refreshCatalog(),
                  );
                  if (r) setRows(r);
                }}
              >
                Обновить каталог
              </Button>
              {selected && !/^[a-f0-9]{64}$/.test(selected.id) && (
                <Button
                  onClick={async () => {
                    await act("sets-update", () =>
                      window.vpn.updateRuleSet(selected.id),
                    );
                    const r = await act("sets-index", () =>
                      window.vpn.setCatalog(),
                    );
                    if (r) setRows(r);
                  }}
                >
                  {installed.has(selected.id)
                    ? "Обновить набор"
                    : "Скачать набор"}
                </Button>
              )}
              {selected &&
                data.ruleSets.find((s) => s.id === selected.id)?.previous && (
                  <Button
                    onClick={() =>
                      act("sets-rollback", () =>
                        window.vpn.rollbackRuleSet(selected.id),
                      )
                    }
                  >
                    Вернуть предыдущую версию
                  </Button>
                )}
              {selected && installed.has(selected.id) && (
                <Button
                  onClick={() =>
                    window.confirm("Убрать набор из библиотеки?") &&
                    act("sets-remove", () =>
                      window.vpn.removeRuleSet(selected.id),
                    )
                  }
                >
                  Убрать из библиотеки
                </Button>
              )}
              <Button
                onClick={() =>
                  act("sets-import", () => window.vpn.importRuleSet())
                }
              >
                Импорт JSON / SRS
              </Button>
            </div>
            <label>
              Фоновая проверка{" "}
              <select
                value={data.ruleSetInterval ?? 24}
                onChange={(e) =>
                  act("sets-interval", () =>
                    window.vpn.setRuleInterval(Number(e.target.value)),
                  )
                }
              >
                {[0, 1, 6, 12, 24, 72, 168].map((h) => (
                  <option value={h} key={h}>
                    {h ? h + " ч" : "Выключена"}
                  </option>
                ))}
              </select>
            </label>
            <details>
              <summary>Пользовательский HTTPS-источник</summary>
              <div className={s.fields}>
                <input
                  aria-label="Название источника"
                  placeholder="Название"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <input
                  aria-label="URL источника"
                  placeholder="https://…"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
                <select
                  aria-label="Формат источника"
                  value={format}
                  onChange={(e) => setFormat(e.target.value as SetFormat)}
                >
                  <option value="srs">SRS</option>
                  <option value="json">JSON</option>
                </select>
                <input
                  aria-label="SHA-256"
                  placeholder="SHA-256 (если опубликован)"
                  value={checksum}
                  onChange={(e) =>
                    setChecksum(e.target.value.trim().toLowerCase())
                  }
                />
                <Button
                  disabled={!name.trim() || !url.trim()}
                  onClick={async () => {
                    const r = await act("sets-add", () =>
                      window.vpn.addRuleSource({
                        name,
                        url,
                        format,
                        checksum: checksum || undefined,
                      }),
                    );
                    if (r) {
                      select(r.id);
                      search(r.name);
                      setUrl("");
                      setName("");
                      setChecksum("");
                    }
                  }}
                >
                  Добавить источник
                </Button>
              </div>
            </details>
          </fieldset>
        </details>
      </Panel>
      {children}
    </Catalog.Provider>
  );
}
