// Perl 5 syntax highlighting for CodeMirror 6 (stream parser).
// Handles POD, heredocs (<<EOF, <<"EOF", <<'EOF', <<~EOF), quote-like operators with any
// delimiters (q qq qw qx m qr s tr y), regex-vs-division, interpolation, __END__/__DATA__.
import { StreamLanguage, StringStream, foldService, LanguageSupport } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

export const PERL_BUILTINS = new Set(
  (
    "abs accept alarm atan2 bind binmode bless caller chdir chmod chomp chop chown chr chroot close closedir connect cos crypt " +
    "dbmclose dbmopen defined delete die dump each eof eval exec exists exit exp fcntl fileno flock fork format formline getc " +
    "getlogin getpeername getpgrp getppid getpriority glob gmtime goto grep hex index int ioctl join keys kill lc lcfirst length " +
    "link listen localtime log lstat map mkdir msgctl msgget msgrcv msgsnd oct open opendir ord pack pipe pop pos print printf " +
    "prototype push quotemeta rand read readdir readline readlink readpipe recv ref rename reset reverse rewinddir rindex rmdir " +
    "say scalar seek seekdir select semctl semget semop send setpgrp setpriority shift shutdown sin sleep socket socketpair sort " +
    "splice split sprintf sqrt srand stat substr symlink syscall sysopen sysread sysseek system syswrite tell telldir tie tied " +
    "time times truncate uc ucfirst umask undef unlink unpack unshift untie utime values vec wait waitpid wantarray warn write " +
    "lock fc chained exists local sprintf"
  ).split(" "),
);

export const PERL_KEYWORDS = new Set(
  "if elsif else unless while until for foreach do last next redo return given when default continue and or not xor eq ne lt gt le ge cmp x isa try catch finally defer".split(
    " ",
  ),
);
const DEF_KEYWORDS = new Set("my our local state sub package use no require method field class".split(" "));
const SPECIAL_BLOCKS = new Set(["BEGIN", "END", "INIT", "CHECK", "UNITCHECK", "AUTOLOAD", "DESTROY", "__PACKAGE__", "__FILE__", "__LINE__", "__SUB__", "STDIN", "STDOUT", "STDERR", "ARGV", "DATA"]);
// Words after which a following "/" starts a regex rather than a division.
const VALUE_EXPECTING_WORDS = new Set([...PERL_KEYWORDS, ...PERL_BUILTINS, "return", "split", "grep", "map", "join", "push", "unshift", "if", "unless", "and", "or", "not", "while", "until"]);

const BRACKETS: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">" };

interface Heredoc {
  term: string;
  interp: boolean;
  indent: boolean;
}

interface Quote {
  open: string;
  close: string;
  depth: number;
  interp: boolean;
  style: string;
  parts: number; // remaining delimited parts after the current one
  needOpen: boolean;
  flags: boolean;
}

export interface PerlState {
  pod: boolean;
  end: boolean;
  heredoc: Heredoc | null;
  queue: Heredoc[];
  quote: Quote | null;
  expectValue: boolean;
  prevWord: string;
  afterArrow: boolean;
  depth: number;
  lineDepth: number;
}

function startQuote(state: PerlState, open: string | null, interp: boolean, style: string, parts: number, flags: boolean) {
  state.quote = {
    open: open ?? "",
    close: open ? BRACKETS[open] ?? open : "",
    depth: 0,
    interp,
    style,
    parts,
    needOpen: open == null,
    flags,
  };
}

function readQuote(stream: StringStream, state: PerlState): string | null {
  const q = state.quote!;
  if (q.needOpen) {
    if (stream.eatSpace()) return null;
    const ch = stream.next();
    if (ch == null) return null;
    q.open = ch;
    q.close = BRACKETS[ch] ?? ch;
    q.needOpen = false;
    return q.style;
  }
  // Interpolated variable inside a string.
  if (q.interp && q.open !== "'" && stream.match(/^[$@](?:\{\w+\}|[\w:]*\w|::)(?:->)?(?:\[[^\]\s]*\]|\{[^}\s]*\})*/, true)) {
    const v = stream.current();
    if (v.length > 1 && !(v[0] === "@" && v.length < 2)) return "variableName.special";
  }
  while (!stream.eol()) {
    const ch = stream.next()!;
    if (ch === "\\") {
      stream.next();
      continue;
    }
    if (q.open !== q.close && ch === q.open) {
      q.depth++;
      continue;
    }
    if (ch === q.close) {
      if (q.depth > 0) {
        q.depth--;
        continue;
      }
      if (q.parts > 0) {
        q.parts--;
        if (q.open !== q.close) q.needOpen = true;
        // s{..}{..} – the replacement part is code-ish but highlight as string
        return q.style;
      }
      if (q.flags) stream.match(/^[a-zA-Z]*/);
      state.quote = null;
      state.expectValue = false;
      return q.style;
    }
    if (q.interp && q.open !== "'" && (ch === "$" || ch === "@") && /[\w{:]/.test(stream.peek() ?? "")) {
      stream.backUp(1);
      if (stream.current().length) return q.style;
      stream.next();
    }
  }
  return q.style;
}

function tokenBase(stream: StringStream, state: PerlState): string | null {
  if (stream.eatSpace()) return null;
  const ch = stream.peek()!;

  if (ch === "#") {
    stream.skipToEnd();
    return "comment";
  }

  // Heredoc introducer
  if (ch === "<") {
    const m = stream.match(/^<<(~?)(?:"([^"\n]*)"|'([^'\n]*)'|([A-Za-z_]\w*))/) as RegExpMatchArray | null;
    if (m) {
      state.queue.push({ term: m[2] ?? m[3] ?? m[4], interp: m[3] === undefined, indent: m[1] === "~" });
      state.expectValue = false;
      return "string.special";
    }
    if (state.expectValue && stream.match(/^<\$?\w*>/)) {
      state.expectValue = false;
      return "variableName.special";
    }
  }

  // Variables
  if (ch === "$" || ch === "@" || ch === "%" || ch === "&" || ch === "*") {
    const sigilOk = ch === "$" || ch === "@" || state.expectValue;
    if (sigilOk) {
      if (ch === "$" && stream.match(/^\$#\{?[\w:]*\w/)) {
        state.expectValue = false;
        return "variableName";
      }
      if (stream.match(/^[$@%]\^\w/) || stream.match(/^[$@%]\{\^\w+\}/) || stream.match(/^\$(?:[0-9]+|[&`'+!@\/\\,;.<>()\[\]|?0]|_\b)/) || stream.match(/^@(?:_|ARGV|INC)\b/) || stream.match(/^%(?:ENV|INC|SIG)\b/)) {
        state.expectValue = false;
        return "variableName.special";
      }
      if (stream.match(/^[$@%&*](?:::)?[A-Za-z_][\w]*(?:(?:::|')[\w]+)*(?:::)?/)) {
        state.expectValue = false;
        return ch === "&" ? "variableName.function" : "variableName";
      }
      if (stream.match(/^[$@%][$]+[A-Za-z_]\w*/)) {
        state.expectValue = false;
        return "variableName";
      }
    }
  }

  // Numbers
  if (/\d/.test(ch) || (ch === "." && /\d/.test(stream.string.charAt(stream.pos + 1)))) {
    if (stream.match(/^0[xX][\da-fA-F_]+/) || stream.match(/^0[bB][01_]+/) || stream.match(/^\d[\d_]*(?:\.(?!\.)[\d_]*)?(?:[eE][+-]?\d+)?/) || stream.match(/^\.\d[\d_]*(?:[eE][+-]?\d+)?/)) {
      state.expectValue = false;
      return "number";
    }
  }

  // Strings
  if (ch === '"' || ch === "'" || ch === "`") {
    stream.next();
    startQuote(state, ch, ch !== "'", ch === "`" ? "string.special" : "string", 0, false);
    state.quote!.needOpen = false;
    return readQuote(stream, state) ?? "string";
  }

  // Regex in value position
  if (ch === "/" && state.expectValue) {
    stream.next();
    startQuote(state, "/", true, "regexp", 0, true);
    return "regexp";
  }

  // Words
  const word = stream.match(/^[A-Za-z_]\w*(?:(?:::|')\w+)*(?:::)?/) as RegExpMatchArray | null;
  if (word) {
    const w = word[0];
    const afterArrow = state.afterArrow;
    state.afterArrow = false;
    const prev = state.prevWord;
    state.prevWord = w;

    // Hash key / fat comma
    if (stream.match(/^\s*=>/, false)) {
      state.expectValue = false;
      return "propertyName";
    }
    const before = stream.string.slice(0, stream.start).trimEnd();
    if (before.endsWith("{") && stream.match(/^\s*\}/, false) && !afterArrow) {
      state.expectValue = false;
      return "propertyName";
    }
    if (afterArrow) {
      state.expectValue = false;
      return "propertyName.function";
    }
    // Quote-like operators
    if (/^(?:q|qq|qw|qx|qr|m|s|tr|y)$/.test(w) && !stream.match(/^\s*(?:=>|,|;|\)|=(?!=|~))/, false)) {
      const next = stream.string.charAt(stream.pos);
      const ws = /\s/.test(next);
      if (next && (ws ? stream.match(/^\s+[^\s\w#=,;)]/, false) : /[^\w\s]/.test(next))) {
        const parts = w === "s" || w === "tr" || w === "y" ? 1 : 0;
        const style = w === "m" || w === "qr" || w === "s" ? "regexp" : w === "qx" ? "string.special" : w === "q" || w === "qq" || w === "qw" ? "string" : "string.special";
        const interp = w !== "q" && w !== "qw" && w !== "tr" && w !== "y";
        startQuote(state, null, interp, style, parts, w !== "q" && w !== "qq" && w !== "qw" && w !== "qx");
        return "keyword";
      }
    }
    if (w === "__END__" || w === "__DATA__") {
      if (stream.start === 0) {
        state.end = true;
        stream.skipToEnd();
        return "meta";
      }
    }
    if (prev === "sub" || prev === "method") {
      state.expectValue = false;
      return "variableName.function.definition";
    }
    if (prev === "package" || prev === "use" || prev === "no" || prev === "require" || prev === "class") {
      state.expectValue = true;
      return /^[a-z][a-z0-9]*$/.test(w) && prev !== "package" && prev !== "class" ? "keyword" : "namespace";
    }
    if (DEF_KEYWORDS.has(w)) {
      state.expectValue = true;
      return "definitionKeyword";
    }
    if (PERL_KEYWORDS.has(w)) {
      state.expectValue = true;
      return w === "x" || /^(eq|ne|lt|gt|le|ge|cmp|and|or|not|xor|isa)$/.test(w) ? "operatorKeyword" : "controlKeyword";
    }
    if (SPECIAL_BLOCKS.has(w)) {
      state.expectValue = false;
      return "atom";
    }
    if (PERL_BUILTINS.has(w)) {
      state.expectValue = true;
      return "variableName.standard";
    }
    if (w.includes("::") || w.includes("'")) {
      state.expectValue = false;
      return stream.match(/^\s*\(/, false) ? "variableName.function" : "namespace";
    }
    if (stream.match(/^\s*->/, false) && /^[A-Z]/.test(w)) {
      state.expectValue = false;
      return "namespace";
    }
    if (stream.match(/^\s*:(?!:)/, false) && /^[A-Z_]+$/.test(w) && stream.start === stream.string.search(/\S/)) {
      return "labelName";
    }
    state.expectValue = VALUE_EXPECTING_WORDS.has(w);
    if (stream.match(/^\s*\(/, false)) return "variableName.function";
    if (/^[A-Z][A-Z0-9_]+$/.test(w)) return "variableName.constant";
    return "variableName";
  }

  // Operators & punctuation
  if (stream.match("->")) {
    state.afterArrow = true;
    state.expectValue = false;
    return "operator";
  }
  if (stream.match(/^(?:=~|!~|\*\*=?|<=>|\+\+|--|&&=?|\|\|=?|\/\/=?|\.\.\.?|<<=?|>>=?|[-+*\/%.x&|^]=|[=!<>]=|=>|::)/)) {
    const op = stream.current();
    state.expectValue = op !== "++" && op !== "--";
    return "operator";
  }
  const c = stream.next()!;
  state.afterArrow = false;
  if ("([{".includes(c)) {
    state.expectValue = true;
    state.depth++;
    return c === "{" ? "brace" : c === "(" ? "paren" : "squareBracket";
  }
  if (")]}".includes(c)) {
    state.expectValue = false;
    state.depth = Math.max(0, state.depth - 1);
    return c === "}" ? "brace" : c === ")" ? "paren" : "squareBracket";
  }
  if (c === ";" || c === ",") {
    state.expectValue = true;
    state.prevWord = "";
    return "punctuation";
  }
  if ("=+-*/%<>!~?:.&|^\\".includes(c)) {
    state.expectValue = true;
    return "operator";
  }
  return null;
}

export const perlStreamParser = {
  name: "perl",
  startState(): PerlState {
    return { pod: false, end: false, heredoc: null, queue: [], quote: null, expectValue: true, prevWord: "", afterArrow: false, depth: 0, lineDepth: 0 };
  },
  copyState(s: PerlState): PerlState {
    return { ...s, queue: s.queue.slice(), quote: s.quote ? { ...s.quote } : null, heredoc: s.heredoc ? { ...s.heredoc } : null };
  },
  token(stream: StringStream, state: PerlState): string | null {
    if (stream.sol()) {
      state.lineDepth = state.depth;
      if (!state.heredoc && state.queue.length && !state.quote) state.heredoc = state.queue.shift()!;
      if (state.heredoc) {
        const line = state.heredoc.indent ? stream.string.trim() : stream.string;
        stream.skipToEnd();
        if (line === state.heredoc.term) {
          state.heredoc = state.queue.length ? state.queue.shift()! : null;
          return "string.special";
        }
        return "string";
      }
      if (state.end) {
        stream.skipToEnd();
        if (/^=\w/.test(stream.string)) state.pod = true;
        return state.pod || /^=\w/.test(stream.string) ? "docComment" : "comment";
      }
      if (state.pod) {
        if (/^=cut\b/.test(stream.string)) state.pod = false;
        stream.skipToEnd();
        return "docComment";
      }
      if (!state.quote && /^=[A-Za-z]/.test(stream.string)) {
        state.pod = !/^=cut\b/.test(stream.string);
        stream.skipToEnd();
        return "docComment";
      }
      if (stream.string.startsWith("#!") && stream.lineStart === 0) {
        stream.skipToEnd();
        return "meta";
      }
    }
    if (state.quote) return readQuote(stream, state);
    return tokenBase(stream, state);
  },
  indent(state: PerlState, textAfter: string, cx: { unit: number }): number | null {
    if (state.quote || state.heredoc || state.pod) return null;
    const closing = /^\s*[)\]}]/.test(textAfter) ? 1 : 0;
    return Math.max(0, state.depth - closing) * cx.unit;
  },
  languageData: {
    commentTokens: { line: "#" },
    closeBrackets: { brackets: ["(", "[", "{", "'", '"', "`"] },
    indentOnInput: /^\s*[)\]}]$/,
    wordChars: "$@%:",
  },
  tokenTable: {},
};

export const perlLanguage = StreamLanguage.define(perlStreamParser as any);

/** Fold `{ ... }` blocks that start at the end of a line, and POD sections. */
export const perlFolding = foldService.of((state: EditorState, lineStart: number, lineEnd: number) => {
  const line = state.doc.lineAt(lineStart);
  const text = line.text;
  if (/^=(head\d|pod|over|begin|item)/.test(text)) {
    for (let n = line.number + 1; n <= state.doc.lines; n++) {
      const l = state.doc.line(n);
      if (/^=(cut|head\d)/.test(l.text)) {
        const end = /^=cut/.test(l.text) ? l.to : state.doc.line(n - 1).to;
        return end > lineEnd ? { from: lineEnd, to: end } : null;
      }
    }
    return null;
  }
  const code = text.replace(/#.*$/, "").trimEnd();
  if (!code.endsWith("{") && !code.endsWith("(") && !code.endsWith("[")) return null;
  const open = code[code.length - 1];
  const close = BRACKETS[open];
  let depth = 0;
  const doc = state.doc.sliceString(lineStart + code.length - 1, Math.min(state.doc.length, lineStart + 400_000));
  for (let i = 0; i < doc.length; i++) {
    const ch = doc[i];
    if (ch === open) depth++;
    else if (ch === close && --depth === 0) {
      const to = lineStart + code.length - 1 + i;
      if (state.doc.lineAt(to).number === line.number) return null;
      return { from: lineStart + code.length, to };
    }
  }
  return null;
});

export function perl(): LanguageSupport {
  return new LanguageSupport(perlLanguage, [perlFolding]);
}
