import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { MEASURERS } from "../../src/core/visual-cache.ts";

const src = join(import.meta.dir, "..", "..", "src");
const transpiler = new Bun.Transpiler({ loader: "ts" });

/** The files of `src` that `file` imports; type-only imports load nothing. */
function importsOf(file: string, kinds?: readonly string[]): string[] {
  // The scanner reads a module, not a script: the shebang goes.
  const code = readFileSync(file, "utf8").replace(/^#!.*/, "");
  return transpiler
    .scanImports(code)
    .filter(({ path, kind }) => path.startsWith(".") && (kinds?.includes(kind) ?? true))
    .map(({ path }) => resolve(dirname(file), path));
}

/** Every source file `entry` loads at run time; type-only imports load nothing. */
function runtimeImports(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) {
      return;
    }
    seen.add(file);
    for (const next of importsOf(file)) {
      visit(next);
    }
  };
  visit(join(src, entry));
  return [...seen].map((file) => relative(src, file)).sort();
}

// A worker starts once per run, before Chromium does; what it loads is on every shot's clock.
describe("worker imports", () => {
  test("the Playwright worker loads no deck rendering", () => {
    const loaded = runtimeImports("core/playwright-worker.ts");
    expect(loaded).toContain("core/playwright-visual.ts");
    for (const heavy of ["core/html.ts", "core/css.ts", "core/resolve.ts", "core/visual.ts"]) {
      expect(loaded).not.toContain(heavy);
    }
  });

  test("the video worker loads no deck rendering", () => {
    const loaded = runtimeImports("video/worker.ts");
    expect(loaded).toContain("core/capture-go.ts");
    for (const heavy of ["core/html.ts", "core/css.ts", "core/resolve.ts"]) {
      expect(loaded).not.toContain(heavy);
    }
  });
});

describe("the visual cache's key", () => {
  test("is made of every file the Playwright worker loads, so a change to one is a new key", () => {
    const loaded = runtimeImports("core/playwright-worker.ts");
    expect(loaded.every((file) => file.startsWith("core/"))).toBe(true);
    expect([...MEASURERS].sort()).toEqual(
      [...loaded.map((file) => file.slice("core/".length)), "visual-cache.ts"].sort(),
    );
  });
});

describe("imports across src", () => {
  test("never come back to the module they start from at run time", () => {
    const files = (readdirSync(src, { recursive: true }) as string[])
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts"))
      .map((name) => join(src, name));
    // An `import type` loads nothing, and an `import()` loads when it is called, not with its
    // module: only the statements at the top decide the order modules run in.
    const graph = new Map(files.map((file) => [file, importsOf(file, ["import-statement"])]));
    const state = new Map<string, "open" | "done">();
    const stack: string[] = [];
    const cycles: string[] = [];
    const visit = (file: string): void => {
      state.set(file, "open");
      stack.push(file);
      for (const next of graph.get(file) ?? []) {
        if (state.get(next) === "open") {
          cycles.push(
            [...stack.slice(stack.indexOf(next)), next]
              .map((each) => relative(src, each))
              .join(" → "),
          );
        } else if (!state.has(next)) {
          visit(next);
        }
      }
      stack.pop();
      state.set(file, "done");
    };
    for (const file of files) {
      if (!state.has(file)) {
        visit(file);
      }
    }
    expect(files.length).toBeGreaterThan(100);
    expect(cycles).toEqual([]);
  });
});
