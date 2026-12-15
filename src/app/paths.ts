// Path helpers that work with both "/" and "\" separators.
export const normalize = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
export const basename = (p: string) => normalize(p).split("/").pop() ?? p;
export const dirname = (p: string) => {
  const n = normalize(p);
  const i = n.lastIndexOf("/");
  return i <= 0 ? (n.startsWith("/") ? "/" : n) : n.slice(0, i);
};
export const join = (...parts: string[]) => normalize(parts.filter(Boolean).join("/").replace(/\/+/g, "/").replace(/^([A-Za-z]:)\/?/, "$1/"));
export const isAbsolute = (p: string) => /^([A-Za-z]:[\\/]|\/|\\\\)/.test(p);
export const relative = (root: string | null, p: string) => {
  if (!root) return normalize(p);
  const r = normalize(root) + "/";
  const n = normalize(p);
  return n.startsWith(r) ? n.slice(r.length) : n;
};
export const samePath = (a: string, b: string) => {
  const na = normalize(a);
  const nb = normalize(b);
  return /^[A-Za-z]:/.test(na) ? na.toLowerCase() === nb.toLowerCase() : na === nb;
};
export const extname = (p: string) => {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i + 1).toLowerCase() : "";
};
