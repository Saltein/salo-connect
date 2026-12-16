import type { InputHTMLAttributes } from "react";
import s from "./Switch.module.scss";
export function Switch(
  props: Omit<InputHTMLAttributes<HTMLInputElement>, "type">,
) {
  return (
    <label className={s.switch}>
      <input {...props} type="checkbox" />
      <span aria-hidden="true" />
    </label>
  );
}
