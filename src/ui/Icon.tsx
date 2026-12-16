// Small stroke icon set (16px grid) so the app ships without an icon font.
const P: Record<string, string> = {
  folder: "M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1H8L6.5 3.5h-4a1 1 0 0 0-1 1z",
  file: "M3.5 1.5h6l3 3v10h-9z M9.5 1.5v3h3",
  play: "M4.5 2.5v11l9-5.5z",
  bug: "M5.5 5.5h5v6a2.5 2.5 0 0 1-5 0z M6 5.5a2 2 0 0 1 4 0 M2.5 8.5h3 M10.5 8.5h3 M3 5l2.5 1.5 M13 5l-2.5 1.5 M3 12.5l2.5-1.5 M13 12.5l-2.5-1.5",
  stop: "M3.5 3.5h9v9h-9z",
  resume: "M3 2.5v11 M6.5 2.5v11l7.5-5.5z",
  stepOver: "M2.5 9.5a5.5 5.5 0 0 1 10.5-2 M13.5 3.5v4h-4 M7.5 13.5h1",
  stepInto: "M8 1.5v8 M5 6.5l3 3 3-3 M7.5 13.5h1",
  stepOut: "M8 10.5v-9 M5 4.5l3-3 3 3 M7.5 13.5h1",
  pause: "M5 3v10 M11 3v10",
  search: "M7 12.5a5.5 5.5 0 1 1 0-11 5.5 5.5 0 0 1 0 11z M11 11l3.5 3.5",
  settings: "M6.65 3.29 L6.74 1.52 L9.26 1.52 L9.35 3.29 L10.38 3.71 L11.69 2.53 L13.47 4.31 L12.29 5.62 L12.71 6.65 L14.48 6.74 L14.48 9.26 L12.71 9.35 L12.29 10.38 L13.47 11.69 L11.69 13.47 L10.38 12.29 L9.35 12.71 L9.26 14.48 L6.74 14.48 L6.65 12.71 L5.62 12.29 L4.31 13.47 L2.53 11.69 L3.71 10.38 L3.29 9.35 L1.52 9.26 L1.52 6.74 L3.29 6.65 L3.71 5.62 L2.53 4.31 L4.31 2.53 L5.62 3.71z M8 10a2 2 0 1 1 0-4 2 2 0 0 1 0 4z",
  git: "M4.5 2v12 M4.5 6.5a3 3 0 0 0 3 3h2 M11.5 11.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M4.5 4a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z",
  terminal: "M1.5 2.5h13v11h-13z M4 6l2.5 2L4 10 M8 10.5h4",
  problems: "M8 1.5l6.5 12h-13z M8 6v3.5 M8 11.5v.5",
  structure: "M2 2.5h5v3H2z M5 5.5v7h3 M5 9h3 M8 7.5h6v3H8z M8 11.5h6v3H8z",
  close: "M4 4l8 8 M12 4l-8 8",
  chevronRight: "M6 3.5l4.5 4.5L6 12.5",
  chevronDown: "M3.5 6l4.5 4.5L12.5 6",
  refresh: "M13.5 8a5.5 5.5 0 1 1-1.6-3.9 M13.5 2v3.5H10",
  test: "M5.5 1.5h5 M6.5 1.5v4.5L2.5 13a1 1 0 0 0 .9 1.5h9.2a1 1 0 0 0 .9-1.5L9.5 6V1.5 M4.5 10h7",
  server: "M2 2.5h12v4H2z M2 9.5h12v4H2z M4.5 4.5h.5 M4.5 11.5h.5",
  plus: "M8 2.5v11 M2.5 8h11",
  check: "M2.5 8.5l3.5 3.5 7.5-8",
  cross: "M4 4l8 8 M12 4l-8 8",
  skip: "M3 8h10 M10 5l3 3-3 3",
  collapse: "M3 6l5-4 5 4 M3 14l5-4 5 4",
  trash: "M2.5 4h11 M6 4V2.5h4V4 M4 4l.8 10h6.4L12 4",
  camel: "M2 11c0-2 1-3 2-3.5C5 5 6 4 7 4s1.5 1.5 2 2c.5-1.5 1.5-3 3-3s2 1.5 2 3l1-.5M3.5 11v3M12.5 9v5M7 11.5v2.5",
  bookmark: "M4 1.5h8v13l-4-3-4 3z",
  globe: "M8 14.5a6.5 6.5 0 1 1 0-13 6.5 6.5 0 0 1 0 13z M1.5 8h13 M8 1.5c2 2 2 11 0 13 M8 1.5c-2 2-2 11 0 13",
  plug: "M5.5 1.5v4 M10.5 1.5v4 M3.5 5.5h9v3a4.5 4.5 0 0 1-9 0z M8 13v2",
  wrap: "M2 4h12 M2 8h9a2 2 0 0 1 0 4H8 M9.5 10.5L8 12l1.5 1.5 M2 12h3",
  eye: "M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
};

export function Icon({ name, size = 16, className, title }: { name: keyof typeof P | string; size?: number; className?: string; title?: string }) {
  return (
    <svg className={"icon " + (className ?? "")} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden={title ? undefined : true}>
      {title && <title>{title}</title>}
      <path d={P[name] ?? P.file} />
    </svg>
  );
}

/** Coloured badge for file types in the project tree and tabs. */
export function FileIcon({ name, dir, open }: { name: string; dir?: boolean; open?: boolean }) {
  if (dir) return <Icon name="folder" className={"fi-folder" + (open ? " open" : "")} />;
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const map: Record<string, [string, string]> = {
    pl: ["Pl", "perl"], pm: ["Pm", "perl"], cgi: ["CG", "perl"], t: ["T", "test"], psgi: ["Ps", "perl"],
    tt: ["TT", "tt"], tt2: ["TT", "tt"], tmpl: ["TT", "tt"], html: ["<>", "html"], htm: ["<>", "html"],
    js: ["JS", "js"], css: ["#", "css"], json: ["{}", "json"], md: ["M", "md"], yml: ["Y", "yaml"], yaml: ["Y", "yaml"],
    sql: ["SQ", "sql"], sh: ["$", "sh"],
  };
  const m = map[ext];
  if (!m) return <Icon name="file" className="fi-file" />;
  return <Badge className={"file-badge fb-" + m[1]} text={m[0]} size={8.5} />;
}

// Where to draw `text` so that its ink (not its line box) is centred in the badge.
// Fonts put glyphs at different heights inside their line boxes, so CSS centring
// looks off; measuring the actual glyph bounds gives a true centre.
const inkCache = new Map<string, { x: number; y: number }>();
let measureCtx: CanvasRenderingContext2D | null | undefined;
function inkOrigin(text: string, size: number, family: string) {
  const key = `${text}|${size}|${family}`;
  const hit = inkCache.get(key);
  if (hit) return hit;
  if (measureCtx === undefined) measureCtx = document.createElement("canvas").getContext("2d");
  let pos = { x: 8, y: 8 + size * 0.35 };
  if (measureCtx) {
    measureCtx.font = `700 ${size}px ${family}`;
    const m = measureCtx.measureText(text);
    if (m.actualBoundingBoxAscent || m.actualBoundingBoxDescent) {
      pos = {
        x: 8 - (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2,
        y: 8 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2,
      };
    }
  }
  inkCache.set(key, pos);
  return pos;
}

/** A 16px coloured badge with one or two characters, optically centred. */
export function Badge({ text, className, size = 9 }: { text: string; className: string; size?: number }) {
  const family = getComputedStyle(document.documentElement).getPropertyValue("--ui-font").trim() || "sans-serif";
  const { x, y } = inkOrigin(text, size, family);
  return (
    <span className={className}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <text x={x} y={y} fontSize={size} fontWeight={700} fontFamily={family} fill="currentColor">{text}</text>
      </svg>
    </span>
  );
}
