import { describe, it, expect } from "vitest";
import { themeVariables, fromVSCodeTheme, loadThemeFile, BUILTIN_THEMES, cssVar, synVar } from "./themes";

describe("themes", () => {
  it("maps UI and syntax keys to CSS variables with fallbacks", () => {
    const vars = themeVariables({ id: "x", name: "X", type: "dark", ui: { "editor.background": "#000" }, syntax: { keyword: { color: "#f00", fontStyle: "italic" } } });
    expect(vars[cssVar("editor.background")]).toBe("#000");
    expect(vars[cssVar("toolbar.background")]).toBe(BUILTIN_THEMES[0].ui["toolbar.background"]); // completed from base
    expect(vars[synVar("keyword", "color")]).toBe("#f00");
    expect(vars[synVar("controlKeyword", "color")]).toBe("#f00"); // fallback chain
    expect(vars[synVar("controlKeyword", "style")]).toBe("italic");
    expect(vars[synVar("string", "color")]).toBe("inherit");
  });

  it("imports VS Code themes", () => {
    const th = fromVSCodeTheme({
      name: "My Light",
      type: "light",
      colors: { "editor.background": "#fafafa", "sideBar.background": "#eee" },
      tokenColors: [
        { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: "#999", fontStyle: "italic" } },
        { scope: "keyword.control", settings: { foreground: "#00f" } },
        { scope: "string.quoted.double", settings: { foreground: "#080" } },
      ],
    });
    expect(th.type).toBe("light");
    expect(th.ui["editor.background"]).toBe("#fafafa");
    expect(th.ui["sidebar.background"]).toBe("#eee");
    expect(th.syntax.comment).toEqual({ color: "#999", fontStyle: "italic", fontWeight: undefined });
    expect((th.syntax.controlKeyword as any).color).toBe("#00f");
    expect((th.syntax.string as any).color).toBe("#080");
    expect(loadThemeFile({ name: "Z", tokenColors: [] })!.id).toBe("vscode-z");
  });
});
