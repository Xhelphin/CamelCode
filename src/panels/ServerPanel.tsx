import { useStore } from "../app/store";
import { toggleCgiServer } from "../app/runner";
import { Icon } from "../ui/Icon";
import { openUrl } from "@tauri-apps/plugin-opener";
import { linkify } from "./OutputText";

export function ServerPanel() {
  const server = useStore((s) => s.server);
  const settings = useStore((s) => s.settings);
  return (
    <div className="server-panel">
      <div className="panel-toolbar">
        <button className={"btn " + (server.url ? "danger" : "primary")} onClick={() => toggleCgiServer()}>
          <Icon name={server.url ? "stop" : "server"} /> {server.url ? "Stop server" : "Start CGI server"}
        </button>
        {server.url ? (
          <>
            <a className="link" onClick={() => openUrl(server.url!)}>{server.url}</a>
            <span className="muted">.cgi/.pl files are executed with your configured Perl; other files are served statically.</span>
          </>
        ) : (
          <span className="muted">Serves {settings["cgi.docroot"] || "the project root"} on port {settings["cgi.serverPort"]} (change in Settings → Templates & CGI)</span>
        )}
      </div>
      <div className="server-log">
        {server.log.map((l, i) => (
          <div key={i} className={"log-line" + (l.status >= 500 ? " err" : l.status >= 400 ? " warn" : "")}>
            <span className="method">{l.method}</span> <span>{l.url}</span> <span className="status">{l.status}</span> <span className="muted">{l.ms}ms</span>
            {l.stderr && <pre className="output stderr">{linkify(l.stderr)}</pre>}
          </div>
        ))}
      </div>
    </div>
  );
}
