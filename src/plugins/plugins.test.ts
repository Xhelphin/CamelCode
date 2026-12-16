import { describe, it, expect } from "vitest";
import { validateManifest } from "./api";
import { globToRegExp } from "./bridge";
import { validateGrammar, tokenizeRegions, compileGrammar, type Grammar } from "../lang/contributed";
import { StringStream } from "@codemirror/language";

const examples = import.meta.glob("../../examples/plugins/*/manifest.json", { eager: true, import: "default" }) as Record<string, any>;
const mason = (await import("../../examples/plugins/mason/mason.grammar.json")).default as Grammar;

describe("plugin manifests", () => {
  it("accepts every example plugin", () => {
    expect(Object.keys(examples).length).toBeGreaterThanOrEqual(3);
    for (const [path, m] of Object.entries(examples)) expect(validateManifest(m), path).toBeNull();
  });

  it("rejects v1 code plugins with a clear message", () => {
    const err = validateManifest({ id: "old", name: "Old", version: "1.0.0", main: "main.js", engines: { camelcode: "^1.0.0" } });
    expect(err).toMatch(/plugin API \^1\.0\.0.*\^2\.0\.0/);
  });

  it("checks permissions, network hosts, panels and ids", () => {
    const base = { id: "x", name: "X", version: "1.0.0" };
    expect(validateManifest({ ...base, id: "Bad Id" })).toMatch(/id/);
    expect(validateManifest({ ...base, permissions: ["root"] })).toMatch(/permissions/);
    expect(validateManifest({ ...base, permissions: ["network"] })).toMatch(/hosts/);
    expect(validateManifest({ ...base, permissions: ["terminal", "exec", "fs"] })).toBeNull();
    expect(validateManifest({ ...base, contributes: { panels: [{ id: "p", title: "P", html: "p.html", location: "top" }] } })).toMatch(/panel/);
    expect(validateManifest({ ...base, folder: "y" })).toMatch(/folder/);
  });
});

describe("globToRegExp", () => {
  it("matches like a shell glob", () => {
    const re = globToRegExp("lib/**/*.{pm,pl}");
    expect(re.test("lib/Foo.pm")).toBe(true);
    expect(re.test("lib/A/B/Foo.pl")).toBe(true);
    expect(re.test("t/Foo.pm")).toBe(false);
    expect(re.test("lib/Foo.pmx")).toBe(false);
    expect(globToRegExp("*.t").test("a/b.t")).toBe(false);
    expect(globToRegExp("**/*.t").test("a/b.t")).toBe(true);
  });
});

describe("contributed grammars", () => {
  it("validates the Mason grammar", () => {
    expect(validateGrammar(mason, "html")).toEqual([]);
  });

  it("reports bad regexes, unknown tokens and states", () => {
    const errs = validateGrammar({ states: { start: [{ regex: "(", token: "keyword" }, { regex: "a", token: "sparkle" }, { regex: "b", next: "nowhere" }, { regex: "x*" }] } });
    expect(errs.join("\n")).toMatch(/bad regex/);
    expect(errs.join("\n")).toMatch(/unknown token "sparkle"/);
    expect(errs.join("\n")).toMatch(/no state named "nowhere"/);
    expect(errs.join("\n")).toMatch(/matches empty text/);
    expect(validateGrammar({ states: { start: [] }, regions: [{ start: "<%", end: "%>" }] }, "text").join()).toMatch(/base "html"/);
  });

  it("compiles a text grammar into a stream parser", () => {
    const p = compileGrammar({ states: { start: [{ regex: "\\bmy\\b", token: "keyword" }, { regex: "\\$\\w+", token: "variable" }] } });
    const state = p.startState!(2);
    const s = new StringStream("my $x", 4, 2);
    const styles: (string | null)[] = [];
    while (!s.eol()) {
      styles.push(p.token(s, state));
      s.start = s.pos;
    }
    expect(styles.filter(Boolean)).toEqual(["keyword", "variable"]);
    expect(p.tokenTable?.keyword).toBeDefined();
  });

  it("tokenises Mason regions over HTML", () => {
    const src = [
      "<%args>",
      "$name => 'World'",
      "</%args>",
      "<h1>Hello <% $name %></h1>",
      "% for my $i (1..3) {",
      "<& /item.mi, n => $i &>",
      "% }",
      "%# a comment",
      "<p>100% plain</p>",
    ].join("\n");
    const { regions, tokens } = tokenizeRegions(src, mason);
    const text = (t: { from: number; to: number }) => src.slice(t.from, t.to);
    const by = (tok: string) => tokens.filter((t) => t.token === tok).map(text);
    expect(regions.map(text)).toEqual([
      "<%args>\n$name => 'World'\n</%args>",
      "<% $name %>",
      "% for my $i (1..3) {",
      "<& /item.mi, n => $i &>",
      "% }",
      "%# a comment",
    ]);
    expect(by("templateKeyword")).toEqual(["<%args>", "</%args>"]);
    expect(by("templateDelimiter")).toEqual(["<%", "%>", "%", "<&", "&>", "%"]);
    expect(by("keyword")).toEqual(expect.arrayContaining(["my", "for"]));
    expect(by("variable")).toEqual(expect.arrayContaining(["$name", "$i"]));
    expect(by("string")).toEqual(["'World'"]);
    // "100% plain" is not at the start of a line, so it stays HTML.
    expect(tokens.some((t) => t.from > src.indexOf("<p>"))).toBe(false);
  });

  it("never stalls on zero-length region ends", () => {
    const g: Grammar = { states: { start: [{ regex: "\\w+", token: "keyword" }] }, regions: [{ start: "<x>", end: "" }, { start: "^%", end: "$" }] };
    const { regions } = tokenizeRegions("<x><x>\n%\n%a\n", g);
    expect(regions.length).toBe(4);
  });
});

describe("terminal API", () => {
  it("needs the terminal permission", async () => {
    const { makeHandler } = await import("./bridge");
    const running = (permissions: any[]) => ({ manifest: { id: "p", name: "P", version: "1", permissions }, dispose: [], commands: new Map(), panelHandlers: new Map(), postToPanel: () => {}, revealPanel: () => {}, log: () => {} });
    const h = makeHandler(running([]) as any);
    expect(h.methods).toContain("terminal.create");
    expect(() => h.handle("terminal.create", [{}])).toThrow(/"terminal" permission/);
    expect(() => h.handle("terminal.onDidClose", [() => {}])).toThrow(/"terminal" permission/);
    // With the permission, the browser build (no PTY) refuses cleanly.
    expect(() => makeHandler(running(["terminal"]) as any).handle("terminal.create", [{}])).toThrow(/desktop app/);
  });
});
