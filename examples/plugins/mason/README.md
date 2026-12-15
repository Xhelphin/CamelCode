# HTML::Mason for CamelCode

A declarative language plugin: no code, no permissions. It highlights `.mas`, `.mhtml`, `.mc`, `.mi`,
`autohandler` and `dhandler` files as HTML, with Mason's Perl sections on top:

- `<% $expr %>` substitutions and `<& /comp.mi, arg => 1 &>` component calls
- `% perl lines` and `%# comments`
- `<%perl>`, `<%init>`, `<%once>`, `<%shared>`, `<%cleanup>` blocks
- `<%args>` / `<%attr>` / `<%flags>` blocks and `<%doc>` comments

The grammar lives in `mason.grammar.json`; it is a good starting point for other Perl template
languages (Mojo::Template, HTML::Template, Text::Template...).
