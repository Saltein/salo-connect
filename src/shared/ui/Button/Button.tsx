import s from "./Button.module.scss";
import type { ButtonHTMLAttributes } from "react";
export function Button({
  variant = "secondary",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger";
}) {
  return <button {...props} className={[s[variant], className].join(" ")} />;
}
