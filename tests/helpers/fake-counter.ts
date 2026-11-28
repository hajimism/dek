#!/usr/bin/env bun
// One of several processes that change a file at once: adds one to the count in `<root>/.dek/count.json`
// as often as it is told, each time as one step under whileHolding, as dek changes a file the
// project's decks share.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { whileHolding, writeInside } from "../../src/core/safe-fs.ts";

const [root = "", times = "0"] = process.argv.slice(2);
const path = join(root, ".dek", "count.json");
for (let i = 0; i < Number(times); i += 1) {
  whileHolding(path, root, () => {
    let count = 0;
    try {
      count = (JSON.parse(readFileSync(path, "utf8")) as { count: number }).count;
    } catch {
      // The first to get here: nothing is counted yet.
    }
    writeInside(path, JSON.stringify({ count: count + 1 }), root);
  });
}
