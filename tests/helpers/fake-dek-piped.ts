#!/usr/bin/env bun
// Stands in for a dekc that is running a command when it is told to stop: it runs
// fake-stoppable.ts through runPiped, as dek runs every program, and waits for it.
import { join } from "node:path";
import { runPiped } from "../../src/core/spawn.ts";

await runPiped(["bun", join(import.meta.dir, "fake-stoppable.ts"), process.argv[2] ?? ""], {
  label: "the command failed",
  hint: "",
  timeoutMs: 60_000,
});
