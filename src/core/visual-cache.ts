import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cacheDir, deckProjectRoot } from "./path.ts";
import type { PageAction, PagesResponse, VisualPage } from "./playwright.ts";
import {
  isCachedFile,
  outputDir,
  readSourceIfExists,
  removeInside,
  writeInside,
} from "./safe-fs.ts";

/** What measuring one page found: its overflows, its texts' contrast, and what its draw threw. */
export type PageFindings = Required<PagesResponse>;

/**
 * The code that decides what a page's findings are: every file the Playwright worker loads, and
 * this one, which decides the key. A change to any of it can change the findings, so its source
 * is part of every key, and a cache written by another dek is never read. The list is the worker's
 * imports as they are at run time, no fewer: a test fails when a file the worker loads is not
 * here, since a cache keyed without it would outlive a change to it. It holds the worker's PDF and
 * PPTX code too, which costs a cache written before a change to those and nothing else.
 */
export const MEASURERS = [
  "alignment.ts",
  "capture-go.ts",
  "error.ts",
  "escape.ts",
  "fill.ts",
  "finish-beat.ts",
  "foreign-text.ts",
  "in-page-go.ts",
  "line-break.ts",
  "overflow.ts",
  "page-pool.ts",
  "path.ts",
  "pdf-text.ts",
  "playwright-motion.ts",
  "playwright-sheet.ts",
  "playwright-visual.ts",
  "playwright-worker.ts",
  "playwright.ts",
  "pptx-compare-page.ts",
  "pptx-package.ts",
  "pptx-paint.ts",
  "pptx-plan.ts",
  "pptx-spec-page.ts",
  "pptx-text.ts",
  "pptx-theme.ts",
  "pptx-type.ts",
  "pseudo-text.ts",
  "safe-fs.ts",
  "sandbox.ts",
  "sheet.ts",
  "slide-measure.ts",
  "spawn.ts",
  "text-contrast.ts",
  "zip.ts",
  "visual-cache.ts",
];

let measurerFingerprint: string | undefined;

function measurers(): string {
  measurerFingerprint ??= createHash("sha256")
    .update(MEASURERS.map((name) => readFileSync(join(import.meta.dir, name), "utf8")).join("\0"))
    .digest("hex");
  return measurerFingerprint;
}

/**
 * The findings of each page `--visual` measured, under `.cache/visual`, named by a hash of all
 * that decides them: the page's HTML, which holds its theme, CSS, script, and assets, the
 * viewport, the checks asked for, and the code that measures. A page whose name is on disk is not
 * measured again. Like every cache, it can be deleted: the next run measures everything.
 */
export type VisualCache = {
  key(page: VisualPage): string;
  read(key: string): PageFindings | undefined;
  write(key: string, findings: PageFindings): void;
  /** Removes every entry but `keep`, after a run that measured the whole deck. */
  prune(keep: Set<string>): void;
};

export function visualCache(
  deckDir: string,
  request: { viewport: { width: number; height: number }; actions: PageAction[] },
): VisualCache {
  const root = deckProjectRoot(deckDir);
  const dir = cacheDir(deckDir, "visual");
  const pathOf = (key: string): string => join(dir, `${key}.json`);
  const context = JSON.stringify({ measurers: measurers(), ...request });
  return {
    key: (page) =>
      createHash("sha256")
        .update(context)
        .update("\0")
        .update(JSON.stringify([page.slug, page.step, page.html]))
        .digest("hex")
        .slice(0, 32),
    read: (key) => {
      const path = pathOf(key);
      if (!isCachedFile(path)) {
        return undefined;
      }
      try {
        return JSON.parse(readSourceIfExists(path, root) ?? "") as PageFindings;
      } catch {
        return undefined;
      }
    },
    write: (key, findings) => {
      outputDir(dir, root);
      writeInside(pathOf(key), JSON.stringify(findings), root);
    },
    prune: (keep) => {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of entries) {
        if (name.endsWith(".json") && !keep.has(name.slice(0, -".json".length))) {
          removeInside(join(dir, name), root);
        }
      }
    },
  };
}
