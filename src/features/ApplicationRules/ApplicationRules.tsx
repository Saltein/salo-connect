import { canEditSimpleRouting } from "@/entities/client";
import { Panel } from "@/shared/ui/Panel";
import { Button } from "@/shared/ui/Button";
import { useState } from "react";
import { useBusy, useCommands } from "@/entities/client";
import { Snapshot, AppRule } from "@/shared/api/contracts";
import { Icon } from "@/shared/ui/Icon";

import s from "./ApplicationRules.module.scss";
export function ApplicationRules({ data }: { data: Snapshot }) {
  const busy = useBusy();
  const blocked = !canEditSimpleRouting(data) || !!busy;
  const { patch, act } = useCommands();
  const [processes, setProcesses] = useState<string[] | null>(null),
    [processFilter, setProcessFilter] = useState(""),
    [processName, setProcessName] = useState("");
  function mergeApps(a: AppRule[]) {
    const m = new Map(
      [...data.apps, ...a].map((x) => [
        `${x.kind}:${data.platform === "win32" ? x.value.toLowerCase() : x.value}`,
        x,
      ]),
    );
    return patch({ apps: [...m.values()] });
  }
  return (
    <Panel>
      <div className={s["section-title"]}>
        <h2>Список приложений</h2>
        <span className={s.muted}>Правил: {data.apps.length}</span>
        <div className={s["button-row"]}>
          <Button
            variant="secondary"
            disabled={blocked}
            onClick={async () => {
              const a = await act("pick", () => window.vpn.pickApps());
              if (a?.length) mergeApps(a);
            }}
          >
            <Icon name="folder" />
            Выбрать {data.platform === "win32" ? ".exe" : "файл"}
          </Button>
          <Button
            variant="secondary"
            disabled={blocked}
            onClick={async () => {
              const a = await act("processes", () => window.vpn.processes());
              if (a) setProcesses(a);
            }}
          >
            <Icon name="apps" />
            Запущенные процессы
          </Button>
        </div>
      </div>
      <form
        className={s["input-row"]}
        onSubmit={(e) => {
          e.preventDefault();
          if (processName.trim()) {
            mergeApps([{ kind: "name", value: processName.trim() }]);
            setProcessName("");
          }
        }}
      >
        <input
          aria-label="Имя процесса"
          placeholder={
            data.platform === "win32"
              ? "Имя процесса, например chrome.exe"
              : "Имя процесса, например firefox"
          }
          value={processName}
          onChange={(e) => setProcessName(e.target.value)}
        />
        <Button variant="secondary" disabled={blocked || !processName.trim()}>
          <Icon name="plus" />
          Добавить
        </Button>
      </form>
      {processes && (
        <div className={s["process-box"]}>
          <div className={s["section-title"]}>
            <b>Запущенные процессы</b>
            <button
              className={s["icon-btn"]}
              onClick={() => setProcesses(null)}
            >
              <Icon name="close" />
            </button>
          </div>
          <input
            placeholder="Фильтр процессов"
            value={processFilter}
            onChange={(e) => setProcessFilter(e.target.value)}
          />
          <div className={s["process-list"]}>
            {processes
              .filter((p) =>
                p.toLowerCase().includes(processFilter.toLowerCase()),
              )
              .map((p) => (
                <button
                  className={s.process}
                  key={p}
                  disabled={blocked}
                  onClick={() => mergeApps([{ kind: "path", value: p }])}
                >
                  <span>{p}</span>
                  <Icon name="plus" size={16} />
                </button>
              ))}
          </div>
        </div>
      )}
      {data.apps.length ? (
        data.apps.map((a, i) => (
          <div className={s["app-row"]} key={`${a.kind}:${a.value}`}>
            <div className={s["server-icon"]}>
              <Icon name="apps" />
            </div>
            <div>
              <b>{a.value.split(/[\\/]/).pop()}</b>
              <small>
                {a.kind === "path" ? a.value : "Правило по имени процесса"}
              </small>
            </div>
            <button
              className={s["icon-btn"]}
              title="Удалить правило"
              disabled={blocked}
              onClick={() =>
                patch({ apps: data.apps.filter((_, j) => i !== j) })
              }
            >
              <Icon name="close" />
            </button>
          </div>
        ))
      ) : (
        <div className={s.empty + " " + s.compact}>
          Добавьте приложения из файлов или списка процессов.
        </div>
      )}
    </Panel>
  );
}
