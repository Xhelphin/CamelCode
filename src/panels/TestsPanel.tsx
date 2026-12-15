import { useState } from "react";
import { useStore } from "../app/store";
import { runTests } from "../app/runner";
import { openFile } from "../editor/manager";
import { relative } from "../app/paths";
import { Icon } from "../ui/Icon";
import type { TestCase } from "../ipc/api";
import { linkify } from "./OutputText";

export function TestsPanel() {
  const tests = useStore((s) => s.tests);
  const root = useStore((s) => s.root);
  const [selected, setSelected] = useState<string | null>(null);
  const results = [...tests.results].sort((a, b) => a.file.localeCompare(b.file));
  const passed = results.filter((r) => r.passed).length;
  const failedFiles = results.filter((r) => !r.passed).map((r) => r.file);
  const sel = results.find((r) => r.file === selected) ?? results.find((r) => !r.passed) ?? results[0];
  const pending = tests.files.filter((f) => !results.some((r) => r.file === f));
  return (
    <div className="tests-panel">
      <div className="panel-toolbar">
        <button className="icon-btn" title="Run all tests" disabled={tests.running} onClick={() => runTests([])}><Icon name="play" /></button>
        <button className="icon-btn" title="Rerun failed" disabled={tests.running || !failedFiles.length} onClick={() => runTests(failedFiles)}><Icon name="refresh" /></button>
        <span className={"test-summary" + (results.length && passed === results.length ? " ok" : results.length ? " fail" : "")}>
          {tests.running ? `Running… ${results.length}/${tests.files.length || "?"}` : results.length ? `${passed}/${results.length} files passed` : "No test results yet"}
        </span>
      </div>
      <div className="tests-split">
        <div className="tests-tree">
          {results.map((r) => (
            <div key={r.file}>
              <div className={"test-file" + (sel?.file === r.file ? " selected" : "")} onClick={() => setSelected(r.file)} onDoubleClick={() => openFile(r.file)}>
                <Icon name={r.passed ? "check" : "cross"} className={r.passed ? "ok" : "fail"} />
                <span>{relative(root, r.file)}</span>
                <span className="muted">{r.tests.length} tests · {r.duration_ms}ms</span>
              </div>
            </div>
          ))}
          {pending.map((f) => (
            <div key={f} className="test-file pending"><Icon name="refresh" className="spin" /> <span>{relative(root, f)}</span></div>
          ))}
        </div>
        <div className="tests-detail">
          {sel ? (
            <>
              {sel.tests.map((t) => <TestRow key={t.number + t.name} t={t} file={sel.file} depth={0} />)}
              {sel.planned != null && sel.planned !== sel.tests.length && <div className="warning-text">Planned {sel.planned} tests but ran {sel.tests.length}.</div>}
              {sel.bail_out != null && <div className="warning-text">Bail out! {sel.bail_out}</div>}
              {sel.stderr && <pre className="output stderr">{linkify(sel.stderr, root ?? undefined)}</pre>}
            </>
          ) : (
            <div className="panel-empty">Run tests with the ▶ button. Test files are discovered in t/.</div>
          )}
        </div>
      </div>
    </div>
  );
}

function TestRow({ t, file, depth }: { t: TestCase; file: string; depth: number }) {
  const todo = t.directive?.toUpperCase().startsWith("TODO");
  const skip = t.directive?.toUpperCase().startsWith("SKIP");
  const status = skip ? "skip" : t.ok ? "ok" : todo ? "todo" : "fail";
  const lineMatch = t.diag.join("\n").match(/at (\S+) line (\d+)/);
  return (
    <div className="test-case" style={{ paddingLeft: 8 + depth * 16 }}>
      <div className={"test-line " + status} onClick={() => lineMatch && openFile(file, { line: parseInt(lineMatch[2], 10) })}>
        <Icon name={status === "ok" ? "check" : status === "skip" ? "skip" : "cross"} size={12} />
        <span>{t.number}. {t.name || "(unnamed)"}</span>
        {t.directive && <span className="muted"> # {t.directive}</span>}
      </div>
      {!t.ok && t.diag.length > 0 && <pre className="test-diag">{t.diag.join("\n")}</pre>}
      {t.subtests.map((s) => <TestRow key={s.number + s.name} t={s} file={file} depth={depth + 1} />)}
    </div>
  );
}
