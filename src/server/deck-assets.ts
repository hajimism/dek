import { statSync } from "node:fs";
import { join } from "node:path";
import { fileInside } from "../core/assets.ts";
import { cssUrls, parseCss } from "../core/css.ts";
import { deckPaths } from "../core/deck-paths.ts";
import { scanSlideHtml } from "../core/html-scan.ts";
import { deckProjectRoot } from "../core/path.ts";
import { readDeckFile } from "../core/resolve.ts";
import { followInside } from "../core/safe-fs.ts";
import { trimUrl } from "../core/url-attributes.ts";

/** Resolve a watched resource exactly as the live page's asset route does. */
export function safeDeckAsset(deckDir: string, relative: string): string | undefined {
  const root = join(deckDir, "assets");
  const found = fileInside(join(root, relative), root);
  // assets/ may itself be a link, and then everything under what it points to is "inside" it:
  // what is served must also be in the project, as every file dek reads is.
  return found.kind === "file" ? followInside(found.path, deckProjectRoot(deckDir)) : undefined;
}

export type AssetSnapshot = {
  sources: Map<string, { time: number; names: Set<string> }>;
  files: Map<string, string | undefined>;
};

/**
 * Keep missing references too, so adding the file clears DEK021. Reparse only edited sources
 * and check each asset once per scan, even when several slides and the theme share it.
 */
export function assetSnapshot(
  deckDir: string,
  theme: number,
  slides: Record<string, number>,
  styles: Record<string, number>,
  previous?: AssetSnapshot,
): AssetSnapshot {
  const paths = deckPaths(deckDir);
  const { sources, files }: AssetSnapshot = { sources: new Map(), files: new Map() };
  const add = (path: string, time: number) => {
    const cached = previous?.sources.get(path);
    const names = cached?.time === time ? cached.names : assetNames(deckDir, path);
    sources.set(path, { time, names });
    for (const name of names) {
      if (!files.has(name)) {
        files.set(name, assetStamp(deckDir, name));
      }
    }
  };
  if (theme !== 0) {
    add(paths.theme, theme);
  }
  for (const [slug, time] of Object.entries(slides)) {
    add(paths.slide(slug, ".html"), time);
  }
  for (const [slug, time] of Object.entries(styles)) {
    add(paths.slide(slug, ".css"), time);
  }
  return { sources, files };
}

function assetNames(deckDir: string, path: string): Set<string> {
  const names = new Set<string>();
  try {
    const source = readDeckFile(deckDir, path) ?? "";
    const refs = path.endsWith(".css")
      ? cssUrls(parseCss(source))
      : scanSlideHtml(source).refs.filter((ref) => ref.use === "resource");
    for (const { value } of refs) {
      const name = trimUrl(value).split(/[?#]/, 1)[0];
      if (name?.startsWith("assets/")) {
        names.add(name.slice("assets/".length));
      }
    }
  } catch {
    // An unreadable slide still reaches the watcher's normal diagnostics pass.
  }
  return names;
}

function assetStamp(deckDir: string, name: string): string | undefined {
  try {
    const path = safeDeckAsset(deckDir, name);
    if (path) {
      const { mtimeMs, ctimeMs, size, ino } = statSync(path);
      return `${mtimeMs}:${ctimeMs}:${size}:${ino}`;
    }
  } catch {
    // A file being replaced can disappear between resolving it and reading its metadata.
  }
  return undefined;
}

/** A change in the references themselves already has its own slide or stylesheet event. */
export function assetsChanged(before: AssetSnapshot, after: AssetSnapshot): boolean {
  for (const [name, stamp] of after.files) {
    if (before.files.has(name) && before.files.get(name) !== stamp) {
      return true;
    }
  }
  return false;
}
