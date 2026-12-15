import { Tag, tags as t } from "@lezer/highlight";

/** Custom highlight tags so themes can colour template markup independently. */
export const customTags = {
  templateDelimiter: Tag.define(t.processingInstruction),
  templateKeyword: Tag.define(t.keyword),
};
