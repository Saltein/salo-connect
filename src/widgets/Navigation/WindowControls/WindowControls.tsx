import { useEffect, useState } from "react";
import { Icon } from "@/shared/ui/Icon";
import s from "./WindowControls.module.scss";

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let current = true;
    const unsubscribe = window.vpn.onWindowMaximized((value) => {
      current = false;
      setMaximized(value);
    });
    void window.vpn.isWindowMaximized().then(
      (value) => {
        if (current) setMaximized(value);
      },
      (error: unknown) => console.error(error),
    );
    return () => {
      current = false;
      unsubscribe();
    };
  }, []);

  const controls = [
    { label: "Свернуть окно", icon: "minimize", run: window.vpn.minimizeWindow },
    {
      label: maximized ? "Восстановить размер окна" : "Развернуть окно",
      icon: maximized ? "restore" : "maximize",
      run: window.vpn.toggleMaximizeWindow,
    },
    { label: "Закрыть окно", icon: "close", run: window.vpn.closeWindow },
  ];

  return (
    <div className={s.controls} role="group" aria-label="Управление окном">
      {controls.map(({ label, icon, run }) => (
        <button
          key={icon === "restore" ? "maximize" : icon}
          type="button"
          className={icon === "close" ? s.close : undefined}
          aria-label={label}
          title={label}
          onClick={() => void run().catch((error: unknown) => console.error(error))}
        >
          <Icon name={icon} size={16} />
        </button>
      ))}
    </div>
  );
}
