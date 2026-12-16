import { Icon } from "@/shared/ui/Icon";
import { Brand } from "@/shared/ui/Brand";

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
        <Brand />
        <nav className={s.navigation} aria-label="Основная навигация">
          {[
            ["home", "globe", "Подключение"],
            ["apps", "apps", "Приложения"],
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
      </div>
    </header>
  );
}
