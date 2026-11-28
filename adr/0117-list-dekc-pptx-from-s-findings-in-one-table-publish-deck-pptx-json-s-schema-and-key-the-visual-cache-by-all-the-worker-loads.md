# 117. List dekc pptx --from's findings in one table, publish deck.pptx.json's schema, and key the visual cache by all the worker loads

Date: 2026-11-28

## Status

Accepted

Amends [104. Build a PPTX again from JSON an agent writes, with dekc pptx spec and dekc pptx --from](0104-build-a-pptx-again-from-json-an-agent-writes-with-dekc-pptx-spec-and-dekc-pptx-from.md)

Amends [31. Fail a pull request that narrows --json without a commit marked breaking](0031-fail-a-pull-request-that-narrows-json-without-a-commit-marked-breaking.md)

## Context

Issue 177 read the PPTX code, some 8,800 lines in fourteen files, and the code around it that draws in Chromium, and listed where a fact is written in more than one place with nothing holding the copies together.

- **The findings of `dekc pptx --from`.** `checkPptxJson` wrote each finding's ID and severity where it reported it, nine IDs in thirteen places. The CLI reference lists them by hand in both languages, and nothing held the three together. They are a contract: [ADR 104](0104-build-a-pptx-again-from-json-an-agent-writes-with-dekc-pptx-spec-and-dekc-pptx-from.md) and [ADR 106](0106-say-where-text-lies-and-what-powerpoint-will-wrap-when-a-pptx-is-built-again-and-keep-a-shared-backdrop-on-the-master.md) say a change to one is a breaking change, as a `--json` field's is.
- **The shape of `deck.pptx.json`.** ADR 104 makes it a contract too. Its schema was written only into a deck's `.cache/pptx/`, so a change to it showed in no pull request and no file a reader could open without building a deck.
- **The worker's answer for a PPTX.** The parent checks it with guards written by hand. They had fallen behind the types: a shape's outline, a text's `wrap`, a paragraph's alignment, margins and bullet, a slide's theme and its parts were not looked at, so an answer with any of them wrong was taken as it came.
- **The visual cache's key.** `MEASURERS` in `visual-cache.ts` lists by hand the files whose source is part of every key. The Playwright worker loads thirty-four files; the list named nine of them. A change to one of the others, such as the code that steps a page to a beat, would have left a cache that still answered.
- **Imports that go round.** The issue counted seven cycles, five among the PPTX files. Each has an `import type` on the way, so none exists once the code runs; nothing checked that it stays so.
- **Code that runs in the page.** The functions dek hands to `page.evaluate` are serialized into the page and cannot import, as [ADR 10](0010-keep-runtime-state-classes-out-of-a-theme-s-vocabulary-and-slide-markup.md) notes of one of them, so each carries its own helpers: three of them are over 600 lines long, and a color resolver, a shadow's reach and a box's place are written in more than one.

## Decision

**`PPTX_RULES` in `src/core/pptx-check.ts` is the one place a finding's ID and severity are written.** Every finding is made through it. A test holds it to what `checkPptxJson` reports and to the row of the CLI reference that lists the findings, in English and in Japanese. The IDs and severities are as they were, so `--json` prints what it printed.

They stay out of `RULES`. A lint rule has a `DEK` code and scopes, a row in the lint reference, an entry in `dekc lint --sarif`, and is counted in `llms.txt`; a `pptx-` finding is reported by one command about a file the deck does not hold.

**`bun run schema` also writes `docs/public/deck.pptx.schema.json`,** the schema `dekc pptx spec` puts beside `deck.pptx.json`, and a test fails while the committed file is not what the code states, as one does for `cli.schema.json` ([ADR 31](0031-fail-a-pull-request-that-narrows-json-without-a-commit-marked-breaking.md)). The docs site publishes it, and the CLI reference links it. A change to the format now shows as a diff of that file in the pull request that makes it.

**The guards on a PPTX worker's answer check every field the plan sets:** a shape's outline, shadow and turn; a text's insets and `wrap`; a paragraph's alignment, its five lengths and its bullet; a slide's theme and each of its parts. An answer that is not that shape is refused, as one with a wrong box already was.

**`MEASURERS` is every file the Playwright worker loads, and `visual-cache.ts`.** A test reads the worker's imports as they are at run time and fails when the list is not exactly those, so a file the worker comes to load cannot be left out of the key.

**No module of `src/` may import its way back to itself at run time.** A test walks the import statements of every file, leaving out `import type` and `import()`, and fails on a cycle. There is none today.

**What was not chosen:**

- **Bundling the in-page functions with `Bun.build`, with their helpers shared.** dek runs from source under Bun and already bundles the player this way, so it can be done. But the copies are not one helper written five times: two color resolvers return different shapes, one refuses `url()` and `currentcolor`, the two `scaleOf` take different arguments, the two `opacityOf` walk different distances. Some sixty to a hundred lines are the same; sharing the rest means choosing one behaviour for each, which changes what is measured, in code whose tests cover the cases their fixtures happen to hold. It is worth doing a helper at a time, each with a test that pins what it returns, as a decision of its own.
- **One Zod model for the layers, with the types inferred and the guards deleted.** The three definitions are not one model. `deck.pptx.json` is what an agent writes: colors as hex, defaults left out, pictures as paths, every object closed. The worker's answer is the writer's own shape, with colors as numbers and pictures as files. ADR 104 keeps them apart on purpose and converts at the edge.
- **Moving types to break the cycles that only types make.** They cost nothing when the code runs, and moving the types between the PPTX files to remove them changes every import beside them. The test stops the kind that does cost.
- **A check that fails a pull request which narrows `deck.pptx.json`,** as `scripts/schema-compat.ts` does for `--json`. That checker reads a schema of what dek prints, where accepting less is safe and printing less breaks; `deck.pptx.json` is what dek reads, so the direction is the other way, and the checker refuses the keywords it does not know. Until it is written, the diff of the committed schema is what a reviewer reads.
- **A schema for `spec.json`.** It has none: it is typed in TypeScript, and `dekc pptx --from` now takes one that is not what `dekc pptx spec` writes as no spec at all ([ADR 116](0116-stop-what-dek-started-when-dek-is-stopped-put-a-dist-file-in-place-whole-and-change-a-file-the-decks-share-one-writer-at-a-time.md)).
- **Splitting `playwright-visual.ts` so the key holds only what lint measures.** A key that holds too much costs one cache after a change to the PDF or PPTX code; a key that holds too little answers from a cache it should not. The list errs to the first.
- **One `skipped` shape for every command.** `check: "pptx"` and `check: "shots"` are values `SkippedCheck` does not have, and adding one to it is a new value in every command that prints it ([ADR 32](0032-let-a-plugin-the-user-installed-check-a-deck-and-pin-in-the-project-what-it-promised.md)). The two are now written as `Skipped` with their own `check`, in TypeScript only.
- **Taking `createAnnotateView`'s listeners away.** It is made once for a page and lives as long as the page does.

## Consequences

- A `--visual` cache written before this is not read again: its key held fewer files.
- A new finding, or a severity changed, is one line in `PPTX_RULES` and one in each language of the reference; the test says which is missing.
- `deck.pptx.schema.json` is a second file `bun run schema` writes and a second a contributor commits. `tests/core/pptx-json.test.ts` says when it is stale.
- The four long in-page functions are as long as they were, and a fix to a helper one of them shares in meaning with another is still made in each.
