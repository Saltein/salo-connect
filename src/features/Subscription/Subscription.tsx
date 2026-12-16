import { isConnectionActive } from "@/entities/client";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { useState, useEffect } from "react";
import { useDispatch } from "react-redux";
import { useBusy, useCommands, session } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";

import s from "./Subscription.module.scss";
export function Subscription({ data }: { data: Snapshot }) {
  const busy = useBusy();
  const blocked = isConnectionActive(data.state.phase) || !!busy;
  const { act } = useCommands();
  const dispatch = useDispatch();
  const [url, setUrl] = useState(data.url),
    [editUrl, setEditUrl] = useState(false),
    [manual, setManual] = useState(""),
    [showManual, setShowManual] = useState(false);
  useEffect(() => setUrl(data.url), [data.url]);
  const formatBytes = (n: number | null | undefined) =>
    Number.isFinite(n) ? `${((n ?? 0) / 1073741824).toFixed(1)} ГБ` : "—";
  const formatDate = (n: number | null | undefined) =>
    n ? new Date(n).toLocaleString("ru-RU") : "—";
  async function refresh() {
    const r = await act(
      "refresh",
      () => window.vpn.refresh(url),
      (r) =>
        `Подписка обновлена: ${r.count} серверов${r.skipped ? `, пропущено ${r.skipped}` : ""}`,
    );
    if (r) {
      setEditUrl(false);
      dispatch(session.actions.clearPings(undefined));
    }
  }
  return (
    <Panel>
      <div className={s["section-title"]}>
        <h2 className={s["subscription-title"]}>
          <span className={s["subscription-icon"]}>
            <Icon name="link" />
          </span>
          Подписка
        </h2>
        <span className={s.muted}>Всего серверов: {data.profiles.length}</span>
      </div>
      <div className={s["input-row"]}>
        <input
          aria-label="Ссылка подписки"
          type={editUrl ? "text" : "password"}
          placeholder="https://… ссылка подписки"
          value={url}
          onFocus={() => setEditUrl(true)}
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => setEditUrl(false)}
        />
        <Button
          variant="secondary"
          disabled={blocked || data.updating || !url.trim()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={refresh}
        >
          <Icon name="refresh" />
          {data.updating ? "Обновление…" : "Обновить подписку"}
        </Button>
      </div>
      <div className={s["sub-meta"]}>
        <span>Последнее обновление: {formatDate(data.lastUpdate)}</span>
        <button
          className={s["inline-link"]}
          onClick={() => setShowManual(!showManual)}
        >
          Ручной импорт {showManual ? "−" : "+"}
        </button>
      </div>
      {showManual && (
        <div className={s.manual}>
          <textarea
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="VLESS / VMess / Base64 / YAML / JSON"
            rows={4}
          />
          <Button
            variant="secondary"
            disabled={blocked || data.updating || !manual.trim()}
            onClick={async () => {
              const r = await act(
                "import",
                () => window.vpn.importText(manual),
                (r) => `Импортировано: ${r.count}`,
              );
              if (r) {
                setManual("");
                setShowManual(false);
                dispatch(session.actions.clearPings(undefined));
              }
            }}
          >
            Импортировать
          </Button>
        </div>
      )}
      {data.info.total || data.info.expire ? (
        <div className={s.quota}>
          <span>
            Трафик:{" "}
            {formatBytes((data.info.download || 0) + (data.info.upload || 0))} /{" "}
            {formatBytes(data.info.total)}
          </span>
          <span>
            Действует до:{" "}
            {data.info.expire ? formatDate(data.info.expire * 1000) : "—"}
          </span>
        </div>
      ) : null}
      {data.warnings.length > 0 && (
        <details>
          <summary>Пропущенные конфигурации ({data.warnings.length})</summary>
          <pre>{data.warnings.join("\n")}</pre>
        </details>
      )}
    </Panel>
  );
}
