// Built-in snippets (extendable by plugins via api.snippets.register).
import { snippetCompletion, type Completion } from "@codemirror/autocomplete";

export interface SnippetDef { label: string; detail: string; body: string; language: string }

export const SNIPPETS: SnippetDef[] = [
  { language: "perl", label: "sub", detail: "subroutine", body: "sub ${name} {\n\tmy (${args}) = @_;\n\t${}\n}" },
  { language: "perl", label: "method", detail: "method with $self", body: "sub ${name} {\n\tmy ($self, ${args}) = @_;\n\t${}\n}" },
  { language: "perl", label: "new", detail: "constructor", body: "sub new {\n\tmy ($class, %args) = @_;\n\tmy $self = bless { %args }, $class;\n\treturn $self;\n}" },
  { language: "perl", label: "package", detail: "module skeleton", body: "package ${My::Module};\n\nuse strict;\nuse warnings;\n\n${}\n\n1;\n\n__END__\n\n=head1 NAME\n\n${My::Module} - ${description}\n\n=cut\n" },
  { language: "perl", label: "if", detail: "if block", body: "if (${cond}) {\n\t${}\n}" },
  { language: "perl", label: "ife", detail: "if / else", body: "if (${cond}) {\n\t${}\n}\nelse {\n\t\n}" },
  { language: "perl", label: "unless", detail: "unless block", body: "unless (${cond}) {\n\t${}\n}" },
  { language: "perl", label: "for", detail: "foreach loop", body: "for my ${$item} (${@list}) {\n\t${}\n}" },
  { language: "perl", label: "fori", detail: "C-style for", body: "for (my $i = 0; $i < ${n}; $i++) {\n\t${}\n}" },
  { language: "perl", label: "while", detail: "while loop", body: "while (${cond}) {\n\t${}\n}" },
  { language: "perl", label: "eval", detail: "eval / error check", body: "my $ok = eval {\n\t${}\n\t1;\n};\nif (!$ok) {\n\tmy $err = $@ || 'Unknown error';\n\t\n}" },
  { language: "perl", label: "open", detail: "open a file", body: "open(my $fh, '<', ${$path}) or die \"Cannot open ${$path}: $!\";\nwhile (my $line = <$fh>) {\n\tchomp $line;\n\t${}\n}\nclose($fh);" },
  { language: "perl", label: "strict", detail: "use strict/warnings", body: "use strict;\nuse warnings;\n" },
  { language: "perl", label: "cgi", detail: "CGI.pm script", body: "#!/usr/bin/perl -T\nuse strict;\nuse warnings;\nuse CGI;\n\nmy $q = CGI->new;\nprint $q->header(-type => 'text/html', -charset => 'utf-8');\n${}\n" },
  { language: "perl", label: "cgitt", detail: "CGI + Template Toolkit", body: "#!/usr/bin/perl -T\nuse strict;\nuse warnings;\nuse CGI;\nuse Template;\n\nmy $q  = CGI->new;\nmy $tt = Template->new({ INCLUDE_PATH => '${../templates}' }) or die Template->error;\n\nprint $q->header(-type => 'text/html', -charset => 'utf-8');\n$tt->process('${page.tt}', {\n\t${}\n}) or die $tt->error;\n" },
  { language: "perl", label: "test", detail: "Test::More file", body: "use strict;\nuse warnings;\nuse Test::More;\n\n${}\n\ndone_testing;\n" },
  { language: "perl", label: "dumper", detail: "Data::Dumper", body: "use Data::Dumper; local $Data::Dumper::Sortkeys = 1; warn Dumper(${$var});" },
  { language: "perl", label: "pod", detail: "POD section", body: "=head2 ${name}\n\n${}\n\n=cut\n" },
  { language: "tt", label: "if", detail: "[% IF %]", body: "[% IF ${cond} %]\n\t${}\n[% END %]" },
  { language: "tt", label: "ife", detail: "[% IF %] / [% ELSE %]", body: "[% IF ${cond} %]\n\t${}\n[% ELSE %]\n\t\n[% END %]" },
  { language: "tt", label: "foreach", detail: "[% FOREACH %]", body: "[% FOREACH ${item} IN ${list} %]\n\t${}\n[% END %]" },
  { language: "tt", label: "block", detail: "[% BLOCK %]", body: "[% BLOCK ${name} %]\n\t${}\n[% END %]" },
  { language: "tt", label: "include", detail: "[% INCLUDE %]", body: "[% INCLUDE ${file.tt} %]" },
  { language: "tt", label: "wrapper", detail: "[% WRAPPER %]", body: "[% WRAPPER ${layout.tt} %]\n\t${}\n[% END %]" },
  { language: "tt", label: "macro", detail: "[% MACRO %]", body: "[% MACRO ${name}(${args}) BLOCK %]\n\t${}\n[% END %]" },
  { language: "tt", label: "try", detail: "[% TRY %]", body: "[% TRY %]\n\t${}\n[% CATCH %]\n\t[% error.info %]\n[% END %]" },
  { language: "tt", label: "html5", detail: "HTML document", body: "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n\t<meta charset=\"utf-8\">\n\t<title>[% ${title} | html %]</title>\n</head>\n<body>\n\t${}\n</body>\n</html>\n" },
];

export function snippetsFor(language: string): Completion[] {
  return SNIPPETS.filter((s) => s.language === language).map((s) => snippetCompletion(s.body, { label: s.label, detail: s.detail, type: "snippet", boost: -1 }));
}
