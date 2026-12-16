import { describe, expect, test } from "bun:test";
import { DECK_SETTING_DEFAULTS } from "../../src/core/schema.ts";
import {
  formatClock,
  formatSectionScript,
  joinSectionBodies,
  sectionTiming,
  speechText,
} from "../../src/core/timing.ts";

const section = {
  body: "intro body",
  beats: [{ body: "beat one" }, { body: "" }, { body: "beat two" }],
};

describe("joinSectionBodies", () => {
  test("joins non-empty bodies with the given separator", () => {
    expect(joinSectionBodies(section, "\n")).toBe("intro body\nbeat one\nbeat two");
    expect(joinSectionBodies(section, "\n\n")).toBe("intro body\n\nbeat one\n\nbeat two");
  });
});

describe("speechText / formatSectionScript", () => {
  test("speechText uses a single newline", () => {
    expect(speechText(section)).toBe(joinSectionBodies(section, "\n"));
  });

  test("formatSectionScript uses a blank line", () => {
    expect(formatSectionScript(section)).toBe(joinSectionBodies(section, "\n\n"));
  });
});

describe("formatClock", () => {
  test("formats seconds as m:ss", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(75)).toBe("1:15");
  });
});

describe("sectionTiming", () => {
  test("estimates CJK at 300 chars/min and latin at 130 words/min without a budget", () => {
    const rows = sectionTiming({
      ...DECK_SETTING_DEFAULTS,
      sections: [
        { slug: "intro", body: "あいうえお", beats: [] },
        { slug: "architecture", body: "a b c d e f g h i j k l m", beats: [] },
      ],
    });
    expect(rows).toEqual([
      { slug: "intro", estimateSeconds: 1 },
      { slug: "architecture", estimateSeconds: 6 },
    ]);
  });

  test("ignores blockquotes when dividing the slot", () => {
    const rows = sectionTiming({
      ...DECK_SETTING_DEFAULTS,
      duration: "10m",
      sections: [
        { slug: "intro", body: "あいうえお\n\n> これは数えない", beats: [] },
        { slug: "architecture", body: "かきくけこさしすせそ", beats: [] },
      ],
    });
    expect(rows).toEqual([
      { slug: "intro", estimateSeconds: 1, budgetSeconds: 200 },
      { slug: "architecture", estimateSeconds: 2, budgetSeconds: 400 },
    ]);
  });

  test("uses unrounded time, including beats, even when each estimate displays as zero", () => {
    const rows = sectionTiming({
      ...DECK_SETTING_DEFAULTS,
      duration: "1m",
      sections: [
        { slug: "a", body: "あ", beats: [] },
        { slug: "b", body: "> pause", beats: [] },
        { slug: "c", body: "", beats: [{ body: "いう" }] },
      ],
    });
    expect(rows).toEqual([
      { slug: "a", estimateSeconds: 0, budgetSeconds: 20 },
      { slug: "b", estimateSeconds: 0, budgetSeconds: 0 },
      { slug: "c", estimateSeconds: 0, budgetSeconds: 40 },
    ]);
  });

  test("rounds section boundaries so the presenter clock keeps the whole slot", () => {
    const rows = sectionTiming({
      ...DECK_SETTING_DEFAULTS,
      duration: "1m",
      sections: Array.from({ length: 7 }, (_, i) => ({
        slug: String(i),
        body: "hello",
        beats: [],
      })),
    });
    expect(rows.map((row) => row.budgetSeconds)).toEqual([9, 8, 9, 8, 9, 8, 9]);
  });

  test("leaves the slot undivided when there is only a direction", () => {
    expect(
      sectionTiming({
        ...DECK_SETTING_DEFAULTS,
        duration: "1m",
        sections: [{ slug: "pause", body: "> wait", beats: [] }],
      }),
    ).toEqual([{ slug: "pause", estimateSeconds: 0 }]);
  });

  test("reads the deck's own speaking rate", () => {
    const rows = sectionTiming({
      duration: "2m",
      cjk_per_minute: 5,
      latin_per_minute: 13,
      sections: [
        { slug: "intro", body: "あいうえお", beats: [] },
        { slug: "architecture", body: "a b c d e f g h i j k l m", beats: [] },
      ],
    });
    expect(rows).toEqual([
      { slug: "intro", estimateSeconds: 60, budgetSeconds: 60 },
      { slug: "architecture", estimateSeconds: 60, budgetSeconds: 60 },
    ]);
  });
});
