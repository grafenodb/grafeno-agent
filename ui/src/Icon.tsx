/** Line icons drawn for this interface: 20×20, the text's color, hidden from screen readers. */
const PATHS = {
  sidebar: "M3 4h14v12H3z M8 4v12",
  panel: "M3 4h14v12H3z M12 4v12",
  plus: "M10 4v12 M4 10h12",
  search: "M8.5 3.5a5 5 0 1 0 0 10a5 5 0 1 0 0-10z M12.2 12.2 16.5 16.5",
  runs: "M4 5h12 M4 10h12 M4 15h8 M15 13l2 2-2 2",
  providers: "M4 6h12v8H4z M7 17h6 M10 14v3",
  memory: "M10 3a7 7 0 1 0 0 14a7 7 0 1 0 0-14z M10 3v14 M3 10h14",
  chat: "M4 4h12v9H9l-4 3v-3H4z",
  computer: "M3 5h14v8H3z M1 16h18",
  folder: "M2.5 5.5h5l2 2h8v8h-15z",
  branch: "M6 4v12 M6 8c0 3 8 2 8 5 M6 4a1.5 1.5 0 1 0 0 .1 M14 13a1.5 1.5 0 1 0 0 .1",
  changes: "M4 3h12v14H4z M10 6v5 M7.5 8.5h5 M7.5 14h5",
  chevron: "M8 5l5 5-5 5",
  down: "M5 8l5 5 5-5",
  send: "M10 16V5 M5 10l5-5 5 5",
  stop: "M6 6h8v8H6z",
  clock: "M10 3a7 7 0 1 0 0 14a7 7 0 1 0 0-14z M10 6v4l3 2",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon(props: { name: IconName; className?: string }) {
  return (
    <svg
      className={`icon${props.className ? ` ${props.className}` : ""}`}
      viewBox="0 0 20 20"
      width="18"
      height="18"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={PATHS[props.name]}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
