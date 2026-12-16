// Update checks: ask on startup (or from Help → Check for Updates…), then download, verify,
// install and restart in the backend (src-tauri/src/updater.rs).
import { api, isTauri, listen } from "../ipc/api";
import { askConfirm } from "./modal";
import { getState, notify, updateNotification, dismiss } from "./store";
import { saveAll } from "../editor/manager";

let busy = false;

const mb = (n: number) => (n / 1048576).toFixed(1) + " MB";

/** `manual`: also report "up to date" and errors (the startup check stays quiet). */
export async function checkForUpdates(manual: boolean) {
  if (busy) return;
  if (!isTauri) {
    if (manual) notify("info", "Updates are only available in the desktop app.");
    return;
  }
  busy = true;
  try {
    const u = await api.updateCheck();
    if (!u) {
      if (manual) notify("success", "CamelCode is up to date.");
      return;
    }
    const notes = u.notes?.trim() ? `\n\n${u.notes.trim()}` : "";
    const answer = await askConfirm(
      "Update available",
      `CamelCode ${u.version} is available (you have ${u.current_version}). CamelCode will download and install it, then restart.${notes}`,
      [
        { label: "Later", value: "later" },
        { label: "Update and Restart", value: "update", primary: true },
      ],
    );
    if (answer !== "update") return;
    if (!(await saveBeforeRestart())) return;
    await install(u.version);
  } catch (e) {
    // Offline, or a proxy in the way: not worth interrupting startup for.
    if (manual) notify("error", `Could not check for updates: ${e}`);
    else console.warn("update check failed:", e);
  } finally {
    busy = false;
  }
}

async function saveBeforeRestart(): Promise<boolean> {
  const dirty = getState().tabs.filter((t) => t.dirty).length;
  if (!dirty) return true;
  const answer = await askConfirm(
    "Unsaved changes",
    `${dirty} file${dirty === 1 ? " has" : "s have"} unsaved changes. Save before CamelCode restarts?`,
    [
      { label: "Cancel", value: "cancel" },
      { label: "Save All and Update", value: "save", primary: true },
    ],
  );
  if (answer !== "save") return false;
  await saveAll();
  return !getState().tabs.some((t) => t.dirty);
}

async function install(version: string) {
  const id = notify("info", `Downloading CamelCode ${version}…`, undefined, 0);
  const unlisten = await listen<{ downloaded: number; total: number | null }>("update-progress", (p) => {
    const pct = p.total ? ` ${Math.floor((p.downloaded / p.total) * 100)}% (${mb(p.downloaded)} of ${mb(p.total)})` : ` ${mb(p.downloaded)}`;
    updateNotification(id, { message: `Downloading CamelCode ${version}…${pct}` });
  });
  try {
    // Resolves only if the restart didn't happen; normally the app is replaced first.
    await api.updateInstall();
  } catch (e) {
    dismiss(id);
    notify("error", `The update could not be installed: ${e}`, [{ label: "Releases page", run: () => void openReleases() }], 0);
  } finally {
    unlisten();
  }
}

async function openReleases() {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl("https://github.com/xhelphin/camelcode/releases/latest");
}
