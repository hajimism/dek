#!/usr/bin/env bun
// A command that runs until it is stopped: it writes `<dir>/ready` once it listens, and
// `<dir>/stopped` with the signal that stopped it.
const dir = process.argv[2] ?? "";
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    void Bun.write(`${dir}/stopped`, signal).then(() => process.exit(0));
  });
}
await Bun.write(`${dir}/ready`, "");
setInterval(() => {}, 1000);
