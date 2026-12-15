/** Subsequence fuzzy match with a score favouring word starts and contiguous runs. */
export function fuzzyScore(query: string, text: string): { score: number; positions: number[] } | null {
  if (!query) return { score: 0, positions: [] };
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  // exact substring wins big
  const sub = t.indexOf(q);
  if (sub >= 0) {
    const boundary = sub === 0 || /[\/\\._\-: ]/.test(t[sub - 1]) ? 20 : 0;
    return { score: 100 + boundary - sub * 0.1 - t.length * 0.01, positions: Array.from({ length: q.length }, (_, i) => sub + i) };
  }
  const positions: number[] = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    const idx = t.indexOf(ch, ti);
    if (idx < 0) return null;
    positions.push(idx);
    if (idx === prev + 1) score += 3;
    if (idx === 0 || /[\/\\._\-: ]/.test(t[idx - 1]) || (text[idx] >= "A" && text[idx] <= "Z")) score += 4;
    score -= (idx - ti) * 0.05;
    prev = idx;
    ti = idx + 1;
  }
  return { score: score - t.length * 0.01, positions };
}

export function highlight(text: string, positions: number[]) {
  if (!positions.length) return [text];
  const set = new Set(positions);
  const out: (string | { b: string })[] = [];
  let buf = "";
  let bold = false;
  for (let i = 0; i < text.length; i++) {
    const b = set.has(i);
    if (b !== bold) {
      if (buf) out.push(bold ? { b: buf } : buf);
      buf = "";
      bold = b;
    }
    buf += text[i];
  }
  if (buf) out.push(bold ? { b: buf } : buf);
  return out;
}
