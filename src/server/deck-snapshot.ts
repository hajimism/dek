import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { deckPaths } from "../core/deck-paths.ts";
import type { LiveEvent } from "../core/live-protocol.ts";
import { deckProjectRoot } from "../core/path.ts";
import { deckData, pinnedPlugins } from "../core/plugin-host.ts";
import { listSlideFiles, type SlideSidecar } from "../core/resolve.ts";
import { type AssetSnapshot, assetSnapshot, assetsChanged } from "./deck-assets.ts";

/** Modification times by name; a file that is gone is left out. */
export type Mtimes = Record<string, number>;

/** What a deck watcher compares between scans: the mtime of every file a page is made from. */
export type DeckSnapshot = {
  script: number;
  theme: number;
  assets: AssetSnapshot;
  /** `slides/<slug>.html`, and each sidecar kind, keyed by slug. */
  slides: Mtimes;
  styles: Mtimes;
  scripts: Mtimes;
  /** `.js` scripts, which dek does not load but lint names so the author can rename them. */
  javascript: Mtimes;
  /** `voice/voice.toml`, `voice/dict.toml`, and `voice/pin/*`. */
  voice: Mtimes;
  /**
   * Each pinned plugin's lock, and each data file it declares in this deck, keyed by the path
   * from the project's root: what the page's plugin layer is made from.
   */
  plugins: Mtimes;
};

/** Which slides to lint: one slug, or the whole deck when it is left out. */
export type DiagnoseScope = { slug?: string };

/** What one scan found to do. */
export type DeckChange = {
  /** The script changed: sync its slides first. */
  sync: boolean;
  events: LiveEvent[];
  diagnose?: DiagnoseScope;
  synth: boolean;
};

export function takeSnapshot(deckDir: string, previous?: DeckSnapshot): DeckSnapshot {
  const paths = deckPaths(deckDir);
  const theme = mtime(paths.theme);
  const slides = slideMtimes(deckDir);
  const styles = slideMtimes(deckDir, ".css");
  return {
    script: mtime(paths.script),
    theme,
    slides,
    styles,
    assets: assetSnapshot(deckDir, theme, slides, styles, previous?.assets),
    scripts: slideMtimes(deckDir, ".ts"),
    javascript: slideMtimes(deckDir, ".js"),
    voice: voiceMtimes(paths.voice),
    plugins: pluginMtimes(deckDir),
  };
}

function pluginMtimes(deckDir: string): Mtimes {
  const root = deckProjectRoot(deckDir);
  const times: Mtimes = {};
  const note = (path: string) => {
    const time = mtime(path);
    if (time !== 0) {
      times[relative(root, path).split(sep).join("/")] = time;
    }
  };
  // A dek.toml mid-edit names no plugin; the next scan sees them again.
  for (const { name, manifest } of pinnedPlugins(root)) {
    note(join(root, "plugins", name, "plugin.json"));
    for (const { path } of manifest ? deckData(manifest) : []) {
      note(join(deckDir, path));
    }
  }
  return times;
}

/**
 * What changed from `prev` to `next`, as the events a page hears and the work that follows.
 * Any change counts, an older mtime too: a file restored from a copy is still an edit.
 */
export function diffSnapshot(prev: DeckSnapshot, next: DeckSnapshot): DeckChange {
  const events: LiveEvent[] = [];
  let diagnose: DiagnoseScope | undefined;
  const lint = (scope: DiagnoseScope): void => {
    diagnose = mergeScope(diagnose, scope);
  };

  const sync = next.script !== prev.script;
  if (sync) {
    lint({});
  }
  if (next.theme !== prev.theme || changedKeys(prev.styles, next.styles).length > 0) {
    events.push({ type: "reload-theme" });
    lint({});
  }
  // Slide scripts register once at page load, so a change reloads the page.
  const scripts = changedKeys(prev.scripts, next.scripts);
  if (scripts.length > 0) {
    events.push({ type: "reload-script", slugs: scripts });
    lint({});
  }
  if (changedKeys(prev.javascript, next.javascript).length > 0) {
    lint({});
  }
  // A sync reloads the whole page, and the slides it writes are no edit of the author's.
  if (!sync) {
    const removed = Object.keys(prev.slides).filter((slug) => !(slug in next.slides));
    if (removed.length > 0) {
      events.push({ type: "sync", created: [], removed });
      lint({});
    }
    for (const [slug, time] of Object.entries(next.slides)) {
      if (time !== prev.slides[slug]) {
        events.push({ type: "reload-slide", slug });
        lint({ slug });
      }
    }
  }
  // A shared image or font may change every slide. Reload the page to refetch the same URL.
  const assets = assetsChanged(prev.assets, next.assets);
  if (assets) {
    lint({});
  }
  const plugins = changedKeys(prev.plugins, next.plugins).length > 0;
  if (
    !sync &&
    (assets || plugins) &&
    !events.some((event) => event.type === "sync" || event.type === "reload-script")
  ) {
    events.push({ type: "reload-script", slugs: [] });
  }
  const synth = sync || changedKeys(prev.voice, next.voice).length > 0;
  return { sync, events, ...(diagnose ? { diagnose } : {}), synth };
}

/** One slide stays one slide; two different ones, or the whole deck, lint the whole deck. */
export function mergeScope(a: DiagnoseScope | undefined, b: DiagnoseScope): DiagnoseScope {
  if (!a) {
    return b;
  }
  return a.slug !== undefined && a.slug === b.slug ? a : {};
}

/** Mtimes of `slides/<slug><ext>`, keyed by slug; the same files lint and render read. */
export function slideMtimes(
  deckDir: string,
  ext: ".html" | ".js" | SlideSidecar = ".html",
): Mtimes {
  return Object.fromEntries(
    listSlideFiles(deckDir, ext).map((file) => [file.slug, mtime(file.path)]),
  );
}

function voiceMtimes(dir: string): Mtimes {
  const times: Mtimes = {};
  if (!existsSync(dir)) {
    return times;
  }
  for (const name of ["voice.toml", "dict.toml"]) {
    const path = join(dir, name);
    if (existsSync(path)) {
      times[name] = mtime(path);
    }
  }
  const pinDir = join(dir, "pin");
  if (!existsSync(pinDir)) {
    return times;
  }
  for (const name of readdirSync(pinDir)) {
    times[`pin/${name}`] = mtime(join(pinDir, name));
  }
  return times;
}

/** Keys whose mtime changed, including files added or removed. */
function changedKeys(previous: Mtimes, next: Mtimes): string[] {
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  return [...keys].filter((key) => (previous[key] ?? 0) !== (next[key] ?? 0)).sort();
}

function mtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}
