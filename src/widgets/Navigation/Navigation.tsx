import { Icon } from "@/shared/ui/Icon";
import logo from "../../../electron/logo.png";

import { WindowControls } from "./WindowControls";

import s from "./Navigation.module.scss";
export function Navigation({
  tab,
  setTab,
}: {
  tab: string;
  setTab: (tab: string) => void;
}) {
  return (
    <header className={s.topbar}>
      <div className={s["topbar-inner"]}>
        <img className={s.logo} src={logo} alt="salo.connect" />
        <nav className={s.navigation} aria-label="Основная навигация">
          {[
            ["home", "globe", "Подключение"],
            ["apps", "apps", "Приложения"],
            ["monitor", "pulse", "Монитор сети"],
            ["settings", "settings", "Настройки"],
            ["logs", "terminal", "Журнал"],
          ].map(([key, icon, label]) => (
            <button
              key={key}
              className={s.nav}
              aria-current={tab === key ? "page" : undefined}
              onClick={() => setTab(key)}
            >
              <Icon name={icon} />
              {label}
            </button>
          ))}
        </nav>
        <WindowControls />
      </div>
    </header>
  );
}
