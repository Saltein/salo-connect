import { isIP } from "node:net";
import { domainToASCII } from "node:url";

export function normalizeDestinations(input: unknown): string[] {
  if (!Array.isArray(input) || input.length > 1000)
    throw Error("Допустимо до 1000 адресных правил");
  return [...new Set(input.map(normalize))];
}

function normalize(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 512)
    throw Error("Некорректный адрес");
  const value = raw.trim().toLowerCase();
  const [addr, bits, extra] = value.split("/");
  const family = isIP(addr);
  if (family && !addr.includes("%")) {
    const max = family === 4 ? 32 : 128;
    if (
      extra !== undefined ||
      (bits !== undefined && (!/^\d{1,3}$/.test(bits) || Number(bits) > max))
    )
      throw Error("Проверьте длину префикса подсети");
    const ip =
      family === 4
        ? addr
        : new URL("http://[" + addr + "]").hostname.slice(1, -1);
    return ip + "/" + (bits === undefined ? max : Number(bits));
  }
  const name = value.replace(/\.$/, "");
  if (!/^[\p{L}\p{M}\p{N}.\-]+$/u.test(name) || /^[\d.]+$/.test(name))
    throw Error("Введите домен, IP-адрес или подсеть CIDR");
  const ascii = domainToASCII(name);
  if (
    !ascii ||
    isIP(ascii) ||
    ascii.length > 253 ||
    ascii
      .split(".")
      .some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    throw Error("Некорректное доменное имя");
  return ascii;
}
