import { useEffect, useState } from "react";
import { useStore, notify, getState } from "../app/store";
import { api } from "../ipc/api";
import { refreshGit } from "../app/project";
import { openDiff, openFile, refreshGitLines } from "../editor/manager";
import { relative } from "../app/paths";
import { Icon, FileIcon } from "../ui/Icon";

const label = (code: string) => (code.includes("?") ? "untracked" : code.includes("A") ? "added" : code.includes("D") ? "deleted" : code.includes("R") ? "renamed" : "modified");

export function CommitPanel() {
  const git = useStore((s) => s.git);
  const root = useStore((s) => s.root);
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [log, setLog] = useState<{ hash: string; author: string; date: string; subject: string }[]>([]);

  useEffect(() => {
    refreshGit();
    if (root) api.gitLog(root, 15).then(setLog).catch(() => setLog([]));
  }, [root]);

  if (!root) return null;
  if (!git) return <div className="panel-empty">Not a git repository (or git is not installed).</div>;

  const toggleStage = async (path: string, staged: boolean) => {
    await api.gitStage(root, [path], !staged).catch((e) => notify("error", String(e)));
    refreshGit();
  };
  const commit = async () => {
    if (!message.trim()) return notify("warning", "Enter a commit message");
    try {
      if (!git.files.some((f) => f.staged)) await api.gitStage(root, git.files.map((f) => f.path), true);
      await api.gitCommit(root, message, amend);
      setMessage("");
      setAmend(false);
      notify("success", "Committed");
      await refreshGit();
      api.gitLog(root, 15).then(setLog);
      for (const t of getState().tabs) refreshGitLines(t.path);
    } catch (e) {
      notify("error", String(e));
    }
  };

  return (
    <div className="commit-panel">
      <div className="panel-toolbar">
        <span className="branch"><Icon name="git" /> {git.branch || "(no branch)"}{git.ahead ? ` ↑${git.ahead}` : ""}{git.behind ? ` ↓${git.behind}` : ""}</span>
        <button className="icon-btn" title="Refresh" onClick={() => refreshGit()}><Icon name="refresh" /></button>
      </div>
      <div className="changes">
        {git.files.length === 0 && <div className="panel-empty">No changes</div>}
        {git.files.map((f) => (
          <div key={f.path} className={"change-row git-" + label(f.code)} title={f.code}>
            <input type="checkbox" checked={f.staged} onChange={() => toggleStage(f.path, f.staged)} title={f.staged ? "Unstage" : "Stage"} />
            <FileIcon name={f.path} />
            <span className="change-name" onClick={() => (f.code.includes("?") ? openFile(f.path) : openDiff(f.path))}>{relative(root, f.path)}</span>
            <span className="change-kind">{label(f.code)}</span>
          </div>
        ))}
      </div>
      <div className="commit-box">
        <textarea placeholder="Commit message" value={message} onChange={(e) => setMessage(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) commit(); }} />
        <div className="row">
          <label><input type="checkbox" checked={amend} onChange={(e) => setAmend(e.target.checked)} /> Amend</label>
          <button className="primary" onClick={commit}>Commit{git.files.some((f) => f.staged) ? "" : " All"}</button>
        </div>
      </div>
      {log.length > 0 && (
        <div className="git-log">
          <div className="section-title">History</div>
          {log.map((l) => (
            <div key={l.hash} className="log-row" title={`${l.hash} by ${l.author}`}>
              <span className="hash">{l.hash}</span> <span className="subject">{l.subject}</span> <span className="muted">{l.date}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
