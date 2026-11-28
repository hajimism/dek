# 118. Let Dependabot propose vite-plus in a pull request of its own and move vitest with it by hand

Date: 2026-11-28

## Status

Accepted

## Context

Dependabot offers every Bun update in one weekly pull request, so CI checks them together. apps/pub builds and tests with vite-plus ([ADR 43](0043-build-dek-pub-as-a-void-app-and-a-serve-worker-checked-on-miniflare.md)), and vite-plus pins three things exactly: `vitest`, the `@vitest/*` packages, and the `@voidzero-dev/vite-plus-core` that apps/pub names in its `vite` alias (`"vite": "npm:@voidzero-dev/vite-plus-core@…"`).

Pull request 188 moved vite-plus from 1.6.0 to 1.7.0, which pins vitest 5.1.0 and vite-plus-core 8.3.8000. The same pull request moved `vitest` and `@vitest/browser-playwright` to 5.1.1, and left the alias at 1.6.0, because Dependabot does not update an `npm:` alias. Bun then linked two copies of vitest. `expect.element`, which `@vitest/browser` adds to vitest's types, landed on the copy the tests do not import, and svelte-check failed with 217 errors. The other updates in that pull request waited until the versions were put back in line by hand, as commit 266b4f6 had done for vite-plus 1.6.

## Decision

**vite-plus has a Dependabot group of its own.** `.github/dependabot.yml` lists a `vite-plus` group before `dependencies`. GitHub's reference says a dependency is "included in the first group that it matches", so vite-plus comes in a pull request of its own and the weekly batch goes on without it.

**Dependabot leaves `vitest` and `@vitest/*` alone.** They are under `ignore`. They move by hand, in vite-plus's pull request, to the versions that vite-plus release pins, and the `vite` alias moves with them. The serve Worker's `vitest` moves with them as well, so the workspace keeps one vitest.

**What was not chosen:**

- **One group for vite-plus, vitest and `@vitest/*`.** Dependabot would still offer a vitest newer than vite-plus pins, and still leave the alias. That group would fail the same way.
- **Ignoring vite-plus too.** Nothing would then say that a new vite-plus is out.

## Consequences

- One vite-plus release can no longer hold up the weekly batch.
- Every vite-plus pull request needs a commit by hand before CI passes: set `vitest` and `@vitest/browser-playwright` in `apps/pub/package.json`, and `vitest` in `apps/pub/serve/package.json`, to the versions vite-plus pins; set the `vite` alias to the vite-plus-core it pins; and run `bun install`. `bun pm view vite-plus@<version> dependencies` lists both.
- A vitest release that vite-plus has not taken yet is never offered. GitHub's reference does not say whether `ignore` also holds back a security update. If one is needed for vitest before vite-plus takes it, it is made by hand.
