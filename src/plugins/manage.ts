// Install / create / package / remove plugins: shared by Settings → Plugins and the Tools commands.
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { api, isTauri } from "../ipc/api";
import { getState, notify, setState } from "../app/store";
import { askConfirm, askInput } from "../app/modal";
import { join } from "../app/paths";
import { openFile } from "../editor/manager";
import { restartPlugin, uninstallPlugin } from "./host";
import { pickOne } from "./bridge";

export function managePlugins() {
  setState({ dialog: { kind: "settings", data: { section: "Plugins" } } });
}

/** Install from a .zip or a folder. With no source, asks which kind and shows a picker. */
export async function installPlugin(source?: string) {
  if (!source) {
    if (!isTauri) return notify("info", "Installing plugins needs the desktop app.");
    const kind = await askConfirm("Install plugin", "Install a plugin from a .zip archive or from a folder that contains manifest.json?", [
      { label: "Cancel", value: "cancel" },
      { label: "Folder…", value: "folder" },
      { label: "Zip file…", value: "zip", primary: true },
    ]);
    if (kind !== "zip" && kind !== "folder") return;
    const picked = await openDialog(
      kind === "zip" ? { title: "Install plugin", filters: [{ name: "Plugin archive", extensions: ["zip"] }] } : { title: "Install plugin from folder", directory: true },
    );
    if (typeof picked !== "string") return;
    source = picked;
  }
  try {
    const r = await api.pluginInstall(source);
    await restartPlugin(r.id);
    notify("success", r.replaced_version ? `Updated ${r.name} ${r.replaced_version} → ${r.version}` : `Installed ${r.name} ${r.version}`);
  } catch (e) {
    notify("error", `Could not install the plugin: ${e}`);
  }
}

export async function newPlugin() {
  const name = await askInput("New plugin", "My Plugin", { message: "Name of the plugin. A starter manifest, main.js and panel are created in your plugins folder." });
  if (!name?.trim()) return;
  const suggested = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "my-plugin";
  const id = await askInput("Plugin id", suggested, { message: "Lower-case letters, digits, dots and dashes. Also the folder name." });
  if (!id?.trim()) return;
  try {
    const dir = await api.pluginScaffold(id.trim(), name.trim());
    await restartPlugin(id.trim());
    await openFile(join(dir, "main.js"));
    notify("success", `Created ${name.trim()} in ${dir}`);
  } catch (e) {
    notify("error", `Could not create the plugin: ${e}`);
  }
}

export async function packagePlugin(id?: string) {
  const plugins = getState().plugins;
  if (!plugins.length) return notify("info", "No plugins installed.");
  if (!id) {
    id = ((await pickOne(plugins.map((p) => ({ label: p.manifest.name, detail: `${p.manifest.id} ${p.manifest.version}`, value: p.manifest.id })), "Package plugin")) as string | null) ?? undefined;
    if (!id) return;
  }
  const m = plugins.find((p) => p.manifest.id === id)?.manifest;
  if (!m) return;
  const dest = isTauri ? await saveDialog({ title: "Save plugin archive", defaultPath: `${m.id}-${m.version}.zip`, filters: [{ name: "Plugin archive", extensions: ["zip"] }] }) : null;
  if (!dest) return;
  try {
    await api.pluginPackage(m.id, dest);
    notify("success", `Saved ${m.name} to ${dest}`);
  } catch (e) {
    notify("error", `Could not package the plugin: ${e}`);
  }
}

export async function removePlugin(id: string) {
  const m = getState().plugins.find((p) => p.manifest.id === id)?.manifest;
  const answer = await askConfirm("Uninstall plugin", `Remove "${m?.name ?? id}" and delete its folder?`, [
    { label: "Cancel", value: "cancel" },
    { label: "Uninstall", value: "yes", primary: true },
  ]);
  if (answer !== "yes") return;
  try {
    await uninstallPlugin(id);
    notify("success", `Uninstalled ${m?.name ?? id}`);
  } catch (e) {
    notify("error", `Could not uninstall: ${e}`);
  }
}
