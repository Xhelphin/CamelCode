import { describe, expect, it } from "vitest";
import { highlightTree, classHighlighter } from "@lezer/highlight";
import { perlLanguage } from "./perl";
import { ttLanguage, looksLikeTT } from "./tt/index";
import { detectLanguage } from "./index";

/** Return [text, class] pairs for highlighted ranges. */
function tokens(lang: { parser: { parse(s: string): any } }, src: string): [string, string][] {
  const tree = lang.parser.parse(src);
  const out: [string, string][] = [];
  highlightTree(tree, classHighlighter, (from, to, cls) => out.push([src.slice(from, to), cls]));
  return out;
}
const cls = (toks: [string, string][], text: string) => toks.filter(([t]) => t === text).map(([, c]) => c);
const has = (toks: [string, string][], text: string, c: string) => toks.some(([t, k]) => t === text && k.includes(c));
const covers = (toks: [string, string][], text: string, c: string) => toks.some(([t, k]) => t.includes(text) && k.includes(c));

describe("perl tokenizer", () => {
  it("highlights basic constructs", () => {
    const t = tokens(perlLanguage, "use strict;\nmy $x = 42; # hi\nsub foo { return $x }\nprint foo();\n");
    expect(has(t, "use", "keyword")).toBe(true);
    expect(has(t, "strict", "keyword")).toBe(true);
    expect(has(t, "my", "keyword")).toBe(true);
    expect(has(t, "$x", "variableName")).toBe(true);
    expect(has(t, "42", "number")).toBe(true);
    expect(has(t, "# hi", "comment")).toBe(true);
    expect(cls(t, "foo")[0]).toContain("definition");
    expect(has(t, "print", "variableName")).toBe(true);
  });

  it("handles heredocs", () => {
    const src = 'my $h = <<"EOT";\nHello $name\nif ($x) { }\nEOT\nmy $y = 1;\n';
    const t = tokens(perlLanguage, src);
    expect(covers(t, "if ($x) { }", "string")).toBe(true);
    expect(has(t, "my", "keyword")).toBe(true);
    expect(cls(t, "my").length).toBe(2);
    const t2 = tokens(perlLanguage, "print <<~EOT;\n    body\n    EOT\nmy $z;\n");
    expect(cls(t2, "my")[0]).toContain("keyword");
  });

  it("handles POD and __END__", () => {
    const t = tokens(perlLanguage, "my $a;\n\n=head1 NAME\n\nsub notcode\n\n=cut\n\nsub real {}\n__END__\nsub after\n");
    expect(covers(t, "sub notcode", "comment")).toBe(true);
    expect(cls(t, "real")[0]).toContain("definition");
    expect(covers(t, "sub after", "comment")).toBe(true);
  });

  it("distinguishes regex from division", () => {
    const t = tokens(perlLanguage, "my $r = $a / $b / 2;\nif ($s =~ /a\\/b/i) {}\nmy @p = split /,/, $s;\n");
    expect(covers(t, "/a\\/b/i", "string")).toBe(true); // regexp maps to tok-string2? (classHighlighter: regexp -> tok-string2)
    expect(t.some(([x, c]) => x === "/" && c.includes("operator"))).toBe(true);
    expect(covers(t, "/,/", "string")).toBe(true);
  });

  it("handles quote-like operators with arbitrary delimiters", () => {
    const t = tokens(perlLanguage, "my @w = qw(a b c);\n$s =~ s{foo}{bar}g;\nmy $q = q{it's {nested}};\nmy %h = (s => 1, y => 2);\n$x =~ tr/a-z/A-Z/;\n");
    expect(covers(t, "a b c", "string")).toBe(true);
    expect(covers(t, "bar", "string")).toBe(true);
    expect(covers(t, "nested", "string")).toBe(true);
    expect(has(t, "s", "propertyName")).toBe(true);
    expect(has(t, "y", "propertyName")).toBe(true);
    expect(covers(t, "A-Z", "string")).toBe(true);
  });

  it("highlights interpolated variables in strings", () => {
    const t = tokens(perlLanguage, 'print "Hello $name, you have @items\\n";\nprint \'no $interp\';\n');
    expect(has(t, "$name", "variableName")).toBe(true);
    expect(has(t, "@items", "variableName")).toBe(true);
    expect(covers(t, "no $interp", "string")).toBe(true);
  });

  it("recognises packages, methods and hash keys", () => {
    const t = tokens(perlLanguage, "package My::App;\nmy $o = My::App->new(name => 'x');\n$o->{key} = $h{other};\n$o->run;\n");
    expect(has(t, "My::App", "namespace")).toBe(true);
    expect(has(t, "new", "propertyName")).toBe(true);
    expect(has(t, "name", "propertyName")).toBe(true);
    expect(has(t, "key", "propertyName")).toBe(true);
    expect(has(t, "other", "propertyName")).toBe(true);
    expect(has(t, "run", "propertyName")).toBe(true);
  });
});

describe("template toolkit", () => {
  it("parses directives and overlays HTML with JS and CSS", () => {
    const src = `<html><head><style>body { color: red; }</style></head>
<body class="[% cls %]">
[%# a comment %]
[% IF user.logged_in -%]
  <p>Hello [% user.name | html %]!</p>
[% ELSE %]
  [% INCLUDE "login.tt" %]
[% END %]
<script>var x = 1; // js</script>
</body></html>`;
    const t = tokens(ttLanguage, src);
    expect(has(t, "IF", "keyword")).toBe(true);
    expect(has(t, "END", "keyword")).toBe(true);
    expect(has(t, "user", "variableName")).toBe(true);
    expect(has(t, "logged_in", "propertyName")).toBe(true);
    expect(has(t, "html", "variableName")).toBe(true);
    expect(has(t, '"login.tt"', "string")).toBe(true);
    expect(covers(t, "[%# a comment %]", "comment")).toBe(true);
    expect(has(t, "p", "typeName")).toBe(true); // HTML tag names
    expect(has(t, "class", "propertyName")).toBe(true); // HTML attribute
    expect(has(t, "var", "keyword")).toBe(true); // JS inside <script>
    expect(has(t, "// js", "comment")).toBe(true);
    expect(has(t, "color", "propertyName")).toBe(true); // CSS inside <style>
  });

  it("detects TT in .html files", () => {
    expect(looksLikeTT("<p>[% name %]</p>")).toBe(true);
    expect(looksLikeTT("<p>plain</p>")).toBe(false);
    expect(detectLanguage("/x/page.html", "<p>[% IF x %]y[% END %]</p>")).toBe("tt");
    expect(detectLanguage("/x/script", "#!/usr/bin/perl -w\n")).toBe("perl");
    expect(detectLanguage("/x/a.cgi", "")).toBe("perl");
    expect(detectLanguage("/x/a.tt", "")).toBe("tt");
  });
});
