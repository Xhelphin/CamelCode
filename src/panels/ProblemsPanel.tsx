import { useStore } from "../app/store";
import { openFile } from "../editor/manager";
import { relative } from "../app/paths";
import { Icon } from "../ui/Icon";

export function ProblemsPanel() {
  const diagnostics = useStore((s) => s.diagnostics);
  const root = useStore((s) => s.root);
  const files = Object.entries(diagnostics).filter(([, d]) => d.length);
  if (!files.length) return <div className="panel-empty"><Icon name="check" /> No problems found in open files</div>;
  return (
    <div className="problems">
      {files.map(([file, diags]) => (
        <div key={file}>
          <div className="problem-file">{relative(root, file)} <span className="muted">{diags.length}</span></div>
          {[...diags].sort((a, b) => a.line - b.line).map((d, i) => (
            <div key={i} className={"problem-row sev-" + d.severity} onClick={() => openFile(file, { line: d.line, col: d.column || 1 })}>
              <span className="sev-dot" />
              <span className="problem-msg">{d.message}</span>
              <span className="muted">{d.source} · line {d.line}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
