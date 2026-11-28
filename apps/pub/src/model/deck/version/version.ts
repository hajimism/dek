// A version as the pages and the API read it, and the pictures of it the app serves at
// /i/<deck>/<n>/<name>: `cover`, or `s-<slug>` for a slide with every beat shown.

import { SlideMap } from "../../../../../../src/pub/protocol.ts";
import { readJson } from "../../../common/json.ts";
import {
  ChangedSlugs,
  FileHashes,
  ShotHashes,
  SlideSlugs,
  type Version,
  type VersionBrief,
  type VersionRow,
} from "./type.ts";

/** The minutes in a manifest's `duration`, such as `12m`; none when it gives none. */
export function minutesOf(duration: string | undefined): number | null {
  return duration === undefined ? null : Number.parseInt(duration, 10);
}

export function versionOf(row: VersionRow): Version {
  return {
    ...row,
    slideMap: readJson(SlideMap, row.slideMap),
    files: readJson(FileHashes, row.files),
    shots: readJson(ShotHashes, row.shots),
    changed: readJson(ChangedSlugs, row.changed),
  };
}

export function slidePicture(deckId: string, n: number, slug: string): string {
  return `/i/${deckId}/${n}/s-${slug}`;
}

/** A version as a list reads it: the few things of it a card shows. */
export function briefOf(version: Version): VersionBrief {
  return {
    n: version.n,
    slides: version.slideMap.slides.length,
    files: version.files,
    shots: version.shots,
    slugs: version.slideMap.slides.map((slide) => slide.slug),
  };
}

/** The same, from the columns `briefsOf` selects: the count and the slugs D1 read out of the map. */
export function briefOfRow(row: {
  n: number;
  slides: number;
  files: string;
  shots: string;
  slugs: string;
}): VersionBrief {
  return {
    n: row.n,
    slides: row.slides,
    files: readJson(FileHashes, row.files),
    shots: readJson(ShotHashes, row.shots),
    slugs: readJson(SlideSlugs, row.slugs),
  };
}

/** The picture that stands for the version: its cover, else its first slide's. */
export function coverOf(
  deckId: string,
  version: Pick<VersionBrief, "n" | "files" | "shots" | "slugs">,
): string | null {
  if (version.files.cover) {
    return `/i/${deckId}/${version.n}/cover`;
  }
  const first = version.slugs.find((slug) => version.shots[slug]);
  return first ? slidePicture(deckId, version.n, first) : null;
}

/** The file in the version a picture's name stands for, else null. */
export function pictureFile(name: string): string | null {
  if (name === "cover") {
    return "cover.png";
  }
  return name.startsWith("s-") ? `shots/${name.slice(2)}.png` : null;
}

/**
 * The keys under `prefix`, the deck's versions prefix, that belong to a version below `n`: a
 * folder named by a whole number less than `n`. Version `n` and those above it are left, since
 * another publish may be writing them.
 */
export function keysBelow(prefix: string, keys: readonly string[], n: number): string[] {
  return keys.filter((key) => {
    const folder = key.slice(prefix.length).split("/")[0] ?? "";
    return /^\d+$/.test(folder) && Number(folder) < n;
  });
}
