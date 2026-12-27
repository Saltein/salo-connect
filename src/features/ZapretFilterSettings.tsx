import { useState } from "react";
import { useCommands } from "@/entities/client";
import {
  strategies,
  strategyLabel,
  defaultRustSettings,
  readRustSettings,
  rustBlobs,
  type RustSettings,
  defaultZapretFilters,
  readZapretFilters,
  type ZapretFilters,
} from "@/shared/api/zapret";
import { Button } from "@/shared/ui/Button";
import controls from "@/shared/styles/controls.module.scss";

export function ZapretFilterSettings({
  saved,
  interfaces,
  disabled,
}: {
  saved: ZapretFilters | RustSettings;
  interfaces?: string[];
  disabled: boolean;
}) {
  const { act } = useCommands();
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState("");
  const dirty = Object.entries(draft).some(
    ([k, v]) => v !== saved[k as keyof typeof saved],
  );
  const rust = "ttl" in draft;
  function change<K extends keyof RustSettings>(
    key: K,
    value: RustSettings[K],
  ) {
    setError("");
    setDraft((old) => ({ ...old, [key]: value }));
  }
  async function apply() {
    let save: () => Promise<void>;
    try {
      if (rust) {
        const settings = readRustSettings(draft);
        save = () => window.vpn.setZapretRustSettings(settings);
      } else {
        const filters = readZapretFilters(draft);
        save = () => window.vpn.setZapretFilters(filters);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Проверьте параметры");
      return;
    }
    await act("zapret-filters", save, "Настройки Zapret сохранены");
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
          <option value="loaded">
            {rust && draft.customIps ? "Свой список IP" : "Список IP из релиза"}
          </option>
          <option value="any">Все IP-адреса</option>
        </select>
      </label>
      {rust && draft.ipset === "loaded" && (
        <label>
          Свои IP или подсети
          <textarea
            maxLength={4096}
            rows={2}
            placeholder="Пусто — список из релиза"
            value={draft.customIps}
            onChange={(e) => change("customIps", e.target.value)}
          />
        </label>
      )}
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
      {rust && (
        <>
          <label>
            Нижняя граница TTL
            <select
              value={draft.ttl ?? ""}
              onChange={(e) =>
                change("ttl", e.target.value ? Number(e.target.value) : null)
              }
            >
              <option value="">Из стратегии</option>
              {Array.from({ length: 18 }, (_, i) => (
                <option key={i}>{i + 3}</option>
              ))}
            </select>
          </label>
          {(["fakeDiscord", "fakeGame"] as const).map((field) => (
            <label key={field}>
              {field === "fakeDiscord"
                ? "Фейк-пакет Discord UDP"
                : "Фейк-пакет Game Filter UDP"}
              <select
                value={draft[field]}
                onChange={(e) => change(field, e.target.value)}
              >
                {Object.keys(rustBlobs).map((file) => (
                  <option key={file}>{file}</option>
                ))}
              </select>
            </label>
          ))}
          {interfaces && (
            <>
              <label>
                Сетевой интерфейс
                <select
                  value={draft.interfaceName}
                  onChange={(e) => change("interfaceName", e.target.value)}
                >
                  <option value="any">Все, кроме lo, tun* и salo*</option>
                  {draft.interfaceName !== "any" &&
                    !interfaces.includes(draft.interfaceName) && (
                      <option value={draft.interfaceName}>
                        {draft.interfaceName} (недоступен)
                      </option>
                    )}
                  {interfaces.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
              <label>
                Фаервол
                <select
                  value={draft.backend}
                  onChange={(e) =>
                    change("backend", e.target.value as RustSettings["backend"])
                  }
                >
                  <option>nftables</option>
                  <option>iptables</option>
                </select>
              </label>
            </>
          )}
        </>
      )}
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
            setDraft(rust ? defaultRustSettings : defaultZapretFilters);
            setError("");
          }}
        >
          По умолчанию
        </Button>
      </div>
    </fieldset>
  );
}
