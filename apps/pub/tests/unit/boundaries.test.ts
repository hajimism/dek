// Which file may import which. Void does not tell a `.server.ts` file from any other outside
// `pages/`, and its client build turns `void/db` and `void/storage` into empty objects, so a
// component that reached the database would build and then fail in the browser. These rules are
// what keeps the layers apart:
//
// - In `src/` and `pages/`, only a `*.server.ts` file calls Void (`void/db`, `void/env`,
//   `void/storage`, `void/auth`, `void/email`) or imports another `*.server.ts`. Anything else
//   may take row types from `@schema`, and a page its loader's props, with `import type`, and
//   nothing more.
//   Routes, middleware and `auth.ts` run on the server only and are not held to it.
// - `src/common/` knows no model. `src/shell/` knows `common` and the `person` model, and the
//   person model does not know the shell; deck and comment may use it. So the order is common,
//   person, shell, deck, comment.
// - Models come in the order person, deck, comment: each may import the ones before it, and the
//   ones after it only from a feature. A folder in `src/model/` that is not in the order fails.
// - A deck's row is written by the deck's store and its version store, and by the comment store's
//   thread counters, nowhere else.
// - A model's own files never import a `feature/`, and a feature imports no other feature.
// - `deck/serving/` is shared with the serve Worker, so it imports only itself and the protocol,
//   and the serve Worker imports only it.
// - The protocol, in the repository's `src/pub/`, is no layer's: any file may import it. Its
//   `paths.ts` and `thread.ts` bring no zod, so a component may import them.
// - Nothing a page sends to the browser imports zod, which would add 25 kB to it: no component,
//   and nothing a component imports, other than with `import type`.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parse } from "svelte/compiler";
import { describe, expect, it } from "vitest";

const APP = resolve(import.meta.dirname, "../..");
/** The protocol in the repository's `src/pub/`, named one by one: nothing else there is the app's. */
const PROTOCOL = ["protocol.ts", "paths.ts", "thread.ts"].map((file) =>
  resolve(APP, "../../src/pub", file),
);
const MODELS = ["person", "deck", "comment"] as const;
const VOID_SERVER = /^void(\/(db|env|storage|auth|email|schema-d1))?$/;

type Import = { spec: string; typeOnly: boolean; target: string | null };

function sources(dir: string): string[] {
  return readdirSync(join(APP, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|svelte)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

function rendersHtml(source: string): boolean {
  const hasHtmlTag = (node: unknown): boolean =>
    node !== null &&
    typeof node === "object" &&
    (("type" in node && node.type === "HtmlTag") || Object.values(node).some(hasHtmlTag));
  return hasHtmlTag(parse(source, { modern: true }).fragment);
}

function importsOf(file: string): Import[] {
  return importsIn(readFileSync(file, "utf8"), file);
}

function importsIn(text: string, file: string): Import[] {
  const found: Import[] = [];
  const statement =
    /(?:^|\n)\s*(import|export)\s+(type\s+)?(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of text.matchAll(statement)) {
    const spec = match[3] ?? match[4] ?? "";
    found.push({
      spec,
      typeOnly: Boolean(match[2]),
      target: spec.startsWith(".") ? resolve(dirname(file), spec) : null,
    });
  }
  return found;
}

/** Where a file sits: its layer, its model, and its feature if it is in one. */
function placeOf(file: string): { layer: string; model?: string; feature?: string; sub?: string } {
  const path = relative(APP, file).split("/");
  if (path[0] === "serve" || path[0] === "pages") {
    return { layer: path[0] };
  }
  if (path[1] === "model") {
    const model = path[2] ?? "";
    const featureAt = path.indexOf("feature");
    return {
      layer: "model",
      model,
      ...(featureAt === -1 ? {} : { feature: `${model}/${path[featureAt + 1]}` }),
      ...(path[3] && !path[3].includes(".") ? { sub: path[3] } : {}),
    };
  }
  return { layer: path[1] ?? "" };
}

const isServer = (file: string) => file.endsWith(".server.ts");

function problems(): string[] {
  const found: string[] = [];
  const files = [...sources("src"), ...sources("serve/src"), ...sources("pages")];
  for (const file of files) {
    const from = placeOf(file);
    const name = relative(APP, file);
    for (const { spec, typeOnly, target } of importsOf(file)) {
      const say = (why: string) => found.push(`${name} imports ${spec}: ${why}`);
      if (!isServer(file)) {
        if (VOID_SERVER.test(spec)) {
          say("only a *.server.ts file calls Void");
        }
        if (spec === "@schema" && !typeOnly) {
          say("only a *.server.ts file reads the tables; take row types with import type");
        }
        const page = from.layer === "pages" && typeOnly;
        if (!page && (target?.endsWith(".server.ts") || target?.endsWith(".server"))) {
          say("only a *.server.ts file imports another");
        }
      }
      if (!target || PROTOCOL.includes(target)) {
        continue;
      }
      const to = placeOf(target);
      const serving = (place: ReturnType<typeof placeOf>) =>
        place.model === "deck" && place.sub === "serving";
      if (from.layer === "serve" || serving(from)) {
        const shared = serving(to) && !isServer(target);
        if (!(shared || (from.layer === "serve" && to.layer === "serve"))) {
          say("the serving files import only each other, and the serve Worker only them");
        }
        continue;
      }
      if (from.layer === "common" && to.layer !== "common") {
        say("common knows no model and no shell");
      }
      if (
        from.layer === "shell" &&
        !(to.layer === "common" || to.layer === "shell" || (to.model === "person" && !to.feature))
      ) {
        say("the shell knows only common and the person model");
      }
      if (from.layer === "model" && to.layer === "model") {
        if (!from.feature && to.feature) {
          say("a model's own files import no feature");
        }
        if (from.feature && to.feature && from.feature !== to.feature) {
          say("a feature imports no other feature");
        }
        const order = (model?: string) => MODELS.indexOf(model as (typeof MODELS)[number]);
        if (!from.feature && order(to.model) > order(from.model)) {
          say(`${from.model} comes before ${to.model}; only a feature may import a later model`);
        }
      }
      if (from.model === "person" && !from.feature && to.layer === "shell") {
        say("the shell imports the person model, so the person model does not import the shell");
      }
    }
  }
  return found;
}

/** Each file the browser loads, by following what components import as values, that imports zod. */
function zodInTheBrowser(): string[] {
  const seen = new Set<string>();
  const queue = [...sources("src"), ...sources("pages")].filter((file) =>
    /\.svelte(\.ts)?$/.test(file),
  );
  const found: string[] = [];
  while (queue.length > 0) {
    const file = queue.pop() ?? "";
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    for (const { spec, typeOnly, target } of importsOf(file)) {
      if (typeOnly) {
        continue;
      }
      if (spec === "zod" || spec.startsWith("zod/")) {
        found.push(`${relative(APP, file)} imports ${spec}, and a component reaches it`);
      }
      const path = target && !existsSync(target) ? `${target}.ts` : target;
      if (path && existsSync(path) && !path.endsWith(".server.ts")) {
        queue.push(path);
      }
    }
  }
  return found;
}

describe("import boundaries", () => {
  it("read every way a file imports", () => {
    const text = [
      '<script lang="ts">',
      '  import Icon from "./icon.svelte";',
      "  import {",
      "    a,",
      "    type b,",
      '  } from "./many.ts";',
      '  import type { Row } from "@schema";',
      '  export * from "./again.ts";',
      '  import "./tokens.css";',
      '  const later = import("./later.ts");',
      "</script>",
    ].join("\n");
    expect(
      importsIn(text, join(APP, "src/x.svelte")).map((found) => [found.spec, found.typeOnly]),
    ).toEqual([
      ["./icon.svelte", false],
      ["./many.ts", false],
      ["@schema", true],
      ["./again.ts", false],
      ["./tokens.css", false],
      ["./later.ts", false],
    ]);
    expect(importsOf(join(APP, "src/model/deck/store.server.ts")).length).toBeGreaterThan(10);
  });

  it("keep Void code, layers, models and features apart", () => {
    expect(problems()).toEqual([]);
  });

  it("give every model a place in the order", () => {
    const folders = readdirSync(join(APP, "src/model"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(folders.sort()).toEqual([...MODELS].sort());
  });

  it("write a deck's row from the deck's stores and the comment store's counter alone", () => {
    const writers = [...sources("src"), ...sources("routes"), ...sources("pages")]
      .filter((file) => /\.(update|insert|delete)\(decks\)/.test(readFileSync(file, "utf8")))
      .map((file) => relative(APP, file))
      .sort();
    expect(writers).toEqual([
      "src/model/comment/store.server.ts",
      "src/model/deck/store.server.ts",
      "src/model/deck/version/store.server.ts",
    ]);
  });

  it("keep zod out of what the browser loads", () => {
    expect(zodInTheBrowser()).toEqual([]);
  });

  // Names, profile links, comments and translations are someone else's text, and markup made
  // from them would run on dek.pub's origin.
  it("render no text as markup", () => {
    expect(rendersHtml("{#if text}<p>{ @html text}</p>{/if}")).toBe(true);
    expect(rendersHtml("<!-- {@html text} --><p>{text}</p>")).toBe(false);
    const raw = [...sources("src"), ...sources("pages")]
      .filter((file) => file.endsWith(".svelte") && rendersHtml(readFileSync(file, "utf8")))
      .map((file) => relative(APP, file));
    expect(raw).toEqual([]);
  });
});
