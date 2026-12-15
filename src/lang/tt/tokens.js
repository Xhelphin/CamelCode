// External tokenizer for Template Toolkit: plain text, [%# comments %], directive delimiters
// and `#` line comments inside directives. Tag markers are configurable (TT's START_TAG/END_TAG).
import { ExternalTokenizer } from "@lezer/lr";
import { Text, Comment, DirectiveOpen, DirectiveClose, LineComment } from "./tt.parser.terms.js";

export const ttTags = { start: "[%", end: "%]" };

/** Change the directive markers (e.g. "<%" / "%>") used by every TT editor. */
export function setTTTags(start, end) {
  ttTags.start = start || "[%";
  ttTags.end = end || "%]";
}

function at(input, str, offset = 0) {
  for (let i = 0; i < str.length; i++) if (input.peek(offset + i) !== str.charCodeAt(i)) return false;
  return true;
}

function atClose(input) {
  // -%], +%], =%], ~%] chomp flags or the plain end tag
  const c = input.peek(0);
  if ((c === 45 || c === 43 || c === 61 || c === 126) && at(input, ttTags.end, 1)) return ttTags.end.length + 1;
  return at(input, ttTags.end) ? ttTags.end.length : 0;
}

export const ttTokens = new ExternalTokenizer((input, stack) => {
  const { start, end } = ttTags;
  if (stack.canShift(DirectiveClose)) {
    const n = atClose(input);
    if (n) {
      input.advance(n);
      input.acceptToken(DirectiveClose);
      return;
    }
    if (input.next === 35 /* # */ && stack.canShift(LineComment)) {
      while (input.next !== -1 && input.next !== 10 && !atClose(input)) input.advance();
      input.acceptToken(LineComment);
    }
    return;
  }
  if (at(input, start)) {
    const flag = input.peek(start.length);
    if (flag === 35 /* # */ && stack.canShift(Comment)) {
      // [%# whole directive is a comment %]
      input.advance(start.length);
      while (input.next !== -1 && !at(input, end)) input.advance();
      if (input.next !== -1) input.advance(end.length);
      input.acceptToken(Comment);
      return;
    }
    if (stack.canShift(DirectiveOpen)) {
      input.advance(start.length);
      if (flag === 45 || flag === 43 || flag === 61 || flag === 126) input.advance();
      input.acceptToken(DirectiveOpen);
    }
    return;
  }
  if (!stack.canShift(Text)) return;
  let len = 0;
  while (input.next !== -1 && !at(input, start)) {
    input.advance();
    len++;
  }
  if (len) input.acceptToken(Text);
});
