import { watch } from "node:fs";
import { join, sep } from "node:path";
import type { LiveEvent } from "../core/live-protocol.ts";
import type { PlaywrightRunner } from "../core/playwright.ts";
import { type Project, resolveProject } from "../core/resolve.ts";
import { createEventHub, type DeckEvent, type EventHub } from "./hub.ts";
import { POLL_INTERVAL_MS, type Stoppable, watchDeck } from "./watch.ts";

export type ProjectWatch = {
  /** The project as last read: re-read after a sync, so decks that come and go show. */
  project(): Project;
  /** Every event the decks' watchers emit, each with its deck. */
  hub: EventHub;
  /** Stop every watcher, then end the event stream. */
  close(): void;
};

/**
 * Watch the decks a server serves: the one it is scoped to, or every deck of the project and
 * the decks directory for decks that come and go. `onChange` runs whenever what a page shows
 * may have changed: after each event but diagnostics and the timeline, and when the deck set does.
 */
export function createProjectWatch(options: {
  root: string;
  project: Project;
  scopedDeckName?: string;
  visual: boolean;
  visualRunner?: PlaywrightRunner;
  pollIntervalMs: number;
  onChange: () => void;
  /** What watches the decks directory; `fs.watch` when left out. */
  watchDir?: typeof watch;
}): ProjectWatch {
  const { root, scopedDeckName } = options;
  let project = options.project;
  let stopped = false;
  const hub = createEventHub();
  const watchers = new Map<string, Stoppable>();
  const watchOptions = {
    visual: options.visual,
    visualRunner: options.visualRunner,
    pollIntervalMs: options.pollIntervalMs,
  };

  /** Bring the server up to date before any page hears the event and asks for what changed. */
  const emit = (event: DeckEvent): void => {
    if (event.type === "sync") {
      refreshProject();
    }
    if (event.type !== "diagnostics" && event.type !== "timeline") {
      options.onChange();
    }
    hub.emit(event);
  };

  const reconcileWatchers = (): void => {
    const targets = scopedDeckName
      ? new Map([[join(project.root, "decks", scopedDeckName), scopedDeckName]])
      : watchTargets(project);
    for (const [dir, deck] of targets) {
      if (!watchers.has(dir)) {
        const emitFor = (event: LiveEvent) => emit({ ...event, deck });
        watchers.set(dir, watchDeck(dir, emitFor, watchOptions));
      }
    }
    for (const [dir, watcher] of watchers) {
      if (!targets.has(dir)) {
        watcher.close();
        watchers.delete(dir);
      }
    }
  };

  /** Re-read the project after decks come and go; the index lists the deck set. */
  const refreshProject = (): void => {
    // fs.watch can deliver an event after close; a watcher made then would outlive the server.
    if (stopped) {
      return;
    }
    try {
      const fresh = resolveProject(root);
      const changed = deckNames(fresh) !== deckNames(project);
      project = fresh;
      if (changed) {
        options.onChange();
      }
      reconcileWatchers();
    } catch {
      // dek.toml may disappear mid-write; keep the last known project.
    }
  };

  reconcileWatchers();
  const decksDirWatcher = scopedDeckName
    ? undefined
    : watchDeckSet(join(project.root, "decks"), refreshProject, {
        pollIntervalMs: options.pollIntervalMs,
        watchDir: options.watchDir ?? watch,
      });

  return {
    project: () => project,
    hub,
    close() {
      stopped = true;
      for (const watcher of watchers.values()) {
        watcher.close();
      }
      decksDirWatcher?.close();
      hub.close();
    },
  };
}

/** How long after an edit under `decks/` the project is read again: once for a burst of writes. */
const REFRESH_DEBOUNCE_MS = 50;

/**
 * Run `refresh` when a deck may have come or gone: shortly after fs.watch reports an edit to a
 * deck's folder or its script.md, and on a poll for what it misses. An edit deeper in a deck, to a
 * slide or an asset, changes no deck's being there and is the deck's own watcher's to report. The
 * poll does not depend on the watcher: where the folder cannot be watched, or the watcher fails
 * later, the poll goes on, turned on even when it was off.
 */
function watchDeckSet(
  dir: string,
  refresh: () => void,
  options: { pollIntervalMs: number; watchDir: typeof watch },
): Stoppable {
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let watcher: ReturnType<typeof watch> | undefined;
  let closed = false;

  const schedule = (_event: string, filename: string | Buffer | null): void => {
    if (filename !== null && String(filename).split(sep).length > 2) {
      return;
    }
    if (debounce) {
      clearTimeout(debounce);
    }
    debounce = setTimeout(refresh, REFRESH_DEBOUNCE_MS);
  };
  const startPoll = (ms: number): void => {
    if (timer || closed || ms <= 0) {
      return;
    }
    timer = setInterval(refresh, ms);
  };
  const pollAlone = (): void => {
    watcher?.close();
    watcher = undefined;
    startPoll(options.pollIntervalMs || POLL_INTERVAL_MS);
  };

  startPoll(options.pollIntervalMs);
  try {
    watcher = options.watchDir(dir, { recursive: true }, schedule);
    // Unheard, a watcher's error would end the server as an unhandled event.
    watcher.on("error", pollAlone);
  } catch {
    // No recursive watch here, or no file handle left for one.
    pollAlone();
  }

  return {
    close() {
      closed = true;
      if (debounce) {
        clearTimeout(debounce);
      }
      if (timer) {
        clearInterval(timer);
      }
      watcher?.close();
    },
  };
}

/** The decks to watch, parsed or not: each deck's name by its directory. */
export function watchTargets(project: {
  decks: Array<{ name: string; dir: string }>;
  failed: Array<{ name: string; dir: string }>;
}): Map<string, string> {
  const targets = new Map<string, string>();
  for (const { name, dir } of [...project.decks, ...project.failed]) {
    if (!targets.has(dir)) {
      targets.set(dir, name);
    }
  }
  return targets;
}

/** Every deck name the index lists, parsed or not, as one comparable key. */
function deckNames(project: Project): string {
  return [...project.decks, ...project.failed]
    .map((entry) => entry.name)
    .sort()
    .join("\n");
}
