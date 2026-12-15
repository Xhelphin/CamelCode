import { describe, it, expect } from "vitest";
import { splitCgi } from "./cgi";

describe("splitCgi", () => {
  it("parses headers and status", () => {
    const r = splitCgi("Content-Type: text/html\r\nStatus: 404 Not Found\r\n\r\n<p>x</p>");
    expect(r.status).toBe(404);
    expect(r.headers).toEqual([["Content-Type", "text/html"]]);
    expect(r.body).toBe("<p>x</p>");
  });
  it("treats non-header output as body", () => {
    expect(splitCgi("hello world\n\nmore").isCgi).toBe(false);
    expect(splitCgi("Location: /x\n\n").status).toBe(302);
  });
});
