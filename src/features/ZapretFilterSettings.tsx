import { useState } from "react";
import { useCommands } from "@/entities/client";
import {
  strategies,
  strategyLabel,
  defaultZapretFilters,
  readZapretFilters,
  type ZapretFilters,
} from "@/shared/api/zapret";
import { Button } from "@/shared/ui/Button";
import controls from "@/shared/styles/controls.module.scss";

export function ZapretFilterSettings({
  saved,
  disabled,
}: {
  saved: ZapretFilters;
  disabled: boolean;
}) {
  const { act } = useCommands();
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState("");
  const dirty = (Object.keys(draft) as (keyof ZapretFilters)[]).some(
    (k) => draft[k] !== saved[k],
  );
  function change<K extends keyof ZapretFilters>(
    key: K,
    value: ZapretFilters[K],
  ) {
    setError("");
    setDraft((old) => ({ ...old, [key]: value }));
  }
  async function apply() {
    let candidate: ZapretFilters;
    try {
      candidate = readZapretFilters(draft);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Проверьте параметры");
      return;
    }
    await act(
      "zapret-filters",
      async () => {
        await window.vpn.setZapretFilters(candidate);
        setDraft(candidate);
      },
      "Настройки Zapret сохранены",
    );
  }
  return (
    <fieldset disabled={disabled}>
      <label>
        Стратегия
        <select
          value={draft.strategy}
          onChange={(e) =>
            change("strategy", e.target.value as ZapretFilters["strategy"])
          }
        >
          {strategies.map((id) => (
            <option key={id} value={id}>
              {strategyLabel(id)}
            </option>
          ))}
        </select>
      </label>
      <label>
        IPSet Filter
        <select
          value={draft.ipset}
          onChange={(e) =>
            change("ipset", e.target.value as ZapretFilters["ipset"])
          }
        >
          <option value="none">Выключен</option>
          <option value="loaded">Список IP из релиза Flowseal</option>
          <option value="any">Все IP-адреса</option>
        </select>
      </label>
      <label>
        Game Filter
        <select
          value={draft.game}
          onChange={(e) => {
            const game = e.target.value as ZapretFilters["game"];
            setDraft((old) => ({
              ...old,
              game,
              ipset:
                game !== "off" && old.ipset === "none" ? "loaded" : old.ipset,
            }));
            setError("");
          }}
        >
          <option value="off">Выключен</option>
          <option value="both">TCP и UDP</option>
          <option value="tcp">Только TCP</option>
          <option value="udp">Только UDP</option>
        </select>
      </label>
      {draft.ipset === "any" && (
        <small>
          Фильтр охватит все внешние IP на выбранных портах, включая адрес
          VPN-сервера.
        </small>
      )}
      {draft.game !== "off" && (
        <small>
          {draft.ipset === "none"
            ? "Для работы Game Filter выберите список IP или все адреса."
            : "Game Filter действует на адреса IPSet. Укажите порты или диапазоны через запятую."}
        </small>
      )}
      {(["tcp", "udp"] as const)
        .filter((proto) => draft.game === proto || draft.game === "both")
        .map((proto) => (
          <label key={proto}>
            Порты {proto.toUpperCase()}
            <input
              maxLength={200}
              value={draft[proto === "tcp" ? "tcpPorts" : "udpPorts"]}
              onChange={(e) =>
                change(
                  proto === "tcp" ? "tcpPorts" : "udpPorts",
                  e.target.value,
                )
              }
            />
          </label>
        ))}
      <label>
        YouTube WS
        <select
          value={draft.youtubeWS}
          onChange={(e) =>
            change("youtubeWS", e.target.value as ZapretFilters["youtubeWS"])
          }
        >
          <option value="disabled">Выключен</option>
          {["ws-disorder", "ws-disorder2", "ws-fake"].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </label>
      <small>
        Маршрут игр задаётся в VPN-профиле. Game Filter обрабатывает их прямые
        соединения. YouTube WS применяется в режимах с YouTube.
      </small>
      {error && <small role="alert">{error}</small>}
      <div className={controls["button-row"]}>
        <Button variant="primary" disabled={!dirty} onClick={apply}>
          Применить настройки
        </Button>
        <Button
          onClick={() => {
            setDraft(defaultZapretFilters);
            setError("");
          }}
        >
          По умолчанию
        </Button>
      </div>
    </fieldset>
  );
}
