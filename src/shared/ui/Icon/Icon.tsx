const icons: Record<string, string> = {
  shield: "M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z",
  globe:
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM2 12h20M12 2c5 5 5 15 0 20M12 2c-5 5-5 15 0 20",
  apps: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  settings:
    "M10 2h4l.6 3 1.4.6 1.7-2.1 2.8 2.8L18.4 8l.6 1.4 3 .6v4l-3 .6-.6 1.4 2.1 1.7-2.8 2.8-1.7-2.1-1.4.6-.6 3h-4l-.6-3-1.4-.6-1.7 2.1-2.8-2.8L5.6 16 5 14.6 2 14v-4l3-.6.6-1.4-2.1-1.7 2.8-2.8L8 5.6 9.4 5Z M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
  refresh:
    "M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4M4 12a8 8 0 0 0 2.34 5.66M4 20v-4h4",
  pulse: "M2 12h5l3-7 4 14 3-7h5",
  power: "M12 2v10M6 5a9 9 0 1 0 12 0",
  plus: "M12 5v14M5 12h14",
  folder: "M3 6h7l2 2h9v12H3z",
  check: "m5 12 4 4L19 6",
  terminal: "m4 6 6 6-6 6M13 18h7",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 5 5",
  close: "m6 6 12 12M18 6 6 18",
  minimize: "M5 12h14",
  maximize: "M5 5h14v14H5z",
  restore: "M9 5h10v10M5 9h10v10H5z",
  link: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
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
