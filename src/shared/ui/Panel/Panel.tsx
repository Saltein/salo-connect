import s from "./Panel.module.scss";
import type { ComponentPropsWithoutRef } from "react";
export function Panel({
  className = "",
  ...props
}: ComponentPropsWithoutRef<"section">) {
  return <section {...props} className={[s.panel, className].join(" ")} />;
}
