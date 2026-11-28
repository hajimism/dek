# dek

A build system for talks, written in TypeScript on Bun. This file is for working on dek itself; `sample/AGENTS.md` is what dek writes for a talk project, not a guide to this repository.

## Layout

- `src/`: the CLI (`src/cli.ts`, `src/cli/`), the build and lint core (`src/core/`), the in-deck runtime, the theme, the dev server, video, and voice.
- `tests/`: the suite, run with `bun run test`.
- `docs/`: the VitePress site, in English and in Japanese under `docs/ja/`.
- `sample/`: sample decks, built from this checkout.
- `adr/`: decision records.
- `apps/pub/`: the dek.pub server, AGPL-3.0, with its own `AGENTS.md`.

## Rules

- **Survey code through a subagent.** Before you implement, hand reading and searching the code to a subagent (Explore in Claude Code) and bring back only its conclusion; what you read yourself is read again on every turn after.
- **Agents are users.** Read the [Agent Usability Criteria](docs/guide/agent-criteria.md) before changing a command, a diagnostic, or a convention.
- **The command is `dekc`.** Write the product, the package, and its files as dek; write anything typed to run it as `dekc` ([ADR 2](adr/0002-keep-the-name-dek-and-run-it-as-dekc.md)).
- **Docs come in two languages.** A change to `docs/` or a README lands in both English and Japanese.
- **Commits are the release notes.** Conventional Commits, `!` for a breaking change; release-please turns them into versions and CHANGELOG.md ([ADR 3](adr/0003-release-through-release-please-and-npm-trusted-publishing.md)).
- If a command's `--json` shape changes, run `bun run schema` and commit the result. If the change takes away or loosens what a command prints, mark the commit breaking; `bun scripts/schema-compat.ts origin/main` lists such changes, and CI fails without the mark ([ADR 31](adr/0031-fail-a-pull-request-that-narrows-json-without-a-commit-marked-breaking.md)).
- If a command, a rule, or a docs page's `description` changes, run `bun run llms` and commit `docs/public/llms.txt`. The skill in `skills/dek/` names only commands every dek since its floor has; see [ADR 9](adr/0009-generate-llms-txt-from-its-sources-and-ship-one-skill-that-defers-to-the-installed-dek.md).

## Decisions go in `adr/`

Every design decision that bears on a release gets an ADR in the same pull request: names, commands and flags, `--json` shapes, lint rules, config and frontmatter keys, runtimes and dependencies, the release pipeline, and anything breaking. [ADR 1](adr/0001-record-architecture-decisions.md) has the full list.

```bash
mise exec -- adrs new "Title of the decision"
mise exec -- adrs new --supersedes 3 "Title of the new decision"
mise exec -- adrs doctor
```

Fill every section. Never rewrite an accepted ADR to change the decision; supersede it. Before changing something an ADR covers, read it, and if the change goes against it, say so instead of working around it.

## Before you report work as done

Run what CI runs, listed in [CONTRIBUTING.md](CONTRIBUTING.md): `bunx biome ci .`, `bun run typecheck`, `bun run typecheck:tools`, `bun run knip`, `bun run test`, which is `bun test --parallel=4 --timeout=20000`, and `bun run docs:build` when docs or samples changed. When `apps/pub/` or `src/pub/` changed, also run, from `apps/pub/`: `bun run check`, `bun run check:serve`, `bun run test`, `bun run test:serve`, `bun run build`, and `bun run test:e2e` (see `apps/pub/AGENTS.md`).
