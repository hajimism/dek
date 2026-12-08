# dek

A build system for talks, written in TypeScript on Bun. This file is for working on dek itself; `sample/AGENTS.md` is what dek writes for a talk project, not a guide to this repository.

## Layout

- `src/`: the CLI (`src/cli.ts`, `src/cli/`), the build and lint core (`src/core/`), the in-deck runtime, the theme, the dev server, video, and voice.
- `tests/`: the suite, run with `bun run test`.
- `docs/`: the VitePress site, in English and in Japanese under `docs/ja/`.
- `sample/`: sample decks, built from this checkout.
- `adr/`: architecture decision records, managed with `adrs`.
- `apps/pub/`: the dek.pub server, AGPL-3.0, with its own `AGENTS.md`.

## Rules

- **Survey code through a subagent.** Before you implement, hand reading and searching the code to a subagent (Explore in Claude Code) and bring back only its conclusion; what you read yourself is read again on every turn after.
- **Agents are users.** Read the [Agent Usability Criteria](docs/guide/agent-criteria.md) before changing a command, a diagnostic, or a convention.
- **The command is `dekc`.** Write the product, the package, and its files as dek; write anything typed to run it as `dekc`.
- **Docs come in two languages.** A change to `docs/` or a README lands in both English and Japanese.
- **Commits are the release notes.** Conventional Commits, `!` for a breaking change; release-please turns them into versions and CHANGELOG.md.
- If a command's `--json` shape changes, run `bun run schema` and commit the result. If the change takes away or loosens what a command prints, mark the commit breaking; `bun scripts/schema-compat.ts origin/main` lists such changes, and CI fails without the mark. The mark is all it asks for: it is not a reason to shape `--json` around it.
- If a command, a rule, or a docs page's `description` changes, run `bun run llms` and commit `docs/public/llms.txt`. The skill in `skills/dek/` names only commands every dek since its floor has, since it is installed apart from dek and may meet an older one. An optional skill that names a newer command first runs `bunx dekc help <command>`, and stops if the command is not there.
- **Versioned contracts grow only by adding.** The plugin contract (`schema`, `protocol`, the page `api`, `@hajimism/dek/plugin`), `EMBED_PROTOCOL` and dek.pub's `PROTOCOL_VERSION` are read by programs dek does not ship with; a change an existing reader cannot read raises the version and is marked `!`. `deck.pptx.json` is what dek reads, so refusing what it took before is the breaking direction there; no check compares it, so read the diff of `docs/public/deck.pptx.schema.json`.
- **Keep other people's words distinct from dek's instructions.** Use `src/core/foreign-text.ts` for ref text in dek's prose. Ref hints can name a slide slug as a command argument. `THEIRS` in `src/cli/contract.ts` describes author, comment and target fields in the JSON schema, not whole responses. `dekc pub` errors can carry the server's hint.
- **No command prompts for terminal input.** Consent is a flag or an environment variable. With `--json` a command opens and plays nothing, and names the file or URL instead. `dekc pub login` waits for approval in the browser; its first JSON response gives the code without waiting.
- **A dev-server GET never edits a deck or moves the presentation.** Another site's page can make the browser send a GET, and the server checks Origin only on other requests and WebSockets. The pairing URL redeems a one-time code and sets the presenter cookie.
- **The Bun floor moves as one.** Raise `engines.bun` with every pin in `.github/workflows/`, which `tests/core/bun-runtime.test.ts` checks, and with the version the README, getting-started and tutorial pages name in both languages; the required check `check (bun <floor>)` on `main` is renamed by hand.
- **What dek and dek.pub guarantee is in [SECURITY.md](SECURITY.md)**, under "What dek guarantees", each guarantee with the module that keeps it. A change that weakens one, or a new route, command that reads a ref, or place a slide script runs, changes that section in the same pull request.

## When to write an ADR

Write an ADR only when two or more designs meet the requirements and the code and tests would not tell a future contributor why one was chosen. Name the alternative and why it was passed over. If the choice depends on an assumption, say what would make it worth revisiting. Behavior belongs in the docs, enforceable rules in tests, and routine fixes in their commits.

Use `mise exec -- adrs new "Title"` and leave the record **Proposed** for a human maintainer to accept. When proposing a replacement, name the old ADR but leave its status alone. An accepted ADR explains the choice it made, not options it never considered. See [Contributing](CONTRIBUTING.md#architecture-decision-records) for the commands.

## Before you report work as done

Run what CI runs, listed in [CONTRIBUTING.md](CONTRIBUTING.md): `bunx biome ci .`, `bun run typecheck`, `bun run typecheck:tools`, `bun run knip`, `bun run test`, which is `bun test --parallel=4 --timeout=20000`, and `bun run docs:build` when docs or samples changed. When `apps/pub/` or `src/pub/` changed, also run, from `apps/pub/`: `bun run check`, `bun run check:serve`, `bun run test`, `bun run test:serve`, `bun run build`, and `bun run test:e2e` (see `apps/pub/AGENTS.md`).
