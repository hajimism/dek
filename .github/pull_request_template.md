## What and why

<!-- What this changes, and the problem it solves. Link the issue if there is one. -->

## Checks

- [ ] The title is a Conventional Commit (`feat:`, `fix:`, `docs:`…, `!` if it breaks something)
- [ ] `bunx biome ci .`, `bun run typecheck`, `bun run typecheck:tools`, `bun run knip`, and `bun test --timeout=20000` pass
- [ ] Docs updated in both English and Japanese, if behavior or output changed
- [ ] `bun run schema` rerun, if a command's `--json` shape changed
- [ ] A Proposed ADR, if several designs met the requirements and the code and tests cannot explain why this one was chosen
