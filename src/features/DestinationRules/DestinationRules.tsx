import { useState } from "react";
import { canEditSimpleRouting, useBusy, useCommands } from "@/entities/client";
import type { Snapshot } from "@/shared/api/contracts";
import { Button } from "@/shared/ui/Button";
import { Panel } from "@/shared/ui/Panel";
import { Icon } from "@/shared/ui/Icon";
import s from "./DestinationRules.module.scss";

export function DestinationRules({ data }: { data: Snapshot }) {
  const [value, setValue] = useState("");
  const busy = useBusy();
  const blocked = !canEditSimpleRouting(data) || !!busy;
  const { patch } = useCommands();
  return (
    <Panel>
      <h2>Домены и IP-адреса</h2>
      <p className={s.hint}>
        Домен включает его поддомены. В режимах «Только выбранные» и «Кроме
        выбранных» достаточно совпадения адреса или приложения.
      </p>
      <form
        className={s.input}
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            !blocked &&
            value.trim() &&
            (await patch({ destinations: [...data.destinations, value] })) !==
              null
          )
            setValue("");
        }}
      >
        <input
          aria-label="Домен, IP-адрес или подсеть"
          placeholder="example.org, 203.0.113.10 или 10.0.0.0/8"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={blocked}
        />
        <Button disabled={blocked || !value.trim()}>Добавить</Button>
      </form>
      {data.destinations.map((address) => (
        <div key={address} className={s.row}>
          <span>{address}</span>
          <button
            className={s.remove}
            aria-label={"Удалить " + address}
            disabled={blocked}
            onClick={() =>
              patch({
                destinations: data.destinations.filter((v) => v !== address),
              })
            }
          >
            <Icon name="close" />
          </button>
        </div>
      ))}
    </Panel>
  );
}
