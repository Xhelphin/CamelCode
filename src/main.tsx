import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import "./styles.css";
import { api, isTauri } from "./ipc/api";
import { registerBuiltinCommands } from "./app/builtinCommands";
import { loadGlobal, openProject, openPaths } from "./app/project";
import { initRunnerEvents } from "./app/runner";
import { loadPlugins } from "./plugins/host";
import { getState } from "./app/store";
import { saveAll } from "./editor/manager";
import { checkForUpdates } from "./app/updates";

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
  // `camelcode script.pl` / `camelcode ~/project`: open what was asked for instead of the last project.
  const launch = await api.launchPaths().catch(() => []);
  if (launch.length) await openPaths(launch).catch(() => {});
  else {
    const initial = params.get("project") ?? (getState().recent[0] && params.get("restore") !== "0" ? getState().recent[0] : null);
    if (initial) await openProject(initial).catch(() => {});
  }
  // After the project so a permission prompt never holds up startup.
  void loadPlugins();
  // Release builds only: a dev build's version would always look out of date.
  if (isTauri && import.meta.env.PROD && getState().settings["updates.checkOnStartup"]) setTimeout(() => void checkForUpdates(false), 3000);
  window.addEventListener("blur", () => {
    if (getState().settings["files.autoSave"] === "onFocusChange") saveAll();
  });
}

boot();
