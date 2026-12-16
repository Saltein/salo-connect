import { isConnectionActive } from "@/entities/client";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { useBusy, useCommands } from "@/entities/client";
import { useState } from "react";
import type {
  Snapshot,
  CoreChoice,
  CoreKind,
  XrayStatus,
} from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";

import s from "./EngineSettings.module.scss";
const engines = [
  {
    kind: "sing-box",
    title: "sing-box",
    description:
      "Универсальные подписки, наборы SRS и AmneziaWG через sing-box-lx.",
  },
  {
    kind: "xray",
    title: "Xray",
    description:
      "Нативные конфигурации Xray, XHTTP и категории GeoSite/GeoIP из DAT.",
  },
] as const;
const choices: { value: CoreChoice; label: string }[] = [
  { value: "auto", label: "Автоматически" },
  ...engines.map(({ kind, title }) => ({ value: kind, label: title })),
];
export function EngineSettings({ data }: { data: Snapshot }) {
  const busy = useBusy();
  const blocked =
    isConnectionActive(data.state.phase) ||
    !!data.state.trafficBlocked ||
    !!busy;
  const { act } = useCommands();

  const [status, setStatus] = useState<XrayStatus>();
  const [sessionTime, setSessionTime] = useState<number>();
  const showStatus = status && sessionTime === data.state.startedAt;
  const choice = data.coreChoice ?? "auto";
  const connected = data.state.phase === "connected";
  const choiceLocked =
    !!busy ||
    data.updating ||
    (blocked && !connected) ||
    (connected && !data.state.guardedReconnect);
  const filesLocked = blocked || data.updating;
  const binaryPaths: Record<CoreKind, string | undefined> = {
    "sing-box": data.corePath,
    xray: data.xrayPath,
  };
  return (
    <Panel>
      <header className={s.heading}>
        <h2>VPN-ядро</h2>
      </header>
      <fieldset className={s.chooser} disabled={choiceLocked}>
        <legend>Режим подключения</legend>
        <div className={s.options}>
          {choices.map(({ value, label }) => (
            <label key={value} className={s.option}>
              <input
                type="radio"
                name="vpn-engine"
                value={value}
                checked={choice === value}
                onChange={() =>
                  void act("core-choice", () =>
                    window.vpn.settings({ coreChoice: value }),
                  )
                }
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <p className={s.muted} role="status">
        {data.state.trafficBlocked
          ? "Отключите VPN, чтобы снять блокировку и изменить настройки ядра."
          : busy === "core-choice"
            ? "Проверяем совместимость ядра…"
            : connected
              ? `Подключено через ${data.state.engine === "xray" ? "Xray" : "sing-box"}. ${data.state.guardedReconnect ? "Отключите VPN, чтобы установить или заменить файл ядра." : "Отключите VPN, чтобы сменить или установить ядро."}`
              : choice === "auto"
                ? "Клиент выберет ядро по серверу и правилам маршрутизации."
                : `Подключения будут использовать ${choice === "xray" ? "Xray" : "sing-box"}.`}
      </p>
      <div className={s.engines}>
        {engines.map(({ kind, title, description }) => {
          const version = data.engineVersions?.[kind];
          const problem = data.engineProblems?.[kind];
          const installKey = "install-" + kind;
          const file = binaryPaths[kind];
          return (
            <section
              className={s.engine}
              key={kind}
              aria-labelledby={"engine-" + kind}
            >
              <div className={s.engineHeader}>
                <h3 id={"engine-" + kind}>{title}</h3>
                <span
                  className={`${s.status} ${problem ? s.problem : version ? s.ready : ""}`}
                >
                  {problem
                    ? "Требует внимания"
                    : version
                      ? "Готово"
                      : file
                        ? "Файл выбран"
                        : "Не установлено"}
                </span>
              </div>
              <p className={s.muted}>{description}</p>
              {version && <p className={s.version}>{version}</p>}
              {problem && <p className={s.problem}>{problem}</p>}
              <div className={s.actions}>
                <Button
                  variant="primary"
                  disabled={filesLocked}
                  onClick={() =>
                    act(
                      installKey,
                      () =>
                        window.vpn.installCore(
                          kind === "xray" ? "xray" : undefined,
                        ),
                      (v) => `Готово к подключению · ${v}`,
                    )
                  }
                >
                  {busy === installKey ? "Установка…" : "Установить " + title}
                </Button>
                <Button
                  disabled={filesLocked}
                  onClick={() =>
                    act("choose-" + kind, () => window.vpn.chooseCore(kind))
                  }
                >
                  <Icon name="folder" /> Выбрать файл
                </Button>
              </div>
              {busy === installKey && (
                <p className={s.muted} role="status">
                  Скачиваем и проверяем архив.{" "}
                  {data.platform === "linux"
                    ? "Подтвердите системный запрос, когда он появится."
                    : ""}
                </p>
              )}
              <details className={s.details}>
                <summary>Файлы и параметры</summary>
                {file && <code>{file}</code>}
                {kind === "sing-box" && (
                  <Button
                    disabled={filesLocked}
                    onClick={() =>
                      act(
                        "install-awg",
                        () => window.vpn.installCore("awg"),
                        (v) => `Установлен ${v}`,
                      )
                    }
                  >
                    {busy === "install-awg"
                      ? "Установка…"
                      : "Установить sing-box-lx для AmneziaWG"}
                  </Button>
                )}
                <Button
                  onClick={() =>
                    act("release-" + kind, () => window.vpn.openReleases(kind))
                  }
                >
                  <Icon name="link" /> Официальный релиз
                </Button>
                {kind === "xray" && data.platform === "win32" && (
                  <small>
                    При ручной установке оставьте wintun.dll рядом с xray.exe.
                    Имена и пути в правилах процессов чувствительны к регистру.
                  </small>
                )}
              </details>
            </section>
          );
        })}
      </div>
      {data.state.engine === "xray" && data.state.phase === "connected" && (
        <section className={s.engine}>
          <h3>Сессия Xray</h3>
          <Button
            disabled={!!busy}
            onClick={() =>
              act("xray-status", async () => {
                setStatus(await window.vpn.xrayStatus());
                setSessionTime(data.state.startedAt);
              })
            }
          >
            Обновить статистику Xray
          </Button>
          {showStatus && (
            <>
              <p>
                Отправлено {status.upload === null ? "—" : status.upload + " Б"}{" "}
                · Получено{" "}
                {status.download === null ? "—" : status.download + " Б"}
              </p>
              <details>
                <summary>Действующие правила и выходы</summary>
                <p>{status.rules.join(", ")}</p>
                <p>{status.outbounds.join(", ")}</p>
              </details>
              {status.pools.map((pool) => (
                <label key={pool.tag}>
                  {pool.tag}{" "}
                  <select
                    value={pool.override ?? ""}
                    disabled={!!busy}
                    onChange={(e) => {
                      const target = e.target.value || null;
                      void act("xray-balance", async () => {
                        await window.vpn.xrayBalance(pool.tag, target);
                        setStatus(await window.vpn.xrayStatus());
                      });
                    }}
                  >
                    <option value="">
                      {pool.tag.startsWith("manual-")
                        ? "Первый выход"
                        : "По стратегии"}
                    </option>
                    {pool.members.map((tag) => (
                      <option key={tag}>{tag}</option>
                    ))}
                  </select>
                </label>
              ))}
            </>
          )}
        </section>
      )}
    </Panel>
  );
}
