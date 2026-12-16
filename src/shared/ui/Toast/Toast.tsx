import { useState } from "react";
import { Icon } from "@/shared/ui/Icon";
import s from "./Toast.module.scss";

interface Props {
  text: string;
  error?: boolean;
  onDismiss?: () => void;
}

export function Toast({ text, error, onDismiss }: Props) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <div
      className={error ? s.error : s.toast}
      role={error ? "alert" : "status"}
    >
      <span>{text}</span>
      <button
        type="button"
        aria-label="Закрыть уведомление"
        onClick={onDismiss ?? (() => setDismissed(true))}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
