export function scrub(x: unknown) {
  return String(x)
    .replace(
      /(?:https?|vless|vmess|trojan|ss|hy2|hysteria2|tuic|anytls):\/\/[^\s]+/gi,
      "[URL]",
    )
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      "[UUID]",
    )
    .slice(0, 1200);
}
