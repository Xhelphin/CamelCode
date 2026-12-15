import { useStore } from "../app/store";
import { gotoLine } from "../editor/manager";
import { Badge } from "../ui/Icon";

const KIND_LABEL: Record<string, string> = { package: "P", sub: "s", method: "m", constant: "c", variable: "v", attribute: "a", block: "B", macro: "M", wrapper: "W", include: "I", process: "I", element: "#" };

export function Structure() {
  const outline = useStore((s) => s.outline);
  const line = useStore((s) => s.cursor.line);
  if (!outline || !outline.symbols.length) return <div className="panel-empty">No structure for this file</div>;
  // highlight the symbol containing the cursor
  let current = -1;
  outline.symbols.forEach((s, i) => {
    if (s.line <= line && s.kind !== "variable") current = i;
  });
  return (
    <div className="structure">
      {outline.summary && <div className="structure-summary">{outline.summary}</div>}
      {outline.parents.length > 0 && <div className="structure-meta">extends {outline.parents.join(", ")}</div>}
      {outline.symbols.map((s, i) => (
        <div key={i} className={"structure-row" + (i === current ? " current" : "") + (s.kind === "package" ? " pkg" : "")} onClick={() => gotoLine(s.line)} style={{ paddingLeft: s.kind === "package" ? 8 : 22 }}>
          <Badge className={"kind k-" + s.kind} text={KIND_LABEL[s.kind] ?? "•"} />
          <span className="sym-name">{s.name}</span>
          {s.detail && <span className="sym-detail">{s.detail}</span>}
          <span className="sym-line">{s.line}</span>
        </div>
      ))}
      {(outline.exports.length > 0 || outline.export_ok.length > 0) && (
        <div className="structure-meta">
          {outline.exports.length > 0 && <div>@EXPORT: {outline.exports.join(" ")}</div>}
          {outline.export_ok.length > 0 && <div>@EXPORT_OK: {outline.export_ok.join(" ")}</div>}
        </div>
      )}
    </div>
  );
}
