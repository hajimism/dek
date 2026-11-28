#!/usr/bin/env bun
// Replaces a file over and over, as dev servers racing for one lock do: removes it, then makes it
// again, until told to stop by a line on stdin.
import { linkSync, rmSync, writeFileSync } from "node:fs";

const path = process.argv[2] ?? "";
let stopped = false;
process.stdin.once("data", () => {
  stopped = true;
});
process.stdout.write("ready\n");
const temp = `${path}.next`;
while (!stopped) {
  for (let i = 0; i < 200; i += 1) {
    rmSync(path, { force: true });
    writeFileSync(temp, "{}\n");
    try {
      linkSync(temp, path);
    } catch {
      // Another replacer made it first.
    }
    rmSync(temp, { force: true });
  }
  // Let the line that stops this be read.
  await new Promise((resolve) => setTimeout(resolve, 0));
}
