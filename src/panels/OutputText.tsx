import type { JSX } from "react";
// Renders process output with clickable "at FILE line N" references and basic ANSI stripping.
import { openFile } from "../editor/manager";
import { getState } from "../app/store";
import { join, isAbsolute } from "../app/paths";

const LINK = /(?:at|in|file) ((?:[A-Za-z]:)?[^\s:"'(),]+\.(?:pl|pm|cgi|t|psgi|tt|tt2|html|tmpl)) line (\d+)|((?:[A-Za-z]:)?[\w./\\-]+\.(?:pl|pm|cgi|t|psgi|tt|tt2|tmpl|html|js|css)):(\d+)/g;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

export function linkify(text: string, cwd?: string) {
  const parts: (string | JSX.Element)[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  const clean = text.replace(ANSI, "");
  LINK.lastIndex = 0;
  while ((m = LINK.exec(clean))) {
    const file = m[1] ?? m[3];
    const line = parseInt(m[2] ?? m[4], 10);
    const start = m.index + (m[1] ? m[0].indexOf(file) : 0);
    const end = m[1] ? m.index + m[0].length : m.index + m[0].length;
    parts.push(clean.slice(last, start));
    const base = cwd ?? getState().root ?? "";
    const abs = isAbsolute(file) ? file : join(base, file);
    parts.push(
      <a key={m.index} className="file-link" onClick={() => openFile(abs, { line })}>
        {clean.slice(start, end)}
      </a>,
    );
    last = end;
  }
  parts.push(clean.slice(last));
  return parts;
}
