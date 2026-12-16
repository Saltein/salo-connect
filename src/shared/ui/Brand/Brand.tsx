import { Icon } from "@/shared/ui/Icon";

import s from "./Brand.module.scss";
export function Brand() {
  return (
    <div className={s.brand}>
      <span className={s.logo}>
        <Icon name="pulse" size={20} />
      </span>
      <span>
        salo<b>.</b>connect
      </span>
    </div>
  );
}
