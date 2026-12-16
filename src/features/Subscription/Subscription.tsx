import { isConnectionActive } from "@/entities/client";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { useState } from "react";
import { useDispatch } from "react-redux";
import { useBusy, useCommands, session } from "@/entities/client";
import { Snapshot } from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";

import s from "./Subscription.module.scss";
export function Subscription({
  data,
  showDemoButton,
}: {
  data: Snapshot;
  showDemoButton: boolean;
}) {
  const busy = useBusy();
  const blocked = isConnectionActive(data.state.phase) || !!busy;
  const { act } = useCommands();
  const dispatch = useDispatch();
  const [url, setUrl] = useState(""),
    [editUrl, setEditUrl] = useState(false),
    [manual, setManual] = useState(""),
    [showManual, setShowManual] = useState(false);

  const formatBytes = (n: number | null | undefined) =>
    Number.isFinite(n) ? `${((n ?? 0) / 1073741824).toFixed(1)} ГБ` : "—";
  const formatDate = (n: number | null | undefined) =>
    n ? new Date(n).toLocaleString("ru-RU") : "—";
  async function refresh(address: string) {
    const r = await act(
      "refresh",
      () => window.vpn.refresh(address),
      (r) =>
        `Подписка обновлена: ${r.count} серверов${r.skipped ? `, пропущено ${r.skipped}` : ""}${r.advisory ? " · " + r.advisory : ""}`,
    );
    if (r) {
      if (address === url) setUrl("");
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
          Подписки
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
          onClick={() => refresh(url)}
        >
          <Icon name={data.updating ? "refresh" : "plus"} />
          {data.updating ? "Обновление…" : "Добавить подписку"}
        </Button>
      </div>
      <div className={s["sub-meta"]}>
        <Button
          variant="secondary"
          disabled={blocked || data.updating}
          onClick={() =>
            act(
              "import-awg",
              () => window.vpn.importAwg(),
              (name) =>
                name ? "Добавлен профиль AmneziaWG: " + name : "Выбор отменён",
            )
          }
        >
          Импорт AmneziaWG (.conf)
        </Button>
        {showDemoButton && (
          <Button
            variant="secondary"
            onClick={() =>
              dispatch(session.actions.addDemo("demo:" + crypto.randomUUID()))
            }
          >
            Добавить тестовую подписку
          </Button>
        )}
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
                (r) =>
                  `Импортировано: ${r.count}${r.skipped ? ", пропущено " + r.skipped : ""}${r.advisory ? " · " + r.advisory : ""}`,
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
      {data.subscriptions.map((source, index) => (
        <div key={source.id} className={s.manual}>
          <div className={s["info-block"]}>
            <strong>
              {index + 1}. {new URL(source.url).hostname}
            </strong>
            <span>Обновлено: {formatDate(source.lastUpdate)}</span>
          </div>
          <div className={s["info-block"]}>
            {source.info.total ? (
              <span>
                Трафик:{" "}
                {formatBytes(
                  (source.info.download || 0) + (source.info.upload || 0),
                )}{" "}
                / {formatBytes(source.info.total)}
              </span>
            ) : null}
            {source.info.expire ? (
              <span>Действует до: {formatDate(source.info.expire * 1000)}</span>
            ) : null}
          </div>

          {!!source.warnings.length && (
            <details>
              <summary>Пропущено: {source.warnings.length}</summary>
              <pre>{source.warnings.join("\n")}</pre>
            </details>
          )}
          <div className={s["input-row"]}>
            <Button
              className={s["ir-button"]}
              disabled={
                source.id.startsWith("demo:") || blocked || data.updating
              }
              onClick={() => refresh(source.url)}
            >
              Обновить
            </Button>
            <Button
              className={s["ir-button"]}
              disabled={blocked || data.updating}
              onClick={() =>
                source.id.startsWith("demo:")
                  ? dispatch(session.actions.removeDemo(source.id))
                  : act("remove", () =>
                      window.vpn.removeSubscription(source.id),
                    )
              }
            >
              Удалить подписку
            </Button>
          </div>
          {data.subscriptions?.at(-1)?.id !== source.id ? (
            <div className={s["divider"]}></div>
          ) : (
            <></>
          )}
        </div>
      ))}
    </Panel>
  );
}
