import type { Deck } from "./schema.ts";

type SectionBodies = {
  body: string;
  beats: Array<{ body: string }>;
};

function stripBlockquotes(markdown: string): string {
  return markdown
    .split(/\r?\n/)
    .filter((line) => !/^\s*>/.test(line))
    .join("\n");
}

export function joinSectionBodies(section: SectionBodies, separator: string): string {
  return [section.body, ...section.beats.map((beat) => beat.body)].filter(Boolean).join(separator);
}

export function speechText(section: SectionBodies): string {
  return joinSectionBodies(section, "\n");
}

export function formatSectionScript(section: SectionBodies): string {
  return joinSectionBodies(section, "\n\n");
}

/** The rate a deck is spoken at, from its own frontmatter. */
type SpeakingRate = Pick<Deck, "cjk_per_minute" | "latin_per_minute">;

/** What timing reads of a deck: its sections, its budget, and the rate it is spoken at. */
type TimedDeck = SpeakingRate & {
  sections: Array<{ slug: string } & SectionBodies>;
  duration?: string | undefined;
};

function estimateSeconds(text: string, rate: SpeakingRate): number {
  const stripped = stripBlockquotes(text);
  const cjk = [...stripped.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu)]
    .length;
  const rest = stripped.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, " ");
  const words = rest.split(/\s+/).filter(Boolean).length;
  const cjkMinutes = rate.cjk_per_minute > 0 ? cjk / rate.cjk_per_minute : 0;
  const latinMinutes = rate.latin_per_minute > 0 ? words / rate.latin_per_minute : 0;
  return (cjkMinutes + latinMinutes) * 60;
}

export function parseDurationSeconds(duration?: string): number | undefined {
  if (!duration) {
    return undefined;
  }
  const match = duration.match(/^(\d+)m$/);
  if (!match) {
    return undefined;
  }
  return Number(match[1]) * 60;
}

export function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export type TimedSection = {
  slug: string;
  estimateSeconds: number;
  budgetSeconds?: number;
};

export function sectionTiming(deck: TimedDeck): TimedSection[] {
  const rows = deck.sections.map((section) => ({
    slug: section.slug,
    seconds: estimateSeconds(speechText(section), deck),
  }));
  const total = rows.reduce((sum, row) => sum + row.seconds, 0);
  const slot = parseDurationSeconds(deck.duration);

  // Round boundaries, so fractions carry into the next section and the last ends at the slot.
  let elapsed = 0;
  let start = 0;
  return rows.map(({ slug, seconds }) => {
    const row = { slug, estimateSeconds: Math.round(seconds) };
    if (slot === undefined || total === 0) {
      return row;
    }
    elapsed += seconds;
    const end = Math.round(slot * (elapsed / total));
    const budgetSeconds = end - start;
    start = end;
    return { ...row, budgetSeconds };
  });
}
