import path from "node:path";
import type { AppRule } from "../src/shared/api/contracts";
export { normalizeDestinations } from "./destinations.cjs";
export function appRule(a: AppRule) {
  if (
    !a ||
    !["path", "name"].includes(a.kind) ||
    typeof a.value !== "string" ||
    a.value.length > 1024 ||
    !a.value.trim() ||
    /[\u0000-\u001f]/.test(a.value)
  )
    throw Error("Некорректное приложение");
  const value = a.value.trim();
  if (a.kind === "path" && !path.isAbsolute(value))
    throw Error("Требуется абсолютный путь");
  if (a.kind === "name" && /[\\/]/.test(value))
    throw Error("Введите только имя процесса");
  return { kind: a.kind, value };
}
