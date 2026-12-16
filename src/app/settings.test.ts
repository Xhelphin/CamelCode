import { describe, it, expect } from "vitest";
import { mergeSettings } from "./settings";

describe("mergeSettings", () => {
  it("lets projects override ordinary settings", () => {
    expect(mergeSettings({ "editor.tabSize": 2 }, { "editor.tabSize": 8 })["editor.tabSize"]).toBe(8);
  });

  it("never lets a project turn off TLS verification", () => {
    expect(mergeSettings({}, { "network.insecureTls": true })["network.insecureTls"]).toBe(false);
    expect(mergeSettings({ "network.insecureTls": true }, { "network.insecureTls": false })["network.insecureTls"]).toBe(true);
  });
});
