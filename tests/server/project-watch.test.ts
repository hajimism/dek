import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { watch } from "node:fs";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { resolveProject } from "../../src/core/resolve.ts";
import { createProjectWatch, watchTargets } from "../../src/server/project-watch.ts";
import { withTempProject } from "../helpers/project.ts";
import { waitFor } from "../helpers/wait.ts";

describe("watchTargets", () => {
  test("names every deck by its directory, failed ones too, once each", () => {
    expect(
      watchTargets({
        decks: [
          { name: "demo", dir: "/project/decks/demo" },
          { name: "demo", dir: "/project/decks/demo" },
        ],
        failed: [{ name: "broken", dir: "/project/decks/broken" }],
      }),
    ).toEqual(
      new Map([
        ["/project/decks/demo", "demo"],
        ["/project/decks/broken", "broken"],
      ]),
    );
  });
});

describe("createProjectWatch", () => {
  const decksOf = (watching: { project(): { decks: Array<{ name: string }> } }) =>
    watching
      .project()
      .decks.map((deck) => deck.name)
      .sort();

  /** A project of one deck, `one`, watched with `watchDir` standing in for fs.watch. */
  async function watched(
    watchDir: typeof watch,
    fn: (
      watching: ReturnType<typeof createProjectWatch>,
      addDeck: () => Promise<void>,
    ) => Promise<void>,
    pollIntervalMs = 20,
  ): Promise<void> {
    await withTempProject({ decks: [{ name: "one" }] }, async (root) => {
      const watching = createProjectWatch({
        root,
        project: resolveProject(root),
        visual: false,
        pollIntervalMs,
        onChange: () => {},
        watchDir,
      });
      try {
        await fn(watching, () =>
          cp(join(root, "decks", "one"), join(root, "decks", "two"), { recursive: true }),
        );
      } finally {
        watching.close();
      }
    });
  }

  test("finds a new deck by its poll where the decks directory cannot be watched", async () => {
    const refuses = (() => {
      throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
    }) as unknown as typeof watch;
    await watched(refuses, async (watching, addDeck) => {
      expect(decksOf(watching)).toEqual(["one"]);
      await addDeck();
      await waitFor(() => decksOf(watching).length === 2);
      expect(decksOf(watching)).toEqual(["one", "two"]);
    });
  });

  test("goes on by its poll, turned on if it was off, when the watcher fails later", async () => {
    const emitter = new EventEmitter();
    let closed = 0;
    const fails = (() =>
      Object.assign(emitter, {
        close: () => {
          closed += 1;
        },
      })) as unknown as typeof watch;
    await watched(
      fails,
      async (watching, addDeck) => {
        emitter.emit("error", new Error("the watcher went away"));
        expect(closed).toBe(1);
        await addDeck();
        await waitFor(() => decksOf(watching).length === 2);
      },
      0,
    );
  });

  test("reads the project again for an edit to a deck's folder, and not for one inside a deck", async () => {
    let report: (event: string, filename: string | null) => void = () => {};
    const reports = ((_dir: string, _options: unknown, listener: typeof report) => {
      report = listener;
      return Object.assign(new EventEmitter(), { close: () => {} });
    }) as unknown as typeof watch;
    await watched(
      reports,
      async (watching, addDeck) => {
        await addDeck();
        report("change", join("two", "slides", "intro.html"));
        await Bun.sleep(120);
        expect(decksOf(watching)).toEqual(["one"]);
        for (let i = 0; i < 10; i += 1) {
          report("rename", "two");
          report("rename", join("two", "script.md"));
        }
        await waitFor(() => decksOf(watching).length === 2);
      },
      0,
    );
  });
});
