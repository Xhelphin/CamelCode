import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import "./styles.css";
import { isTauri } from "./ipc/api";
import { registerBuiltinCommands } from "./app/builtinCommands";
import { loadGlobal, openProject } from "./app/project";
import { initRunnerEvents } from "./app/runner";
import { loadPlugins } from "./plugins/host";
import { getState } from "./app/store";
import { saveAll } from "./editor/manager";

async function boot() {
  if (!isTauri) {
    // Browser preview / UI tests: in-memory backend with a demo CGI project.
    const { installDemoBackend } = await import("./ipc/mock");
    installDemoBackend();
  }
  registerBuiltinCommands();
  createRoot(document.getElementById("root")!).render(<App />);
  await loadGlobal();
  await initRunnerEvents();
  const params = new URLSearchParams(location.search);
  const initial = params.get("project") ?? (getState().recent[0] && params.get("restore") !== "0" ? getState().recent[0] : null);
  if (initial) await openProject(initial).catch(() => {});
  // After the project so a permission prompt never holds up startup.
  void loadPlugins();
  window.addEventListener("blur", () => {
    if (getState().settings["files.autoSave"] === "onFocusChange") saveAll();
  });
}

boot();
