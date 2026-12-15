import { describe, it, expect } from "vitest";
import { fuzzyScore } from "./fuzzy";

describe("fuzzy", () => {
  it("matches subsequences and ranks word starts higher", () => {
    expect(fuzzyScore("mym", "lib/My/Module.pm")).not.toBeNull();
    expect(fuzzyScore("xyz", "lib/My/Module.pm")).toBeNull();
    const a = fuzzyScore("index", "cgi-bin/index.cgi")!.score;
    const b = fuzzyScore("index", "lib/Reindexer.pm")!.score;
    expect(a).toBeGreaterThan(b);
  });
});
