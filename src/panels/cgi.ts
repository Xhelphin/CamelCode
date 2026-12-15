/** Split CGI output into status, headers and body (mirrors run.rs::split_cgi_output). */
export function splitCgi(raw: string): { status: number; headers: [string, string][]; body: string; isCgi: boolean } {
  const crlf = raw.indexOf("\r\n\r\n");
  const lf = raw.indexOf("\n\n");
  let end = -1;
  let sep = 0;
  if (lf >= 0 && (crlf < 0 || lf < crlf)) [end, sep] = [lf, 2];
  else if (crlf >= 0) [end, sep] = [crlf, 4];
  if (end < 0) return { status: 200, headers: [], body: raw, isCgi: false };
  const headers: [string, string][] = [];
  let status = 200;
  for (const line of raw.slice(0, end).split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0 || /\s/.test(line.slice(0, i))) return { status: 200, headers: [], body: raw, isCgi: false };
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    if (/^status$/i.test(k)) status = parseInt(v, 10) || 200;
    else {
      if (/^location$/i.test(k) && status === 200) status = 302;
      headers.push([k, v]);
    }
  }
  return { status, headers, body: raw.slice(end + sep), isCgi: true };
}
