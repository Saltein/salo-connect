const icons: Record<string, string> = {
  shield: "M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z",
  globe:
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM2 12h20M12 2c5 5 5 15 0 20M12 2c-5 5-5 15 0 20",
  apps: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  settings:
    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2",
  refresh:
    "M20 7v5h-5M4 17v-5h5M5 8a8 8 0 0 1 14-2l1 6M4 12l1 6a8 8 0 0 0 14-2",
  pulse: "M2 12h5l3-7 4 14 3-7h5",
  power: "M12 2v10M6 5a9 9 0 1 0 12 0",
  plus: "M12 5v14M5 12h14",
  folder: "M3 6h7l2 2h9v12H3z",
  check: "m5 12 4 4L19 6",
  terminal: "m4 6 6 6-6 6M13 18h7",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 5 5",
  close: "m6 6 12 12M18 6 6 18",
  link: "M10 14 14 10M8 16l-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M14 8l2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0",
};
import s from "./Icon.module.scss";
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      className={s.icon}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name] || icons.shield} />
    </svg>
  );
}
